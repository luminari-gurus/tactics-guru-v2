import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { accountFixture } from './accountFixture.mjs';
import { providerWorker } from './providerWorker.mjs';
import publicWorker from './worker.mjs';

const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');
const projectUrl = 'https://auth.invalid';
const publishableKey = 'sb_publishable_fictional';
const now = Math.floor(Date.now() / 1000);
const config = { projectUrl, publishableKey, issuedAfter: new Date((now - 60) * 1000).toISOString().replace('.000Z', 'Z') };

test('absent provider disables private routes and invalid configuration fails construction', () => {
  assert.equal(providerWorker(), publicWorker);
  for (const invalid of [{ projectUrl }, { publishableKey }, { ...config, publishableKey: 'invalid' },
    { ...config, projectUrl: 'http://auth.invalid' }, { ...config, projectUrl: projectUrl + '/other' },
    { ...config, issuedAfter: '2026-02-30T00:00:00Z' }, { ...config, issuedAfter: 'invalid' }]) {
    assert.throws(() => providerWorker(invalid));
  }
});

test('workerd uses the Node verifier and retained D1 identity across refresh, revocation and deletion', async t => {
  const issuer = projectUrl + '/auth/v1';
  const subject = randomUUID(), owner = randomUUID();
  const claims = { iss: issuer, sub: subject, aud: 'authenticated', role: 'authenticated',
    session_id: randomUUID(), exp: now + 600, iat: now - 59 };
  const token = changes => 'fixture.' + Buffer.from(JSON.stringify({ ...claims, ...changes })).toString('base64url') + '.fictional';
  const first = token({}), refreshed = token({ iat: now }), next = token({ session_id: randomUUID() });
  const user = { id: subject, email: 'finch@example.invalid', email_confirmed_at: '2026-01-01T00:00:00Z' };
  const calls = [];
  let reply = () => Response.json(user);
  const bundle = settings => buildSync({ stdin: { resolveDir: import.meta.dirname, contents: `
    import { providerWorker } from './providerWorker.mjs';
    export default providerWorker(${JSON.stringify(settings)});
  ` }, bundle: true, write: false, format: 'esm',
    inject: [join(import.meta.dirname, 'providerFetch.mjs')] }).outputFiles[0].text;
  const other = 'https://other.invalid';
  const alternate = token({ iss: other + '/auth/v1' });
  const runtime = { script: bundle(config), compatibilityFlags: ['nodejs_compat'],
    // Intercept all outbound fetches in memory. Never forward to a network.
    outboundService(request) {
      const authorization = request.headers.get('Authorization');
      calls.push([request.method, request.url, request.headers.get('apikey'), authorization]);
      const accepted = request.url === issuer + '/user' ? [first, refreshed, next] : [alternate];
      if (!accepted.some(value => authorization === 'Bearer ' + value)) return new Response(null, { status: 401 });
      return reply();
    },
  };
  const f = await accountFixture(t, runtime);
  const digest = createHash('sha256').update(JSON.stringify([issuer, subject])).digest('hex');
  await f.db.prepare('INSERT INTO player_profiles (id, identity_digest, alias) VALUES (?, ?, ?)')
    .bind(owner, digest, 'Finch').run();
  async function request(bearer, status, method = 'POST', route = 'session', lookup = true) {
    const before = calls.length;
    const response = await f.fetch('https://api.invalid/leaderboard/account/' + route,
      { method, headers: { Authorization: 'Bearer ' + bearer } });
    const body = status === 204 ? undefined : await response.json();
    assert.equal(response.status, status, JSON.stringify([body, calls.length]));
    assert.deepEqual(calls.slice(before), lookup ? [['GET', issuer + '/user', publishableKey, 'Bearer ' + bearer]] : []);
    if (status === 200) assert.deepEqual(body, { id: owner, alias: 'Finch' });
    if (status === 401) assert.deepEqual(body, { error: 'authenticationRequired' });
    if (status === 503) assert.deepEqual(body, { error: 'identityProviderUnavailable' });
  }
  await request(first, 200);
  for (const changes of [{ iss: 'https://other.invalid/auth/v1' }, { aud: 'other' }, { role: 'anon' },
    { session_id: null }, { sub: 'invalid' }, { exp: now }, { iat: now - 60 }, { iat: undefined }]) {
    await request(token(changes), 401, 'POST', 'session', false);
  }
  await request(token({ session_id: randomUUID() }), 401);
  for (const change of [{ id: randomUUID() }, { is_anonymous: true }, { email: '' },
    { email_confirmed_at: null }, { email_confirmed_at: 'invalid' }]) {
    reply = () => Response.json({ ...user, ...change });
    await request(first, 401);
  }
  for (const status of [400, 401, 403, 404, 429, 500]) {
    reply = () => new Response(null, { status });
    await request(first, status < 429 ? 401 : 503);
  }
  reply = () => Response.redirect('https://other.invalid/auth/v1/user', 307);
  await request(first, 503);
  reply = () => new Response('malformed');
  await request(first, 503);
  reply = () => Response.json({ ...user, email: 'changed@example.invalid' });
  await request(refreshed, 200);
  // An independently confirmed subject at a different issuer cannot read this profile.
  runtime.script = bundle({ ...config, projectUrl: other });
  await f.restart();
  const separate = await f.fetch('https://api.invalid/leaderboard/account/profile',
    { headers: { Authorization: 'Bearer ' + alternate } });
  assert.equal(separate.status, 404);
  assert.deepEqual(calls.at(-1), ['GET', other + '/auth/v1/user', publishableKey, 'Bearer ' + alternate]);
  runtime.script = bundle(config);
  await f.restart();
  await request(first, 204, 'DELETE');
  await f.restart();
  await request(refreshed, 401);
  await request(next, 200, 'GET', 'profile');
  await request(next, 204, 'DELETE', 'profile');
  await request(next, 410);
  assert.deepEqual(await f.db.prepare('SELECT digest FROM deleted_player_identities').first(), { digest });
  assert.deepEqual((await f.db.prepare('SELECT id, alias FROM player_profiles').all()).results, [{ id: owner, alias: null }]);
});
