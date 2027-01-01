import assert from 'node:assert/strict';
import test from 'node:test';
import { productionFeatBoard, rankedDungeonV6 } from '../../src/domain/rankedDungeonVersions.ts';
import { publish } from '../leaderboard-d1/accountFixture.mjs';
import { localWorker } from './localFixture.mjs';
import { onRequest } from './pages.mjs';
import { staging } from './releaseFixture.mjs';

test('only exact staging origin reaches the combined Worker and offline HTTPS relay', async t => {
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
  await mf.setOptions(options);
  assert.deepEqual(await (await route(health)).json(), { ok: true, revision: 'a'.repeat(40),
    environment: 'staging', version: 'fictional' });
  const callbackURL = origin + '/?account=verify';
  const email = 'player@example.invalid';
  const post = (path, body, cookie) => route(path, { method: 'POST', headers: { Origin: origin,
    'Content-Type': 'application/json', ...cookie && { cookie } }, body: JSON.stringify(body) });
  const issue = '/api/auth/sign-in/magic-link';
  assert.equal((await post(issue, { email, callbackURL: 'https://other.invalid/' })).status, 400);
  assert.equal((await post(issue, { email, callbackURL })).status, 200);
  assert.equal(messages.length, 1);
  const [{ url, method, token, message }] = messages;
  assert.equal(url, 'https://relay.invalid/send');
  assert.equal(method, 'POST');
  assert.equal(token, 'Bearer fictional');
  assert.equal(message.to, email);
  assert.equal(message.from, 'game@example.invalid');
  const link = new URL(message.text.split('\n')[1]);
  assert.equal(link.origin, origin);
  const verified = await route(link);
  assert.equal(verified.headers.get('Location'), callbackURL);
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
