import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';
import { verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish.ts';
import { window } from '../../tests/helpers/rankedEarned.ts';
import { publish } from '../leaderboard-d1/accountFixture.mjs';
import { sevenReplay } from '../leaderboard-d1/sevenFixture.mjs';
import { releaseCallback, staging } from './releaseFixture.mjs';
import { localWorker } from './localFixture.mjs';

const origin = 'https://game.invalid';
const callbackURL = origin + '/?account=verify';
const headers = { Origin: origin, 'Content-Type': 'application/json' };

async function login(f, email) {
  const response = await f.mf.dispatchFetch(origin + '/api/auth/sign-in/magic-link', {
    method: 'POST', headers, body: JSON.stringify({ email, callbackURL }),
  });
  assert.equal(response.status, 200);
  const mail = f.mailbox.shift();
  assert.equal(mail.email, email);
  const link = await f.mf.dispatchFetch(mail.url, { redirect: 'manual' });
  assert.equal(link.headers.get('Location'), callbackURL);
  const cookie = link.headers.get('Set-Cookie').split(';')[0];
  const session = await (await f.mf.dispatchFetch(origin + '/api/auth/get-session', { headers: { cookie } })).json();
  assert.equal(session.user.emailVerified, true);
  return { cookie, 'X-Expected-Auth-User': session.user.id };
}

async function account(f, auth, path, method, status, body) {
  const response = await f.mf.dispatchFetch(origin + '/leaderboard/account/' + path, {
    method, headers: { ...headers, ...auth }, body,
  });
  assert.equal(response.status, status, method + ' ' + path);
  return response.json();
}

test('cookie-issued seven-board result survives a signed checkpoint restart and duplicate delivery', async t => {
  const email = 'finch@example.invalid';
  const old = await localWorker(t);
  const prior = await login(old, email);
  const previous = await account(old, prior, 'session', 'POST', 200);
  await account(old, prior, 'profile', 'PATCH', 200, '{"alias":"Former"}');

  const d1Persist = await mkdtemp(join(tmpdir(), 'ranked-cookie-'));
  t.after(() => rm(d1Persist, { recursive: true, force: true }));
  const f = await localWorker(t, { d1Persist, entry: `
    import { cookieWorker } from './worker.mjs';
    export default cookieWorker({ admissions: 'open',
      generate: () => ({ runId: crypto.randomUUID(), seed: ${window.seed} }) });
  ` });
  const key = randomBytes(32);
  f.options.bindings.CHECKPOINT_KEY = key.toString('hex');
  await f.mf.setOptions(f.options);
  const db = await f.mf.getD1Database('DB');
  const board = { ...productionFeatBoard, opensAt: 0, closesAt: Date.now() + 60000, finishBy: Date.now() + 120000 };
  await publish(db, board);
  const owner = await login(f, email);
  const expected = 'X-Expected-Auth-User';
  assert.notEqual(owner[expected], prior[expected]);
  await account(f, prior, 'session', 'POST', 401);
  const player = await account(f, owner, 'session', 'POST', 200);
  assert.notEqual(player.id, previous.id);
  assert.equal(player.alias, null);
  await account(f, owner, 'profile', 'PATCH', 200, '{"alias":"Finch"}');
  const start = '{"startKey":"fresh"}';
  await account(f, { ...owner, [expected]: prior[expected] }, 'attempts', 'POST', 401, start);
  const attempt = await account(f, owner, 'attempts', 'POST', 200, start);
  assert.deepEqual(attempt.ruleset, board);
  assert.equal(attempt.playerId, player.id);
  assert.equal(attempt.seed, window.seed);
  const { runId } = attempt;
  const replay = sevenReplay(runId);
  const path = 'attempts/' + runId + '/finish';
  const other = await login(f, 'other@example.invalid');
  await account(f, other, 'session', 'POST', 200);
  await account(f, { ...other, [expected]: owner[expected] }, path, 'POST', 401, replay);
  await account(f, other, path, 'POST', 404, replay);
  const pending = { runId, status: 'pending' };
  assert.deepEqual(await account(f, owner, path, 'POST', 202, replay), pending);

  // Missing producer. Deliver once manually, then lose the follow-up send.
  const deliver = async id => (await f.mf.getWorker()).queue('local', [
    { id, body: JSON.stringify({ runId }), timestamp: new Date(), attempts: 2 },
  ]);
  assert.deepEqual((await deliver('first')).retryMessages, [{ msgId: 'first', delaySeconds: 60 }]);
  const row = await db.prepare('SELECT received_at AS receivedAt, checkpoint, replay, revision FROM ranked_finish_jobs').first();
  assert.equal(row.revision, 1);
  assert.equal(row.replay, replay);
  const job = { attempt, receivedAt: row.receivedAt, replay };
  const prefix = verifyProductionFeatFinish(job, key);
  assert.equal(prefix.status, 'pending');
  assert.equal(row.checkpoint, prefix.checkpoint);
  const result = verifyProductionFeatFinish({ ...job, checkpoint: prefix.checkpoint }, key);
  assert.equal(result.status, 'verified');

  const messages = staging(f.options, origin);
  await f.restart();
  assert.deepEqual(await account(f, owner, path, 'GET', 200), pending);
  assert.equal((await (await f.mf.getWorker()).scheduled({ cron: '*/5 * * * *' })).outcome, 'ok');
  const deadline = Date.now() + 15000;
  let poll;
  do {
    await pause(75);
    poll = await account(f, owner, path, 'GET', 200);
  } while (poll.status === 'pending' && Date.now() < deadline);
  assert.deepEqual(poll, { runId, status: 'verified' });
  assert.deepEqual((await deliver('duplicate')).explicitAcks, ['duplicate']);
  assert.deepEqual(await account(f, owner, path, 'POST', 200, replay), poll);
  await account(f, other, path, 'GET', 404);
  const logout = await f.mf.dispatchFetch(origin + '/api/auth/sign-out', {
    method: 'POST', headers: { ...headers, ...owner },
  });
  assert.equal(logout.status, 200);
  await account(f, owner, path, 'GET', 401);
  const sent = await f.mf.dispatchFetch(origin + '/api/auth/sign-in/magic-link', {
    method: 'POST', headers, body: JSON.stringify({ email, callbackURL: releaseCallback }),
  });
  assert.equal(sent.status, 200);
  assert.equal(messages.length, 1);
  const verified = await f.mf.dispatchFetch(origin + '/api/auth/confirm', {
    method: 'POST', redirect: 'manual', body: 'code=' + messages[0].message.textContent.split('\n')[3],
    headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded',
      cookie: sent.headers.get('set-cookie').split(';')[0] },
  });
  assert.equal(verified.status, 303);
  const cookie = verified.headers.get('set-cookie').split(';')[0];
  const session = await (await f.mf.dispatchFetch(origin + '/api/auth/get-session', { headers: { cookie } })).json();
  const returning = { cookie, [expected]: session.user.id };
  assert.equal(returning[expected], owner[expected]);
  assert.deepEqual(await account(f, returning, path, 'GET', 200), poll);
  const restored = f.game;
  assert.deepEqual((await restored.prepare(`SELECT run_id, player_id, state_hash, revision, received_at
    FROM ranked_results JOIN ranked_attempts USING(run_id) JOIN ranked_finish_jobs USING(run_id)`).all()).results,
    [{ run_id: runId, player_id: player.id, state_hash: result.stateHash, revision: 2, received_at: row.receivedAt }]);
  const { floorsCleared, battlesWon } = result.score;
  const records = await account(f, returning, 'records', 'GET', 200);
  assert.deepEqual(records.recent, [{ ...poll, alias: 'Finch', rulesetId: board.id,
    receivedAt: row.receivedAt, score: { floorsCleared, battlesWon } }]);
  assert.deepEqual((await account(f, other, 'records', 'GET', 200)).recent, []);
  const standings = await (await f.mf.dispatchFetch(origin + '/leaderboard/standings')).json();
  assert.deepEqual(standings.rows, [{ alias: 'Finch', rank: 1, floorsCleared, battlesWon }]);
  assert.deepEqual([...old.outbound, ...f.outbound], []);
  t.diagnostic(JSON.stringify({ floorsCleared, battlesWon, bytes: Buffer.byteLength(replay), checkpoint: row.checkpoint.length }));
});
