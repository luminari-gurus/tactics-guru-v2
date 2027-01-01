import assert from 'node:assert/strict';
import test from 'node:test';
import { productionFeatBoard, rankedDungeonV6 } from '../../src/domain/rankedDungeonVersions.ts';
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
  await publish(db, { ...rankedDungeonV6, ...dates });
  assert.deepEqual(await (await start()).json(), { error: 'noOpenRuleset' });
  await publish(db, { ...productionFeatBoard, ...dates });
  const attempt = await (await start()).json();
  assert.deepEqual(attempt.ruleset, { ...productionFeatBoard, ...dates });
  assert.deepEqual(await (await start()).json(), attempt);
  await db.prepare('DELETE FROM finish_sweep').run();
  assert.equal((await route(health)).status, 503);
});
