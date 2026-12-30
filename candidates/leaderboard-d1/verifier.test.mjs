import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { rankedDungeonV1, rankedDungeonV2, rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions.ts';
import { verifyRankedDungeonReplay } from '../../src/domain/rankedDungeonReplay.ts';
import { surveyReplay } from '../../experiments/cloudflare-leaderboard/survey.ts';
import { fixture, player } from './dispatchFixture.mjs';
import { receipt } from './issuance.mjs';
import { claimMessage, complete, submit, sweep } from './processing.mjs';

const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');
// Local RPC harness only. Clock samples and signing material are test bindings,
// never message fields. Nothing listens for HTTP or connects to a queue.
const script = buildSync({
  stdin: { resolveDir: fileURLToPath(new URL('.', import.meta.url)), contents: `
    import { WorkerEntrypoint } from 'cloudflare:workers';
    import { Buffer } from 'node:buffer';
    import { processDelivery } from './verifier.mjs';
    export default class extends WorkerEntrypoint {
      deliver(message) {
        const times = [...this.env.TIMES];
        return processDelivery(this.env.DB, message, Buffer.from(this.env.KEY, 'hex'),
          () => times.shift() ?? this.env.NOW);
      }
    }` },
  bundle: true, format: 'esm', write: false, external: ['cloudflare:workers', 'node:*'],
}).outputFiles[0].text;

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const message = JSON.stringify({ runId });
async function setup(t, pins, replay) {
  const bindings = { NOW: 7000, TIMES: [], KEY: randomBytes(32).toString('hex') };
  const f = await fixture(t, pins, { script, bindings, compatibilityFlags: ['nodejs_compat'] });
  const attempt = await f.issue(runId, replay.seed);
  const text = JSON.stringify(replay).replaceAll(replay.runId, runId);
  assert.ok(Buffer.byteLength(text) <= 256 * 1024);
  const sent = [];
  assert.deepEqual(await submit(f.db, player, runId, text, null, m => sent.push(m), 6499),
    { receipt: { runId, status: 'pending' }, failures: [] });
  assert.deepEqual(sent, [message]);
  return { f, bindings, expected: verifyRankedDungeonReplay(text, attempt, attempt.playerId) };
}

async function recording(name) {
  const { expected, ...replay } = JSON.parse(await readFile(
    new URL('../../tests/fixtures/replays/ranked-dungeon-' + name + '.json', import.meta.url), 'utf8'));
  return { replay, score: expected.score };
}

const progress = db => db.prepare(`SELECT revision, received_at, length(checkpoint) AS bytes,
  lease_until, status, reason, replay IS NULL AS cleared FROM ranked_finish_jobs`).first();

for (const [pins, name] of [[rankedDungeonV1, 'v1'], [rankedDungeonV2, 'v2-vault'],
  [rankedDungeonV3, 'v3-crafting'], [rankedDungeonV3, 'survey']]) {
  test('workerd restarts and verifies ' + name, async t => {
    const large = name === 'survey';
    const { replay, score } = large ? { replay: surveyReplay(), score: { battlesWon: 31, floorsCleared: 9 } }
      : await recording(name);
    if (large) replay.inputs = replay.inputs.flatMap(group =>
      group.type === 'walk' ? group.cells.map(cell => ({ type: 'walk', cells: [cell] })) : [group]);
    const { f, bindings, expected } = await setup(t, pins, replay);
    assert.equal(expected.ok, true);
    assert.deepEqual(expected.score, score);
    let worker = await f.worker();
    await assert.rejects(async () => worker.deliver(JSON.stringify({ runId, receivedAt: 6499 })), /Invalid reference/);
    let peak = 0;
    const restartAt = large ? 259 : 1;
    for (let revision = 0; revision < 275; revision++) {
      if (revision === restartAt) {
        const stale = await claimMessage(f.db, message, bindings.NOW);
        assert.equal(stale.revision, revision);
        assert.equal(stale.receivedAt, 6499);
        if (large) t.diagnostic(`replay ${Buffer.byteLength(stale.replay)} bytes, restart ${stale.checkpoint.length} bytes`);
        assert.ok(stale.checkpoint.length > (large ? 128 * 1024 : 0));
        bindings.NOW += 60000;
        await f.restart();
        worker = await f.worker();
        const sent = [];
        await sweep(f.db, m => sent.push(m), bindings.NOW);
        assert.deepEqual(sent, [message]);
        assert.equal(await complete(f.db, stale, { status: 'rejected', reason: 'invalidReplay' }, bindings.NOW), false);
      }
      const status = await worker.deliver(message);
      const row = await progress(f.db);
      assert.equal(row.revision, revision + 1);
      assert.equal(row.received_at, 6499);
      assert.equal(row.lease_until, null);
      if (status === 'verified') {
        assert.ok(revision >= restartAt);
        assert.equal(row.cleared, 1);
        assert.equal(row.bytes, null);
        assert.equal(row.revision, large ? 275 : 14);
        if (large) assert.equal(peak, 154027);
        t.diagnostic(`${row.revision} slices, peak checkpoint ${peak} bytes`);
        break;
      }
      assert.equal(status, 'pending');
      assert.ok(row.bytes > 0 && row.bytes <= 256 * 1024);
      peak = Math.max(peak, row.bytes);
      assert.deepEqual(await f.results(), []);
    }
    await f.restart();
    assert.equal(await (await f.worker()).deliver(message), 'skipped');
    assert.deepEqual(await receipt(f.db, player, runId), { runId, status: 'verified' });
    assert.deepEqual(await f.results(), [{ run_id: runId, accepted_at: bindings.NOW,
      floors_cleared: score.floorsCleared, battles_won: score.battlesWon, state_hash: expected.stateHash }]);
  });
}

test('renewal and commit fences discard late work, then reject an illegal walk exactly once', async t => {
  const { replay } = await recording('v1');
  replay.inputs[0].cells[0] = 0;
  const { f, bindings, expected } = await setup(t, rankedDungeonV1, replay);
  assert.equal(expected.ok, false);
  assert.equal(expected.reason, 'invalidTransition');
  for (const times of [[7000, 67000], [67000, 68000, 128000]]) {
    bindings.TIMES = times;
    await f.restart();
    assert.equal(await (await f.worker()).deliver(message), 'leaseLost');
    assert.deepEqual(await progress(f.db), { revision: 0, received_at: 6499, bytes: null,
      lease_until: times.at(-1), status: 'pending', reason: null, cleared: 0 });
  }
  bindings.TIMES = [];
  bindings.NOW = 128000;
  await f.restart();
  const worker = await f.worker();
  assert.equal(await worker.deliver(message), 'rejected');
  assert.equal(await worker.deliver(message), 'skipped');
  assert.deepEqual(await receipt(f.db, player, runId), { runId, status: 'rejected', reason: expected.reason });
  assert.deepEqual(await f.results(), []);
});

test('incompatible pins cannot settle the job', async t => {
  const { replay } = await recording('v3-crafting');
  const { f } = await setup(t, { ...rankedDungeonV3, gathering: 'unknown' }, replay);
  const worker = await f.worker();
  await assert.rejects(async () => worker.deliver(message), /Invalid ranked attempt claim/);
  assert.equal((await progress(f.db)).revision, 0);
  assert.deepEqual(await f.results(), []);
});

test('wrong signing key leaves the checkpoint recoverable until evidence expiry', async t => {
  const { replay } = await recording('v1');
  const { f, bindings } = await setup(t, rankedDungeonV1, replay);
  assert.equal(await (await f.worker()).deliver(message), 'pending');
  const saved = await progress(f.db);
  const key = bindings.KEY;
  bindings.KEY = randomBytes(32).toString('hex');
  await f.restart();
  await assert.rejects(async () => (await f.worker()).deliver(message), /authenticate stored checkpoint/);
  assert.deepEqual(await progress(f.db), { ...saved, lease_until: 67000 });
  bindings.KEY = key;
  bindings.NOW = 67000;
  await f.restart();
  assert.equal(await (await f.worker()).deliver(message), 'pending');
  bindings.NOW = 6499 + 7 * 86400000;
  await f.restart();
  assert.equal(await (await f.worker()).deliver(message), 'skipped');
  assert.deepEqual(await receipt(f.db, player, runId), { runId, status: 'rejected', reason: 'evidenceExpired' });
  assert.deepEqual(await f.results(), []);
});
