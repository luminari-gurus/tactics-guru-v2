import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { checkSource, digest } from './build.mjs';

const { SITE: site, ORIGIN: origin, REVISION: revision } = process.env;
const read = path => readFileSync(join(site, path), 'utf8');
checkSource(origin, revision);
const receipt = JSON.parse(read('../receipt.json'));
assert.equal(receipt.digest, digest(site));
assert.equal(receipt.revision, revision);
assert.equal(receipt.origin, origin);
assert.equal(receipt.target, 'staging');
const { default: worker } = await import(pathToFileURL(join(site, '_worker.js')));

test('restricted routes, exact checkout and cookie-only game build', () => {
  assert.throws(() => checkSource(origin, '0'.repeat(40)), /Wrong revision/);
  for (const bad of ['https://*.invalid', 'http://stage.invalid', origin + '/path', origin + '?q']) {
    assert.throws(() => checkSource(bad, revision), /exact HTTPS/);
  }
  assert.deepEqual(JSON.parse(read('_routes.json')), { version: 1, exclude: [],
    include: ['/api/auth', '/api/auth/*', '/leaderboard', '/leaderboard/*'] });
  const scripts = readdirSync(join(site, 'assets')).filter(name => name.endsWith('.js'))
    .map(name => read('assets/' + name));
  assert(scripts.some(js => js.includes(origin) && js.includes('/api/auth/get-session') &&
    js.includes('/api/auth/sign-in/magic-link') && js.includes('same-origin')));
  assert(!scripts.some(js => /VITE_LEADERBOARD_|sb_publishable_|BREVO_API_KEY|CF-Access-Client-Secret/i.test(js)));
});

const config = { APP_ORIGIN: origin, RELEASE_ENV: 'staging' };
test('wrong host, preview, missing, malformed or extra service stays closed', async () => {
  const env = { ...config, STAGING_API: { fetch: assert.fail }, ASSETS: { fetch: assert.fail } };
  for (const overrides of [{ STAGING_API: undefined }, { STAGING_API: {} }, { PRODUCTION_API: env.STAGING_API },
    { APP_ORIGIN: 'https://wrong.invalid' }, { RELEASE_ENV: 'production' }, { RELEASE_ENV: 'preview' }]) {
    const result = await worker.fetch(new Request(origin + '/leaderboard/healthz'), { ...env, ...overrides });
    assert.equal(result.status, 404);
  }
  const alias = 'https://preview.' + new URL(origin).host;
  const result = await worker.fetch(new Request(alias + '/api/auth/confirm'), { ...env, APP_ORIGIN: alias });
  assert.equal(result.status, 404);
});

test('ordinary routes use built assets, never the service', async () => {
  const env = { ...config, STAGING_API: { fetch: assert.fail }, ASSETS: { fetch: () => new Response(read('index.html')) } };
  for (const path of ['/', '/dungeon', '/api/authentication', '/leaderboards']) {
    assert.equal(await (await worker.fetch(new Request(origin + path), env)).text(), read('index.html'));
  }
});

test('confirmation, session and health preserve request and response boundaries', async () => {
  for (const [path, method] of [['/api/auth/confirm', 'GET'], ['/api/auth/confirm', 'POST'],
    ['/api/auth/get-session', 'GET'], ['/leaderboard/healthz', 'GET'], ['/leaderboard/account/session', 'POST']]) {
    const url = origin + path;
    const body = method === 'POST' ? 'code=fictional' : undefined;
    const headers = { Origin: origin, Cookie: 'proof=fictional', 'CF-Access-Client-Secret': 'fixture',
      'CF-Access-Client-Id': 'fixture', 'Content-Type': 'application/x-www-form-urlencoded' };
    const response = new Response(null, { status: body ? 303 : 200, headers: { Location: '/?account=verify' } });
    const cookies = ['session=fixture; Secure; HttpOnly', 'proof=; Max-Age=0; Secure'];
    for (const cookie of cookies) response.headers.append('Set-Cookie', cookie);
    const env = { ...config, ASSETS: { fetch: assert.fail }, STAGING_API: { async fetch(req) {
      assert.equal(req.url, url);
      assert.equal(req.method, method);
      assert.equal(req.redirect, 'manual');
      assert.equal(req.headers.get('Origin'), origin);
      assert.equal(req.headers.get('Cookie'), headers.Cookie);
      assert.equal(req.headers.get('Content-Type'), headers['Content-Type']);
      assert(![...req.headers.keys()].some(key => key.startsWith('cf-access-')));
      assert.equal(await req.text(), body ?? '');
      return response;
    } } };
    const result = await worker.fetch(new Request(url, { headers, method, body }), env);
    assert.equal(result, response);
    assert.deepEqual(result.headers.getSetCookie(), cookies);
  }
});
