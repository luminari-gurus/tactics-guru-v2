import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions.ts';
import { verifyRankedDungeonReplay } from '../../src/domain/rankedDungeonReplay.ts';
import { createRankedDungeonVerificationWorker } from '../../src/server/rankedDungeonVerification.ts';
import { rankedDungeonProductionFeats as feats } from '../../src/domain/rankedDungeonProductionFeats.ts';
import { decodeProductionFeatReplay, openProductionCheckpoint, advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay.ts';
import { surveyReplay } from '../../experiments/cloudflare-leaderboard/survey.ts';
import { enqueue } from './finish.mjs';
import { receipt, startAttempt } from './issuance.mjs';
import { claimMessage, complete, submit, sweep } from './processing.mjs';

const { Miniflare } = createRequire(join(process.env.MF_ROOT, 'package.json'))('miniflare');
const player = { trustedPlayerId: 'fixture' };
const ref = runId => JSON.stringify({ runId });
const pending = runId => ({ runId, status: 'pending' });

async function fixture(t, pins = rankedDungeonV3) {
  const dir = await mkdtemp(join(tmpdir(), 'dispatch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let mf, db;
  async function restart() {
    await mf?.dispose();
    mf = new Miniflare({
      host: '127.0.0.1', port: 0, modules: true, script: 'export default {}', cf: false,
      compatibilityDate: '2026-07-01', outboundService: () => new Response(null, { status: 403 }),
      d1Databases: { DB: 'fictional' }, d1Persist: dir,
    });
    db = await mf.getD1Database('DB');
  }
  await restart();
  t.after(() => mf.dispose());
  for (const name of ['0001-standings', '0002-personal', '0003-alias', '0004-attempts',
    '0005-issuance', '0006-finish', '0007-processing']) {
    const sql = await readFile(new URL('./' + name + '.sql', import.meta.url), 'utf8');
    await db.batch(sql.split(/;(?=\s*$)/m).filter(s => s.trim()).map(s => db.prepare(s)));
  }
  await db.prepare("INSERT INTO player_profiles (id, alias) VALUES ('fixture', 'Runner')").run();
  await db.prepare(`INSERT INTO rulesets (id, opens_at, closes_at, finish_by, encounter_policy,
    replay_version, rules_version, rng_version, content_version, scoring_version, material_loot, gathering)
    VALUES (?, 0, 6000, 6500, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(pins.id, pins.encounterPolicy,
      pins.replayVersion, pins.rulesVersion, pins.rngVersion, pins.contentVersion, pins.scoringVersion,
      pins.materialLoot ?? null, pins.gathering ?? null).run();
  return { get db() { return db; }, restart,
    issue: (runId, seed = 1) => startAttempt(db, player, runId, {
      admit: true, now: 1000, generate: () => ({ runId, seed }),
    }),
    results: async () => (await db.prepare('SELECT * FROM ranked_results').all()).results,
  };
}

test('commit before send, continue across failures and pages, retry only eligible references', async t => {
  const f = await fixture(t);
  const cause = new Error('offline');
  for (const id of ['a', 'b', 'c', 'd']) await f.issue(id);
  await assert.rejects(submit(f.db, player, 'a', 'é'.repeat(131073), null, assert.fail, 6499), /size/);
  assert.equal(await receipt(f.db, player, 'a'), undefined);
  const seen = [];
  const result = await submit(f.db, player, 'a', '{}', null, async message => {
    seen.push([message, await receipt(f.db, player, 'a')]);
    throw cause;
  }, 6499);
  assert.deepEqual(seen, [[ref('a'), pending('a')]]);
  assert.deepEqual(result, { receipt: pending('a'), failures: [{ runId: 'a', cause }] });
  for (const id of ['b', 'c', 'd']) await enqueue(f.db, player, id, '{}', null, 6499);
  await f.restart();
  const sent = [];
  const send = message => {
    sent.push(message);
    if (message !== ref('b')) throw cause;
  };
  const page = await sweep(f.db, send, 7000, { limit: 3 });
  assert.deepEqual(page.failures, ['a', 'c'].map(runId => ({ runId, cause })));
  assert.ok(page.next);
  const last = await sweep(f.db, send, 7000, { after: page.next, limit: 3 });
  assert.deepEqual(last, { next: null, failures: [{ runId: 'd', cause }] });
  assert.deepEqual(sent, ['a', 'b', 'c', 'd'].map(ref));
  await assert.rejects(sweep(f.db, send, 7000, { limit: 33 }), RangeError);
  await assert.rejects(claimMessage(f.db, '{"runId":"a","replay":"x"}', 7000), /reference/);
  assert.equal(await claimMessage(f.db, ref('unknown'), 7000), undefined);
  const b = await claimMessage(f.db, sent[1], 7000);
  assert.equal(b.runId, 'b');
  assert.equal(await claimMessage(f.db, sent[1], 7001), undefined);
  const retry = [];
  assert.deepEqual(await sweep(f.db, m => retry.push(m), 7001), { failures: [], next: null });
  assert.deepEqual(retry, ['a', 'c', 'd'].map(ref));
  assert.equal(await complete(f.db, b, { status: 'rejected', reason: 'invalidReplay' }, 7002), true);
  assert.equal(await claimMessage(f.db, sent[1], 7003), undefined);
  const expired = [];
  const cutoff = 6499 + 7 * 86400000;
  await sweep(f.db, m => expired.push(m), cutoff, { limit: 1 });
  assert.equal(await f.db.prepare("SELECT count(*) AS n FROM ranked_finish_jobs WHERE status = 'pending'").first('n'), 2);
  await sweep(f.db, m => expired.push(m), cutoff);
  assert.deepEqual(expired, []);
  assert.equal((await receipt(f.db, player, 'a')).reason, 'evidenceExpired');
});

test('recover missed send, reclaim large signed checkpoint and settle once after cutoff', async t => {
  const f = await fixture(t);
  const replay = surveyReplay();
  const { runId, seed } = replay;
  const text = JSON.stringify({ ...replay, inputs: replay.inputs.flatMap(group =>
    group.type === 'walk' ? group.cells.map(cell => ({ type: 'walk', cells: [cell] })) : [group]) });
  const attempt = await f.issue(runId, seed);
  const expected = verifyRankedDungeonReplay(text, attempt, player.trustedPlayerId);
  assert.equal(expected.ok, true);
  assert.deepEqual(expected.score, { battlesWon: 31, floorsCleared: 9 });
  assert.equal(Buffer.byteLength(text), 204845);
  assert.equal(Buffer.byteLength(ref(runId)), 31);
  const key = randomBytes(32);
  let verify = createRankedDungeonVerificationWorker(key);
  assert.deepEqual(await enqueue(f.db, player, runId, text, null, 6499), pending(runId));
  await f.restart();
  const sent = [];
  const send = m => sent.push(m);
  await sweep(f.db, send, 7000);
  assert.deepEqual(await submit(f.db, player, runId, text, null, send, 7000),
    { receipt: pending(runId), failures: [] });
  assert.deepEqual(await submit(f.db, player, runId, text + ' ', null, send, 7000),
    { receipt: { error: 'submissionConflict' }, failures: [] });
  assert.deepEqual(sent, [ref(runId), ref(runId)]);
  const leases = await Promise.all(sent.map(m => claimMessage(f.db, m, 7000)));
  assert.equal(leases.filter(Boolean).length, 1);
  let lease = leases.find(Boolean), now = 7000, peak = 0;
  const terminal = { status: 'verified', score: expected.score, stateHash: expected.stateHash };
  for (let revision = 0; revision < 275; revision++) {
    assert.equal(lease.receivedAt, 6499);
    assert.equal(lease.revision, revision);
    assert.deepEqual(lease.attempt, attempt);
    assert.ok(lease.replay === text);
    if (revision === 259) {
      assert.equal(Buffer.byteLength(lease.checkpoint), 131730);
      const stale = lease;
      await f.restart();
      verify = createRankedDungeonVerificationWorker(key);
      now += 60000;
      assert.equal(await claimMessage(f.db, sent[0], now - 1), undefined);
      const recovered = [];
      await sweep(f.db, m => recovered.push(m), now);
      assert.deepEqual(recovered, [ref(runId)]);
      lease = await claimMessage(f.db, recovered[0], now);
      assert.ok(lease.checkpoint === stale.checkpoint);
      assert.equal(lease.receivedAt, 6499);
      assert.equal(await complete(f.db, stale, terminal, now), false);
    }
    const output = verify(lease.replay, lease.attempt, lease.attempt.playerId, lease.checkpoint);
    if (revision === 274) {
      assert.equal(output.status, 'complete');
      assert.deepEqual(output.result, expected);
      assert.equal(await complete(f.db, lease, { ...output.result, status: 'verified' }, now), true);
      break;
    }
    assert.equal(output.status, 'pending');
    peak = Math.max(peak, Buffer.byteLength(output.checkpoint));
    assert.equal(await complete(f.db, lease, output, now), true);
    assert.deepEqual(await f.results(), []);
    assert.deepEqual(await receipt(f.db, player, runId), pending(runId));
    const previous = lease;
    lease = await claimMessage(f.db, sent[0], ++now);
    if (revision === 259) assert.equal(await complete(f.db, previous, terminal, now), false);
  }
  assert.equal(peak, 152848);
  await f.restart();
  assert.equal(await complete(f.db, lease, terminal, now), false);
  assert.equal(await claimMessage(f.db, sent[0], now), undefined);
  const verified = { runId, status: 'verified' };
  assert.deepEqual(await receipt(f.db, player, runId), verified);
  assert.deepEqual(await submit(f.db, player, runId, text, null, send, now), { receipt: verified, failures: [] });
  await sweep(f.db, send, now);
  assert.deepEqual(sent, [ref(runId), ref(runId)]);
  assert.deepEqual(await f.results(), [{ run_id: runId, accepted_at: now, floors_cleared: 9,
    battles_won: 31, state_hash: expected.stateHash }]);
});

// Dormant format, test-only pins. No registration, new issuance policy or score.
test('decode, open and advance use the first receipt across cutoff and restart', async t => {
  const f = await fixture(t, feats);
  const { runId, seed, inputs } = JSON.parse(await readFile(
    new URL('../../tests/fixtures/replays/ranked-dungeon-v2-vault.json', import.meta.url), 'utf8'));
  const record = (id, cells) => JSON.stringify({
    runId: id, seed, rulesetId: feats.id, encounterPolicy: feats.encounterPolicy, version: feats.replayVersion,
    versions: { rules: feats.rulesVersion, rng: feats.rngVersion, content: feats.contentVersion,
      mechanics: feats.mechanicsVersion, progression: feats.progressionVersion },
    inputs: cells.map(cell => ({ type: 'walk', cells: [cell] })),
  });
  const cells = inputs[0].cells;
  await f.issue('late', seed);
  await f.issue(runId, seed);
  const sent = [];
  const send = message => sent.push(message);
  assert.deepEqual(await submit(f.db, player, 'late', record('late', cells), null, send, 6500),
    { receipt: { error: 'finishWindowClosed' }, failures: [] });
  assert.equal(await receipt(f.db, player, 'late'), undefined);
  const text = record(runId, cells);
  for (const now of [6499, 7000]) {
    assert.deepEqual(await submit(f.db, player, runId, text, null, send, now),
      { receipt: pending(runId), failures: [] });
  }
  assert.deepEqual(sent, [ref(runId), ref(runId)]);
  const first = await claimMessage(f.db, sent[0], 7001);
  const { createdAt, ruleset } = first.attempt;
  const window = { runId, seed, createdAt, ...ruleset };
  assert.equal(first.receivedAt, 6499);
  assert.equal(decodeProductionFeatReplay(first.replay, window, 7001), null);
  const decoded = decodeProductionFeatReplay(first.replay, window, first.receivedAt);
  const part = inputs => JSON.stringify({ ...decoded, inputs });
  const checkpoint = advanceProductionCheckpoint(null, part(decoded.inputs.slice(0, 2)), window, first.receivedAt);
  assert.ok(checkpoint);
  assert.equal(await complete(f.db, first, { status: 'pending', checkpoint }, 7002), true);
  await f.restart();
  const second = await claimMessage(f.db, sent[1], 8000);
  assert.equal(second.receivedAt, 6499);
  assert.equal(openProductionCheckpoint(second.checkpoint, window, 8000), null);
  assert.ok(openProductionCheckpoint(second.checkpoint, window, second.receivedAt));
  const rest = part(decoded.inputs.slice(2));
  assert.equal(advanceProductionCheckpoint(second.checkpoint, rest, window, 8000), null);
  const resumed = advanceProductionCheckpoint(second.checkpoint, rest, window, second.receivedAt);
  assert.ok(resumed);
  assert.equal(resumed, advanceProductionCheckpoint(null, text, window, 6499));
  assert.deepEqual(await f.results(), []);
});
