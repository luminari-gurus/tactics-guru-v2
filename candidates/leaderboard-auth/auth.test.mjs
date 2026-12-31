import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { getMigrations } from 'better-auth/db/migration';

const tooling = createRequire(join(process.env.MF_ROOT, 'package.json'));
const { Miniflare } = tooling('miniflare');
const { buildSync } = tooling('esbuild');
const script = buildSync({ entryPoints: ['worker.mjs'], format: 'esm', bundle: true, write: false,
  platform: 'node', external: ['node:*'], conditions: ['workerd'] }).outputFiles[0].text;
const origin = 'https://game.invalid';
const callbackURL = origin + '/?account=verify';
const base = origin + '/api/auth/';

test('native D1 magic links and revocable same-origin sessions', async t => {
  const mailbox = [], outbound = [];
  const options = {
    modules: [{ type: 'ESModule', path: 'local.mjs', contents: script }], cf: false, compatibilityDate: '2026-07-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: { AUTH_DB: 'auth', DB: 'game' },
    bindings: { FIXTURE_SECRET: randomBytes(48).toString('base64url') },
    serviceBindings: { MAIL_SINK: async request => {
      mailbox.push(await request.json());
      return new Response(null, { status: 204 });
    } },
    outboundService: () => { outbound.push(true); return new Response(null, { status: 403 }); },
  };
  const mf = new Miniflare(options);
  t.after(() => mf.dispose());
  assert.equal((await mf.dispatchFetch(base + 'get-session')).status, 404);
  assert.equal((await mf.dispatchFetch(origin + '/leaderboard/account/session')).status, 404);
  options.bindings.LOCAL_ACCOUNTS = true;
  await mf.setOptions(options);
  const game = await mf.getD1Database('DB');
  for (const migration of ['0001-standings', '0002-personal', '0003-alias', '0004-attempts',
    '0005-issuance', '0006-finish', '0007-processing', '0008-sweep', '0009-accounts']) {
    const sql = await readFile(new URL('../leaderboard-d1/' + migration + '.sql', import.meta.url), 'utf8');
    await game.batch(sql.split(/;(?=\s*$)/m).filter(s => s.trim()).map(s => game.prepare(s)));
  }
  assert.equal((await mf.dispatchFetch(origin + '/leaderboard/standings')).status, 503);
  const database = await mf.getD1Database('AUTH_DB');
  const { runMigrations } = await getMigrations({ database, advanced: { database: { generateId: 'uuid' } } });
  await runMigrations();
  async function account(cookie, path, method, expected, body, headers = {}) {
    const response = await mf.dispatchFetch(origin + '/leaderboard/account/' + path, {
      method, headers: { Origin: origin, 'Content-Type': 'application/json', ...cookie && { cookie }, ...headers },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, expected, method + ' ' + path);
    if (expected === 401) assert.equal(response.headers.get('WWW-Authenticate'), 'Cookie');
    if (method === 'OPTIONS') return response.headers.get('Access-Control-Allow-Headers');
    if (expected === 204) {
      assert.match(response.headers.get('Set-Cookie'), /Max-Age=0/);
      return;
    }
    if (![403, 404].includes(expected)) return response.json();
  }
  const alice = 'alice@example.invalid', bob = 'bob@example.invalid';
  const post = (path, data, cookie, from = origin) => mf.dispatchFetch(base + path, {
    method: 'POST', headers: { Origin: from, 'Content-Type': 'application/json', ...(cookie && { cookie }) },
    body: JSON.stringify(data),
  });
  const send = (email, callback = callbackURL, from) => post('sign-in/magic-link', { email, callbackURL: callback }, null, from);
  async function issue(email) {
    const response = await send(email);
    assert.equal(response.status, 200);
    assert.equal(mailbox.length, 1);
    const message = mailbox.shift();
    assert.equal(message.email, email);
    assert.equal(new URL(message.url).origin, origin);
    return message.url;
  }
  const verify = url => mf.dispatchFetch(url, { redirect: 'manual' });
  const session = async cookie => (await mf.dispatchFetch(base + 'get-session', { headers: { cookie } })).json();
  async function login(link) {
    const response = await verify(link);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('Location'), callbackURL);
    const header = response.headers.get('set-cookie');
    assert.match(header, /HttpOnly/i);
    assert.match(header, /; Secure/i);
    assert.doesNotMatch(header, /; Domain=/i);
    assert.match(header, /SameSite=Lax/i);
    return header.split(';')[0];
  }
  assert.equal((await send(alice, callbackURL, 'https://other.invalid')).status, 403);
  assert.equal((await send(alice, origin + '/other')).status, 400);
  const link = await issue(alice);
  assert.equal((await verify(link + '&errorCallbackURL=/other')).status, 400);
  const cookie = await login(link);
  const current = await session(cookie);
  assert.equal(current.user.emailVerified, true);
  assert.ok(current.user.id && Date.parse(current.expiresAt) > Date.now());
  assert.equal((await mf.dispatchFetch(base + 'get-session', {
    headers: { cookie, Origin: 'https://other.invalid' },
  })).status, 403);
  await account(null, 'session', 'POST', 401, undefined, { Authorization: 'Bearer fictional' });
  await account(null, 'session', 'OPTIONS', 403, undefined, {
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Authorization',
  });
  assert.equal(await account(null, 'profile', 'OPTIONS', 204, undefined, {
    'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'content-type',
  }), 'Content-Type');
  await account(cookie, 'profile', 'GET', 404);
  const player = await account(cookie, 'session', 'POST', 200);
  assert.equal(player.alias, null);
  assert.notEqual(player.id, current.user.id);
  const finch = { id: player.id, alias: 'Finch' };
  await account(cookie, 'profile', 'PATCH', 403, { alias: 'Denied' }, { Origin: 'https://other.invalid' });
  assert.equal((await mf.dispatchFetch(origin + '/leaderboard/account/profile', {
    method: 'DELETE', headers: { cookie },
  })).status, 403);
  assert.deepEqual(await account(cookie, 'profile', 'PATCH', 200, { alias: 'Finch' }), finch);
  assert.deepEqual(await account(cookie, 'records', 'GET', 200), { ruleset: null, best: null, recent: [] });
  assert.deepEqual(await account(cookie, 'attempts', 'POST', 409, { startKey: 'first' }), { error: 'admissionsClosed' });
  const retry = await verify(link);
  assert.equal(retry.headers.has('set-cookie'), false);
  assert.equal(new URL(retry.headers.get('Location')).searchParams.get('error'), 'INVALID_TOKEN');
  const race = await issue(alice);
  const attempts = await Promise.all([verify(race), verify(race)]);
  assert.equal(attempts.filter(r => r.headers.has('set-cookie')).length, 1);
  const second = attempts.find(r => r.headers.has('set-cookie')).headers.get('set-cookie').split(';')[0];
  assert.equal((await session(second)).user.id, current.user.id);
  const other = await login(await issue(bob));
  assert.notEqual((await session(other)).user.id, current.user.id);
  const bobPlayer = await account(other, 'session', 'POST', 200, undefined, { 'X-Player-Id': player.id });
  assert.notEqual(bobPlayer.id, player.id);
  assert.equal(bobPlayer.alias, null);
  await account(other, 'profile', 'PATCH', 409, { alias: 'finch' });
  assert.equal((await post('sign-out', {}, cookie)).status, 200);
  assert.equal(await session(cookie), null);
  await account(cookie, 'profile', 'GET', 401);
  assert.deepEqual(await account(second, 'session', 'POST', 200), finch);
  assert.equal((await session(second)).user.id, current.user.id);
  const again = await login(await issue(alice));
  assert.equal((await session(again)).user.id, current.user.id);
  await account(second, 'session', 'DELETE', 204);
  await account(second, 'profile', 'GET', 401);
  assert.equal(await session(second), null);
  assert.equal(await game.prepare('SELECT count(*) AS n FROM revoked_provider_sessions').first('n'), 2);
  assert.deepEqual(await account(again, 'profile', 'GET', 200), finch);
  await account(again, 'profile', 'DELETE', 204);
  await account(again, 'profile', 'GET', 401);
  const returning = await login(await issue(alice));
  await account(returning, 'session', 'POST', 410);
  assert.equal(await game.prepare('SELECT count(*) AS n FROM player_profiles').first('n'), 2);
  assert.deepEqual(await account(other, 'profile', 'GET', 200), bobPlayer);
  assert.equal(await database.prepare('SELECT count(*) AS n FROM user').first('n'), 2);
  assert.equal(await game.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('user','session','verification','account')").first('n'), 0);
  await mf.setOptions({ ...options, bindings: { ...options.bindings, FIXTURE_TTL: 1, FIXTURE_LINK_TTL: 1 } });
  const unused = await issue(alice);
  const short = await login(await issue(bob));
  assert.ok(await session(short));
  assert.deepEqual(await account(short, 'session', 'POST', 200), bobPlayer);
  await wait(1200);
  await account(short, 'profile', 'GET', 401);
  assert.equal(await session(short), null);
  const expired = await verify(unused);
  assert.equal(expired.headers.has('set-cookie'), false);
  assert.equal(new URL(expired.headers.get('Location')).searchParams.get('error'), 'INVALID_TOKEN');
  await mf.setOptions({ ...options, serviceBindings: {} });
  await account(other, 'profile', 'GET', 404);
  assert.equal((await send(alice)).status, 404);
  assert.equal((await mf.dispatchFetch(base + 'get-session', { headers: { cookie: again } })).status, 404);
  assert.equal(mailbox.length, 0);
  assert.deepEqual(outbound, []);
});
