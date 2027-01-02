import assert from 'node:assert/strict';
import test from 'node:test';
import { productionFeatBoard, rankedDungeonV6 } from '../../src/domain/rankedDungeonVersions.ts';
import { checkEmptyAuth, checkGameState, ensureBoard } from '../../scripts/d1-cd/board.mjs';
import { publish } from '../leaderboard-d1/accountFixture.mjs';
import { localWorker } from './localFixture.mjs';
import { onRequest } from './pages.mjs';
import { staging } from './releaseFixture.mjs';

test('only exact staging origin reaches the combined Worker and offline Brevo adapter', async t => {
  const { mf, options } = await localWorker(t);
  const origin = 'https://stage.invalid';
  const messages = staging(options, origin);
  const env = { RELEASE_ENV: 'staging', APP_ORIGIN: origin, STAGING_API: {
    fetch: request => mf.dispatchFetch(request.url, { method: request.method, headers: request.headers,
      body: request.body, duplex: 'half', redirect: 'manual' }),
  } };
  const route = (path, init, config = env) => onRequest({ request: new Request(new URL(path, origin), init),
    env: config, next: () => new Response('asset') });
  const health = '/leaderboard/healthz';
  assert.equal(await (await route('/dungeon')).text(), 'asset');
  assert.equal((await route('https://preview.invalid' + health)).status, 404);
  assert.equal((await route(health, {}, { ...env, PRODUCTION_API: env.STAGING_API })).status, 404);
  assert.equal((await route(health, {}, { ...env, STAGING_API: undefined })).status, 404);
  await mf.setOptions({ ...options, bindings: { ...options.bindings, CHECKPOINT_KEY: '' } });
  assert.equal((await route(health)).status, 503);
  await mf.setOptions({ ...options, bindings: { ...options.bindings, BREVO_API_KEY: '' } });
  assert.equal((await route(health)).status, 503);
  await mf.setOptions(options);
  assert.deepEqual(await (await route(health)).json(), { ok: true, revision: 'a'.repeat(40),
    environment: 'staging', version: 'fictional' });
  const callbackURL = origin + '/?account=verify';
  const email = 'player@example.invalid';
  const post = (path, body, cookie) => route(path, { method: 'POST', headers: { Origin: origin,
    'Content-Type': 'application/json', ...cookie && { cookie } }, body: JSON.stringify(body) });
  const issue = '/api/auth/sign-in/magic-link';
  assert.equal((await post(issue, { email, callbackURL: 'https://other.invalid/' })).status, 400);
  let attempts = 0;
  await mf.setOptions({ ...options, outboundService: async () => {
    attempts++;
    return new Response('sensitive provider response', { status: 429 });
  } });
  const failed = await post(issue, { email, callbackURL });
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.has('set-cookie'), false);
  assert.equal(await failed.text(), '');
  assert.equal(attempts, 1);
  await mf.setOptions(options);
  // Failed delivery also used a slot. Rejection must leave the last valid proof usable.
  for (let i = 0; i < 3; i++) assert.equal((await post(issue, { email, callbackURL })).status, 200);
  const sent = await post(issue, { email, callbackURL });
  assert.equal(sent.status, 200);
  const binding = sent.headers.get('set-cookie');
  assert.match(binding, /Secure; HttpOnly; SameSite=Strict; Max-Age=300/);
  const limited = await post(issue, { email, callbackURL });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.has('set-cookie'), false);
  assert.equal(messages.length, 4);
  const { url, method, key, message } = messages.at(-1);
  assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(method, 'POST');
  assert.equal(key, 'fictional');
  assert.deepEqual(message.to, [{ email }]);
  assert.deepEqual(message.sender, { email: 'game@example.invalid', name: 'Game' });
  assert.deepEqual(message.headers, { 'X-Sib-Sandbox': 'drop' });
  const [, link, , code] = message.textContent.split('\n');
  assert.equal(link, origin + '/api/auth/confirm');
  assert.equal(binding.includes(code), false);
  const scanner = await route(link);
  assert.equal(scanner.status, 200);
  assert.equal(scanner.headers.has('set-cookie'), false);
  assert.equal((await scanner.text()).includes(code), false);
  assert.equal((await route('/api/auth/magic-link/verify?token=fixture')).status, 404);
  const redeem = (cookie, value = code, from = origin) => route(link, { method: 'POST', body: 'code=' + value,
    headers: { cookie, Origin: from, 'Content-Type': 'application/x-www-form-urlencoded' } });
  const proof = binding.split(';')[0];
  assert.equal((await redeem('')).status, 400);
  assert.equal((await redeem(proof, code, 'https://other.invalid')).status, 403);
  assert.equal((await redeem(proof, 'x'.repeat(32))).status, 400);
  assert.equal((await redeem(proof, code + 'extra')).status, 400);
  const verified = await redeem(proof);
  assert.equal(verified.status, 303);
  assert.equal(verified.headers.get('Location'), callbackURL);
  assert.equal(await verified.text(), '');
  assert.equal((await redeem(proof)).status, 400);
  const cookie = verified.headers.get('set-cookie').split(';')[0];
  const account = '/leaderboard/account/';
  assert.equal((await post(account + 'session', {}, cookie)).status, 200);
  assert.equal((await route(account + 'profile', { method: 'PATCH', headers: { cookie, Origin: origin,
    'Content-Type': 'application/json' }, body: '{"alias":"Finch"}' })).status, 200);
  const start = () => post(account + 'attempts', { startKey: 'fresh' }, cookie);
  assert.deepEqual(await (await start()).json(), { error: 'admissionsClosed' });
  options.bindings.RANKED_ADMISSIONS = 'open';
  await mf.setOptions(options);
  const db = await mf.getD1Database('DB');
  const dates = { opensAt: 0, closesAt: Date.now() + 60000, finishBy: Date.now() + 120000 };
  const board = { ...productionFeatBoard, ...dates };
  const query = boardQuery(db);
  await assert.rejects(ensureBoard(query, board), /approved seven-feat board/);
  assert.equal((await (await route('/leaderboard/standings')).json()).ruleset, null);
  assert.deepEqual(await (await start()).json(), { error: 'noOpenRuleset' });
  options.bindings.RANKED_ADMISSIONS = 'closed';
  await mf.setOptions(options);
  const game = await mf.getD1Database('DB');
  await assert.rejects(checkEmptyAuth(boardQuery(await mf.getD1Database('AUTH_DB'))), /empty production auth/);
  await checkGameState(boardQuery(game), 'staging');
  await assert.rejects(checkGameState(boardQuery(game), 'production'), /Unexpected game state/);
  await assert.rejects(ensureBoard(boardQuery(game), board, bootstrap('production')), /approved seven-feat board/);
  await ensureBoard(boardQuery(game), board, bootstrap('staging'));
  await ensureBoard(boardQuery(game), board, { beforeInsert: assert.fail });
  assert.deepEqual(await (await route('/leaderboard/standings')).json(), {
    rulesets: [board.id], ruleset: { id: board.id, scoringVersion: board.scoringVersion }, rows: [],
  });
  assert.deepEqual(await (await start()).json(), { error: 'admissionsClosed' });
  options.bindings.RANKED_ADMISSIONS = 'open';
  await mf.setOptions(options);
  const attempt = await (await start()).json();
  assert.deepEqual(attempt.ruleset, { ...productionFeatBoard, ...dates });
  assert.deepEqual(await (await start()).json(), attempt);
  const final = await mf.getD1Database('DB');
  assert.equal(await final.prepare('SELECT count(*) FROM ranked_attempts').first('count(*)'), 1);
  await assert.rejects(checkGameState(boardQuery(final), 'staging'), /Unexpected game state/);
  await ensureBoard(boardQuery(final), board, { beforeInsert: assert.fail });
  await final.prepare('DELETE FROM finish_sweep').run();
  assert.equal((await route(health)).status, 503);
});

const bootstrap = environment => ({ environment, beforeInsert: async () => {} });

function boardQuery(db) {
  return async (sql, params = []) => (await db.prepare(sql).bind(...params).all()).results;
}

test('fresh game registration preserves exact rows and rejects competing or mismatched state', async t => {
  const { game, database } = await localWorker(t);
  await checkEmptyAuth(boardQuery(database));
  const query = boardQuery(game);
  const dates = { opensAt: 0, closesAt: Date.now() + 60000, finishBy: Date.now() + 120000 };
  const board = { ...productionFeatBoard, ...dates };
  await ensureBoard(query, board, bootstrap('production'));
  await checkGameState(query, 'production');
  await ensureBoard(query, board, { beforeInsert: assert.fail });
  await assert.rejects(ensureBoard(query, { ...board, closesAt: 1 }, { beforeInsert: assert.fail }), /approved seven-feat board/);
  await publish(game, { ...rankedDungeonV6, ...dates });
  await assert.rejects(ensureBoard(query, board, { beforeInsert: assert.fail }), /approved seven-feat board/);
  assert.equal(await game.prepare('SELECT count(*) AS n FROM rulesets').first('n'), 2);
});

test('a lone predecessor cannot be replaced or silently rolled forward', async t => {
  const { game } = await localWorker(t);
  const dates = { opensAt: 0, closesAt: Date.now() + 60000, finishBy: Date.now() + 120000 };
  await publish(game, { ...rankedDungeonV6, ...dates });
  await assert.rejects(ensureBoard(boardQuery(game), { ...productionFeatBoard, ...dates },
    { beforeInsert: assert.fail }), /approved seven-feat board/);
  assert.deepEqual((await game.prepare('SELECT id FROM rulesets').all()).results, [{ id: rankedDungeonV6.id }]);
});
