import assert from 'node:assert/strict';
import test from 'node:test';
import { adapter, modeFor, origin, routes } from './build.mjs';

const head = 'a'.repeat(40);
const env = { APP_ORIGIN: origin, RELEASE_ENV: 'production', CF_PAGES_BRANCH: 'main',
  CF_PAGES_COMMIT_SHA: head, D1_PAGES_MODE: 'health' };
const load = async mode => (await import('data:text/javascript;base64,' +
  Buffer.from(await adapter(mode)).toString('base64'))).default;

test('only explicit clean main settings opt in, previews remain static', () => {
  assert.equal(modeFor(env, head), 'health');
  assert.equal(modeFor({ ...env, D1_PAGES_MODE: 'active' }, head), 'active');
  assert.equal(modeFor({ CF_PAGES_BRANCH: 'preview' }, head), 'preview');
  for (const change of [{ CF_PAGES_BRANCH: 'preview' }, { CF_PAGES_COMMIT_SHA: 'old' },
    { APP_ORIGIN: 'https://wrong.invalid' }, { RELEASE_ENV: 'staging' }, { D1_PAGES_MODE: '' },
    { VITE_D1_ACCOUNT_ORIGIN: origin }, { VITE_LEADERBOARD_API_ORIGIN: origin },
    { VITE_LOCAL_FEAT_PLAYTEST: 'start' }, { VITE_LOCAL_FEAT_PLAYTEST: 'resume' }]) {
    assert.throws(() => modeFor({ ...env, ...change }, head));
  }
  assert.deepEqual(routes.include, ['/api/auth', '/api/auth/*', '/leaderboard', '/leaderboard/*']);
});

test('maintenance exposes only the exact health GET and preserves static assets', async () => {
  const worker = await load('health');
  const config = { ...env, ASSETS: { fetch: () => new Response('asset') },
    PRODUCTION_API: { fetch: () => new Response(null, { status: 404 }) } };
  const get = (path, options) => worker.fetch(new Request(origin + path, options), config);
  assert.equal(await (await get('/')).text(), 'asset');
  assert.equal((await get('/leaderboard/healthz')).status, 404);
  assert.equal((await get('/leaderboard/healthz', { method: 'POST' })).status, 503);
  for (const path of ['/api/auth/get-session', '/leaderboard/standings', '/leaderboard/account/session']) {
    assert.equal((await get(path)).status, 503);
  }
});

test('active proxy preserves confirmation cookies and rejects mismatched bindings', async () => {
  const worker = await load('active');
  const url = origin + '/api/auth/confirm?proof=fixture';
  const service = { fetch: assert.fail };
  for (const change of [{ PRODUCTION_API: undefined }, { STAGING_API: service },
    { APP_ORIGIN: 'https://wrong.invalid' }, { RELEASE_ENV: 'staging' }]) {
    assert.equal((await worker.fetch(new Request(origin + '/leaderboard/healthz'),
      { ...env, PRODUCTION_API: service, ...change })).status, 503);
  }
  assert.equal((await worker.fetch(new Request('https://preview.invalid/leaderboard/healthz'),
    { ...env, PRODUCTION_API: service })).status, 404);
  for (const method of ['GET', 'POST']) {
    const response = await worker.fetch(new Request(url, { method, body: method === 'POST' ? 'fixture' : undefined,
      headers: { Cookie: 'test=ok', Origin: origin, 'CF-Access-Client-Id': 'fixture' } }),
    { ...env, PRODUCTION_API: { async fetch(req) {
      assert.equal(req.url, url);
      assert.equal(req.method, method);
      assert.equal(req.redirect, 'manual');
      assert.equal(req.headers.get('Cookie'), 'test=ok');
      assert.equal(req.headers.get('Origin'), origin);
      assert(!req.headers.has('CF-Access-Client-Id'));
      assert.equal(await req.text(), method === 'POST' ? 'fixture' : '');
      return new Response(null, { status: 303, headers: [['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2']] });
    } } });
    assert.deepEqual(response.headers.getSetCookie(), ['a=1', 'b=2']);
  }
});
