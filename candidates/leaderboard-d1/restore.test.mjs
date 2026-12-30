import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { surveyReplay } from '../../experiments/cloudflare-leaderboard/survey.ts';
import { rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions.ts';
import { verifyRankedDungeonReplay } from '../../src/domain/rankedDungeonReplay.ts';
import { createRankedDungeonVerificationWorker } from '../../src/server/rankedDungeonVerification.ts';
import { fixture, player } from './dispatchFixture.mjs';
import { getAttempt } from './issuance.mjs';
import { fromSQLite, fromD1, copyPending } from './pendingCopy.mjs';
import { claimMessage, complete } from './processing.mjs';
import { source } from './sevenFixture.mjs';

const ref = runId => JSON.stringify({ runId });
const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');

function surveys(store, sql, key, received, replay, uuid) {
  store.publishRuleset({ ...rankedDungeonV3, opensAt: 6000, closesAt: 8000, finishBy: received + 1 });
  const text = JSON.stringify({ ...replay, inputs: replay.inputs.flatMap(group =>
    group.type === 'walk' ? group.cells.map(cell => ({ type: 'walk', cells: [cell] })) : [group]) });
  const verify = createRankedDungeonVerificationWorker(key);
  return [replay.runId, uuid].map(id => {
    const bytes = text.replaceAll(replay.runId, id);
    sql.prepare(`INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
      VALUES (?, 'fixture', ?, ?, ?, 'open', 7000, 'Runner')`).run(id, id, rankedDungeonV3.id, replay.seed);
    assert.equal(store.finishes.enqueue('fixture', id, bytes, undefined, received).status, 'pending');
    let lease = store.finishes.claimForWorker(received + 4);
    assert.equal(lease.runId, id);
    const expected = verifyRankedDungeonReplay(bytes, lease.attempt, 'fixture');
    assert.equal(expected.ok, true);
    for (let i = 0; i < 259; i++) {
      const output = verify(lease.replay, lease.attempt, 'fixture', lease.checkpoint);
      assert.equal(output.status, 'pending');
      assert.equal(store.finishes.complete(lease, output, received + 4), true);
      lease = store.finishes.claimForWorker(received + 4);
    }
    assert.equal(lease.revision, 259);
    return { lease, result: { run_id: id, floors_cleared: expected.score.floorsCleared,
      battles_won: expected.score.battlesWon, state_hash: expected.stateHash } };
  });
}

test('copy and clean restore of leased ordinary and seven-feat evidence', async t => {
  const key = randomBytes(32);
  const received = Date.now() - 180000;
  const replay = surveyReplay();
  const uuid = randomUUID(), sevenId = randomUUID();
  let snapshot, ordinary;
  const seven = source(t, key, sevenId, received, (store, sql) => {
    ordinary = surveys(store, sql, key, received, replay, uuid);
    snapshot = fromSQLite(sql);
  });
  for (const job of snapshot.ranked_finish_jobs) {
    t.diagnostic(`${job.run_id}: ${Buffer.byteLength(job.replay)} replay, ${job.checkpoint.length} checkpoint`);
  }
  assert.equal(Buffer.byteLength(ordinary[0].lease.replay), 204845);
  assert.equal(ordinary[0].lease.checkpoint.length, 131730);
  const first = await fixture(t, null);
  await first.db.prepare(`CREATE TRIGGER interrupt_copy BEFORE INSERT ON ranked_finish_jobs
    WHEN (SELECT count(*) FROM ranked_finish_jobs) = 1
    BEGIN SELECT RAISE(ABORT, 'interrupted copy'); END`).run();
  await assert.rejects(copyPending(first.db, snapshot), /interrupted copy/);
  await first.restart();
  assert.ok(Object.values(await fromD1(first.db)).every(rows => rows.length === 0));
  await first.db.prepare('DROP TRIGGER interrupt_copy').run();
  await copyPending(first.db, snapshot);
  await first.restart();
  const backup = await fromD1(first.db);
  assert.deepEqual(backup, snapshot);

  // Independent storage directory. No job handlers until the copy is checked.
  const options = {};
  const restored = await fixture(t, null, options);
  await copyPending(restored.db, backup);
  await restored.restart();
  assert.deepEqual(await fromD1(restored.db), snapshot);
  for (const { lease } of [...ordinary, seven]) {
    const attempt = await getAttempt(restored.db, player, lease.runId);
    assert.equal(JSON.stringify(attempt), JSON.stringify(lease.attempt));
    const job = snapshot.ranked_finish_jobs.find(row => row.run_id === lease.runId);
    assert.equal(job.received_at, received);
    assert.equal(job.lease_id, lease.leaseId);
    assert.ok(Date.now() > job.lease_until && job.lease_until > attempt.ruleset.finishBy);
    assert.equal(await claimMessage(restored.db, ref(lease.runId), job.lease_until - 1), undefined);
  }

  // Original dispatch fixture has a short synthetic ID. Use its original
  // signed verifier path, never relax the queue's UUID admission check.
  const verify = createRankedDungeonVerificationWorker(key);
  const short = ref(replay.runId);
  for (let revision = 259; revision < 275; revision++) {
    const lease = await claimMessage(restored.db, short);
    assert.equal(lease.revision, revision);
    const output = verify(lease.replay, lease.attempt, lease.attempt.playerId, lease.checkpoint);
    if (revision === 274) {
      assert.equal(output.result.ok, true);
      assert.equal(await complete(restored.db, lease, { ...output.result, status: 'verified' }), true);
    } else {
      assert.equal(output.status, 'pending');
      assert.equal(await complete(restored.db, lease, output), true);
    }
    if (revision === 259) {
      const advanced = await fromD1(restored.db);
      await assert.rejects(copyPending(restored.db, backup), /UNIQUE constraint failed/);
      assert.deepEqual(await fromD1(restored.db), advanced);
    }
  }
  assert.equal(await claimMessage(restored.db, short), undefined);

  Object.assign(options, {
    script: buildSync({
      entryPoints: [fileURLToPath(new URL('./jobs.mjs', import.meta.url))],
      bundle: true, format: 'esm', write: false, external: ['node:*'],
    }).outputFiles[0].text,
    compatibilityFlags: ['nodejs_compat'], bindings: { CHECKPOINT_KEY: key.toString('hex') },
    queueProducers: { FINISH_QUEUE: 'local' }, queueConsumers: { local: { maxBatchSize: 1, maxBatchTimeout: 0 } },
  });
  await restored.restart();
  const worker = await restored.worker();
  assert.equal((await worker.scheduled({ cron: '* * * * *' })).outcome, 'ok');
  const deadline = Date.now() + 30000;
  const pending = () => restored.db.prepare("SELECT count(*) AS n FROM ranked_finish_jobs WHERE status = 'pending'").first('n');
  while (await pending() && Date.now() < deadline) await pause(100);
  assert.equal(await pending(), 0);
  const references = [replay.runId, uuid, sevenId];
  const duplicate = await worker.queue('local', references.map(id =>
    ({ body: ref(id), id, timestamp: new Date(0), attempts: 2 })));
  assert.deepEqual(duplicate.retryMessages, []);
  assert.deepEqual(duplicate.explicitAcks, references);
  const results = await restored.db.prepare('SELECT run_id, floors_cleared, battles_won, state_hash FROM ranked_results').all();
  assert.equal(results.results.length, 3);
  for (const { result } of [...ordinary, seven]) {
    assert.deepEqual(results.results.find(row => row.run_id === result.run_id), result);
  }
  assert.deepEqual(await fromD1(first.db), backup);
});
