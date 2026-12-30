import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { rankedDungeonV1, rankedDungeonV2, rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions.ts';
import { fixture, player } from './dispatchFixture.mjs';
import { enqueue, maxEvidenceAge } from './finish.mjs';
import { claimMessage, complete, submit } from './processing.mjs';
import jobs from './jobs.mjs';

const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');
const script = buildSync({
  entryPoints: [fileURLToPath(new URL('./jobs.mjs', import.meta.url))],
  bundle: true, format: 'esm', write: false, external: ['node:*'],
}).outputFiles[0].text;
const localQueue = {
  queueProducers: { FINISH_QUEUE: 'local' },
  queueConsumers: { local: { maxBatchSize: 1, maxBatchTimeout: 0 } },
};
const runtime = () => ({ script, compatibilityFlags: ['nodejs_compat'],
  bindings: { CHECKPOINT_KEY: randomBytes(32).toString('hex') } });
const ref = runId => JSON.stringify({ runId });
const progress = (db, id) => db.prepare(`SELECT revision, received_at, status, reason,
  length(checkpoint) AS bytes, replay IS NULL AS cleared FROM ranked_finish_jobs WHERE run_id = ?`).bind(id).first();

async function deliver(f, bodies, acks, retries = []) {
  const result = await (await f.worker()).queue('local', bodies.map((body, i) =>
    ({ body, id: String(i), timestamp: new Date(0), attempts: 1 })));
  assert.deepEqual(result, { outcome: 'ok', ackAll: false, retryBatch: { retry: false },
    explicitAcks: acks.map(String), retryMessages: retries.map(i => ({ msgId: String(i), delaySeconds: 60 })) });
}

async function recording(name) {
  const { expected, ...replay } = JSON.parse(await readFile(
    new URL('../../tests/fixtures/replays/ranked-dungeon-' + name + '.json', import.meta.url), 'utf8'));
  return { expected, replay, text: id => JSON.stringify(replay).replaceAll(replay.runId, id) };
}

for (const [pins, name] of [[rankedDungeonV1, 'v1'], [rankedDungeonV2, 'v2-vault'], [rankedDungeonV3, 'v3-crafting']]) {
  test('scheduled recovery and local queue continuations for ' + name, async t => {
    const options = runtime();
    const received = Date.now() - 120000;
    const f = await fixture(t, pins, options, received + 1);
    const { expected, replay, text } = await recording(name);
    const id = randomUUID();
    await f.issue(id, replay.seed);
    const missed = await submit(f.db, player, id, text(id), null, () => { throw Error('offline'); }, received);
    assert.equal(missed.failures.length, 1);

    // v1 recovers the initial miss. Later versions also lose a continuation.
    let stale;
    if (pins !== rankedDungeonV1) {
      await deliver(f, [ref(id)], [], [0]);
      const row = await progress(f.db, id);
      assert.equal(row.revision, 1);
      assert.ok(row.bytes > 0 && row.bytes <= 256 * 1024);
      stale = await claimMessage(f.db, ref(id), Date.now() - 61000);
      assert.equal(stale.receivedAt, received);
    }
    Object.assign(options, localQueue);
    await f.restart();
    const tick = await (await f.worker()).scheduled({ cron: '* * * * *', scheduledTime: 0 });
    assert.equal(tick.outcome, 'ok');
    const deadline = Date.now() + 10000;
    while ((await progress(f.db, id)).status === 'pending' && Date.now() < deadline) await pause(30);
    assert.deepEqual(await progress(f.db, id), { status: 'verified', reason: null,
      received_at: received, revision: 14, bytes: null, cleared: 1 });
    if (stale) assert.equal(await complete(f.db, stale, { status: 'rejected', reason: 'invalidReplay' }), false);
    await deliver(f, [ref(id), ref(id)], [0, 1]);
    const results = await f.results();
    assert.equal(results.length, 1);
    assert.equal(results[0].run_id, id);
    assert.equal(results[0].battles_won, expected.score.battlesWon);
    assert.equal(results[0].floors_cleared, expected.score.floorsCleared);
  });
}

test('mixed workerd batch isolates failures, invalid references, duplicate leases and overflow', async t => {
  const now = Date.now();
  const f = await fixture(t, rankedDungeonV3, runtime(), now + 1);
  const ids = Array.from({ length: 4 }, () => randomUUID());
  const { replay, text } = await recording('v3-crafting');
  for (const id of ids) {
    await f.issue(id, replay.seed);
    await enqueue(f.db, player, id, id === ids[0] ? text(id) : '{}', null, now);
  }
  const [bad, valid, busy, overflow] = ids.map(ref);
  await f.db.prepare("UPDATE ranked_finish_jobs SET checkpoint = 'broken' WHERE run_id = ?").bind(ids[0]).run();
  await claimMessage(f.db, busy);
  await deliver(f, [bad, valid, busy, ref('missing'), overflow], [1, 2, 3], [0, 4]);
  assert.equal((await progress(f.db, ids[0])).revision, 0);
  assert.equal((await progress(f.db, ids[1])).status, 'rejected');
  assert.equal((await progress(f.db, ids[2])).revision, 0);
  await deliver(f, ['{', { runId: ids[3] }, JSON.stringify({ runId: ids[3], receivedAt: now }),
    ref('a'.repeat(65)), valid + ' '], [0, 1, 2, 3, 4]);
  assert.equal((await progress(f.db, ids[3])).revision, 0);
  await deliver(f, [valid, overflow], [0, 1]);
  assert.equal((await progress(f.db, ids[1])).revision, 1);
  assert.equal((await progress(f.db, ids[3])).status, 'rejected');
  assert.deepEqual(await f.results(), []);
});

test('one sweep page per tick survives restart, failed sends and expiry backlog', async t => {
  const now = Date.now();
  const f = await fixture(t, rankedDungeonV3, runtime(), now + 1);
  // Seed backlog directly across the admission cap to exercise pagination.
  const ids = Array.from({ length: 11 }, () => randomUUID());
  for (const [i, id] of ids.entries()) {
    await f.issue(id);
    await f.db.prepare(`INSERT INTO ranked_finish_jobs (run_id, status, replay, digest, received_at)
      VALUES (?, 'pending', '{}', 'fixture', ?)`).bind(id, i < 5 ? now : now - maxEvidenceAge).run();
  }
  const sent = [];
  const tick = () => jobs.scheduled({}, { DB: f.db, FINISH_QUEUE: {
    async send(body, options) {
      assert.deepEqual(options, { contentType: 'text' });
      sent.push(body);
      if (sent.length === 1) throw Error('offline');
    },
  } });
  const expired = () => f.db.prepare("SELECT count(*) AS n FROM ranked_finish_jobs WHERE reason = 'evidenceExpired'").first('n');
  await deliver(f, [ref(ids[5])], [0]);
  assert.equal(await expired(), 1);
  await assert.rejects(tick(), /dispatch failed/);
  assert.deepEqual(sent, ids.slice(0, 4).map(ref));
  assert.equal(await expired(), 5);
  await f.restart();
  await tick();
  assert.deepEqual(sent, ids.slice(0, 5).map(ref));
  assert.equal(await expired(), 6);
  await tick();
  assert.deepEqual(sent.slice(5), ids.slice(0, 4).map(ref));
});
