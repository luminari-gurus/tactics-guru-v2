import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';
import { rankedDungeonCheckpointLimits as limits } from '../../src/server/rankedDungeonVerification.ts';
import { fixture, player } from './dispatchFixture.mjs';
import { enqueue } from './finish.mjs';
import { receipt } from './issuance.mjs';
import { claimMessage, complete, renew } from './processing.mjs';
import { source } from './sevenFixture.mjs';
import { startSevenSlices } from './sevenSlices.mjs';

const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');
const bundle = name => buildSync({
  entryPoints: [fileURLToPath(new URL(name, import.meta.url))],
  bundle: true, format: 'esm', write: false, external: ['node:*'],
}).outputFiles[0].text;

test('workerd resumes queued enemy commands from persisted D1 and settles once', async t => {
  const key = randomBytes(32);
  const runId = randomUUID();
  const received = Date.now() - 240000;
  const { lease, output, result } = source(t, key, runId, received);
  const { replay, attempt } = lease;
  const options = { script: bundle('./sevenWorkerFixture.mjs'), compatibilityFlags: ['nodejs_compat'],
    bindings: { FIXTURE_ID: runId, CHECKPOINT_KEY: key.toString('hex'), FIXTURE_NOW: received + 10 } };
  const f = await fixture(t, productionFeatBoard, options, received + 1);
  assert.deepEqual(await f.issue(runId, attempt.seed), attempt);
  assert.deepEqual(await enqueue(f.db, player, runId, replay, null, received), { runId, status: 'pending' });
  // Retain only fictional tokens in a test table to compare every queue commit.
  await f.db.prepare('CREATE TABLE trace (revision INTEGER PRIMARY KEY, token TEXT)').run();
  await f.db.prepare(`CREATE TRIGGER trace_slice AFTER UPDATE OF revision ON ranked_finish_jobs
    WHEN NEW.status = 'pending' BEGIN INSERT INTO trace VALUES (NEW.revision, NEW.checkpoint); END`).run();
  const row = () => f.db.prepare(`SELECT status, received_at, revision, checkpoint, lease_id, settlement_id,
    replay IS NULL AS cleared FROM ranked_finish_jobs`).first();
  const body = JSON.stringify({ runId });
  async function deliver(retry) {
    const event = await (await f.worker()).queue('local', [{ id: 'one', body, timestamp: new Date(), attempts: 1 }]);
    assert.equal(event.outcome, 'ok');
    assert.deepEqual(event.explicitAcks, retry ? [] : ['one']);
    assert.deepEqual(event.retryMessages, retry ? [{ msgId: 'one', delaySeconds: 60 }] : []);
  }

  const advance = startSevenSlices({ replay, attempt, receivedAt: received }, key);
  const expected = [];
  let boundary;
  for (;;) {
    const slice = advance();
    if (slice.status === 'complete') {
      assert.equal(expected.length * limits.work + slice.work, 732);
      break;
    }
    assert.equal(slice.status, 'pending');
    assert.equal(slice.work, 24);
    expected.push(slice.checkpoint);
    if (!boundary && expected.length >= 10 && slice.cursor.queued) boundary = expected.length;
  }
  assert.ok(boundary);
  for (let i = 0; i < boundary; i++) await deliver(true);
  const saved = await row();
  assert.equal(saved.revision, boundary);
  assert.ok(saved.checkpoint === expected[boundary - 1]);
  assert.equal(saved.received_at, received);

  // Crash with an outstanding claim. Simulate two lease periods without sleeping.
  const stale = await claimMessage(f.db, body, received + 20);
  options.bindings.FIXTURE_NOW = received + 21;
  await f.restart();
  assert.ok((await row()).checkpoint === saved.checkpoint);
  await deliver(false);
  assert.equal((await row()).lease_id, stale.leaseId);
  const next = await claimMessage(f.db, body, received + 60020);
  assert.equal(next.revision, stale.revision);
  assert.notEqual(next.leaseId, stale.leaseId);
  // Even a late caller still using its original, pre-expiry clock loses on ID.
  assert.equal(await renew(f.db, stale, received + 22), false);
  assert.equal(await complete(f.db, stale, output, received + 22), false);
  assert.equal(await renew(f.db, stale, received + 60021), false);
  assert.equal(await complete(f.db, stale, output, received + 60021), false);
  assert.deepEqual(await f.results(), []);
  assert.equal((await row()).lease_id, next.leaseId);

  delete options.bindings.FIXTURE_NOW;
  options.queueProducers = { FINISH_QUEUE: 'local' };
  options.queueConsumers = { local: { maxBatchSize: 1, maxBatchTimeout: 0 } };
  await f.restart();
  assert.equal((await (await f.worker()).scheduled({ cron: '* * * * *' })).outcome, 'ok');
  const deadline = Date.now() + 20000;
  while ((await row()).status === 'pending' && Date.now() < deadline) await pause(75);
  const done = await row();
  assert.equal(done.status, 'verified');
  assert.equal(done.revision, 31);
  assert.equal(done.received_at, received);
  assert.ok(done.settlement_id && done.cleared && !done.lease_id && !done.checkpoint);
  await f.restart();
  await deliver(false);
  assert.equal(await complete(f.db, next, output), false);
  assert.deepEqual(await row(), done);
  assert.deepEqual(await receipt(f.db, player, runId), { runId, status: 'verified' });
  const results = await f.results();
  assert.equal(results.length, 1);
  const [{ accepted_at, ...actual }] = results;
  assert.ok(accepted_at > attempt.ruleset.finishBy);
  assert.deepEqual(actual, result);

  const history = (await f.db.prepare('SELECT * FROM trace ORDER BY revision').all()).results;
  assert.equal(history.length, expected.length);
  for (const [i, entry] of history.entries()) {
    assert.equal(entry.revision, i + 1);
    assert.ok(entry.token === expected[i], 'Node token parity at revision ' + entry.revision);
  }
  const peak = Math.max(...history.map(entry => Buffer.byteLength(entry.token)));
  assert.ok(peak <= limits.bytes);
  t.diagnostic(`replay ${Buffer.byteLength(replay)}, restart revision ${boundary} token ${saved.checkpoint.length}, peak ${peak} bytes`);
});

test('a legacy seven-board token stays intact for its original Worker', async t => {
  const runId = randomUUID();
  const key = randomBytes(32);
  const received = Date.now() - 120000;
  const { lease, result } = source(t, key, runId, received);
  const options = { script: bundle('./sevenWorkerFixture.mjs'), compatibilityFlags: ['nodejs_compat'],
    bindings: { FIXTURE_ID: runId, CHECKPOINT_KEY: key.toString('hex'), FIXTURE_NOW: received + 10 } };
  const f = await fixture(t, productionFeatBoard, options, received + 1);
  assert.deepEqual(await f.issue(runId, lease.attempt.seed), lease.attempt);
  await enqueue(f.db, player, runId, lease.replay, null, received);
  const body = JSON.stringify({ runId });
  const first = await claimMessage(f.db, body, received + 2);
  assert.equal(await complete(f.db, first, { status: 'pending', checkpoint: lease.checkpoint }, received + 3), true);
  const event = () => f.worker().then(worker => worker.queue('local', [
    { id: 'legacy', body, timestamp: new Date(), attempts: 1 },
  ]));
  assert.deepEqual((await event()).retryMessages, [{ msgId: 'legacy', delaySeconds: 60 }]);
  const saved = await f.db.prepare('SELECT revision, checkpoint FROM ranked_finish_jobs').first();
  assert.equal(saved.revision, 1);
  assert.ok(saved.checkpoint === lease.checkpoint);
  assert.deepEqual(await f.results(), []);

  // Explicit harness selection after simulated expiry. No fallback in the adapter.
  options.script = bundle('./jobs.mjs');
  delete options.bindings.FIXTURE_NOW;
  await f.restart();
  assert.deepEqual((await event()).explicitAcks, ['legacy']);
  assert.deepEqual(await receipt(f.db, player, runId), { runId, status: 'verified' });
  const rows = await f.results();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state_hash, result.state_hash);
});
