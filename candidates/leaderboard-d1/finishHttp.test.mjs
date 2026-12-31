import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';
import { verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish.ts';
import { window } from '../../tests/helpers/rankedEarned.ts';
import { accountFixture, publish } from './accountFixture.mjs';
import { sevenReplay } from './sevenFixture.mjs';

const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');

test('new seven-board HTTP finish survives missed dispatch and duplicate delivery', async t => {
  const key = randomBytes(32);
  const session = { issuer: 'https://auth.invalid/auth/v1', subject: randomUUID(),
    sessionId: randomUUID(), expiresAt: Date.now() + 300000 };
  // Fix only the recording seed at construction. No request chooses the seed or run ID.
  const script = buildSync({ stdin: { resolveDir: import.meta.dirname, contents: `
    import { accountWorker } from './accountWorker.mjs';
    import jobs from './jobs.mjs';
    const http = accountWorker(async token => token === 'fictional' ? ${JSON.stringify(session)} : undefined,
      'open', () => ({ runId: crypto.randomUUID(), seed: ${window.seed} }));
    export default { ...jobs, ...http };
  ` }, bundle: true, format: 'esm', write: false, external: ['node:*'] }).outputFiles[0].text;
  const runtime = { script, compatibilityFlags: ['nodejs_compat'], bindings: { CHECKPOINT_KEY: key.toString('hex') } };
  const f = await accountFixture(t, runtime);
  const board = { ...productionFeatBoard, opensAt: 0, closesAt: Date.now() + 60000, finishBy: Date.now() + 120000 };
  await publish(f.db, board);
  async function request(path, method, status, body) {
    const url = '/leaderboard/account/' + path;
    const response = await f.fetch('https://api.invalid' + url, { method, body,
      headers: { Authorization: 'Bearer fictional', 'Content-Type': 'application/json' } });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    if (method === 'POST' && path.endsWith('/finish') && response.ok) assert.equal(response.headers.get('Location'), url);
    return data;
  }
  const owner = await request('session', 'POST', 200);
  await request('profile', 'PATCH', 200, '{"alias":"Finch"}');
  const attempt = await request('attempts', 'POST', 200, '{"startKey":"fresh"}');
  assert.deepEqual(attempt.ruleset, board);
  assert.equal(attempt.playerId, owner.id);
  const { runId } = attempt;
  const replay = sevenReplay(runId);
  const route = 'attempts/' + runId + '/finish';
  const pending = { runId, status: 'pending' };
  await request(route, 'GET', 404);
  // No producer on first submit. Only committed D1 evidence survives the restart.
  assert.deepEqual(await request(route, 'POST', 202, replay), pending);
  assert.deepEqual(await request(route, 'GET', 200), pending);
  const row = await f.db.prepare('SELECT received_at AS receivedAt, replay FROM ranked_finish_jobs').first();
  assert.equal(row.replay, replay);
  const job = { attempt, ...row };
  const prefix = verifyProductionFeatFinish(job, key);
  assert.equal(prefix.status, 'pending');
  const expected = verifyProductionFeatFinish({ ...job, checkpoint: prefix.checkpoint }, key);
  assert.equal(expected.status, 'verified');

  runtime.queueProducers = { FINISH_QUEUE: 'local' };
  runtime.queueConsumers = { local: { maxBatchSize: 1, maxBatchTimeout: 0 } };
  await f.restart();
  assert.deepEqual(await request(route, 'POST', 202, replay), pending);
  const deadline = Date.now() + 15000;
  let poll;
  do {
    await pause(75);
    poll = await request(route, 'GET', 200);
  } while (poll.status === 'pending' && Date.now() < deadline);
  assert.deepEqual(poll, { runId, status: 'verified' });
  assert.deepEqual(await request(route, 'POST', 200, replay), poll);
  assert.deepEqual(await request(route, 'POST', 409, replay + ' '), { error: 'submissionConflict' });
  const duplicate = await (await f.worker()).queue('local', [
    { id: 'duplicate', body: JSON.stringify({ runId }), timestamp: new Date(), attempts: 2 },
  ]);
  assert.deepEqual(duplicate.explicitAcks, ['duplicate']);
  assert.deepEqual(await request('attempts/' + runId, 'GET', 200), { ...attempt, status: 'finished' });
  assert.deepEqual(await f.db.prepare('SELECT received_at, revision, replay, checkpoint, lease_id FROM ranked_finish_jobs').first(),
    { received_at: row.receivedAt, revision: 2, replay: null, checkpoint: null, lease_id: null });
  assert.deepEqual((await f.db.prepare('SELECT run_id, floors_cleared, battles_won, state_hash FROM ranked_results').all()).results,
    [{ run_id: runId, floors_cleared: expected.score.floorsCleared, battles_won: expected.score.battlesWon, state_hash: expected.stateHash }]);
  t.diagnostic(JSON.stringify({ bytes: Buffer.byteLength(replay), checkpoint: prefix.checkpoint.length, score: expected.score }));
});
