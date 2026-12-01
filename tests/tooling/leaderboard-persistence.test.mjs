import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions.ts';
import { leaderboardMigrations } from '../../src/server/leaderboard/migrations.ts';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';

const command = promisify(execFile);
const entry = 'dist-leaderboard/leaderboard.mjs';

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'tactics-leaderboard-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('clean install pins identity, enforces owner and start key, rolls over, and preserves grace', async t => {
  const database = join(await temporary(t), 'clean.sqlite');
  const board = { ...rankedDungeonV1, opensAt: 100, closesAt: 200, finishBy: 250 };
  const initial = new LeaderboardStore(database);
  const ada = initial.ensurePlayer('https://issuer.invalid', 'ada');
  assert.equal(initial.ensurePlayer('https://issuer.invalid', 'ada'), ada);
  const bryn = initial.ensurePlayer('https://other-issuer.invalid', 'ada');
  assert.notEqual(ada, bryn);
  initial.publishRuleset(board);
  initial.publishRuleset(board);
  assert.throws(() => initial.publishRuleset({ ...board, rulesVersion: 7 }), /immutable/);
  assert.throws(() => initial.publishRuleset({ ...board, id: 'overlap', opensAt: 199 }), /overlap/);
  assert.equal(initial.startAttempt(ada, 'click', () => 99), undefined);
  const first = initial.startAttempt(ada, 'click', () => 100);
  assert.equal(first.playerId, ada);
  assert.deepEqual(first.ruleset, board);
  assert.ok(first.seed >= 0 && first.seed < 2 ** 32);
  assert.equal(initial.getAttempt(bryn, first.runId), undefined);
  assert.notEqual(initial.startAttempt(bryn, 'click', () => 199).runId, first.runId);
  assert.equal(initial.startAttempt(ada, 'new', () => 200), undefined);
  assert.equal(initial.canFinish(ada, first.runId, 99), false);
  assert.equal(initial.canFinish(ada, first.runId, 249), true);
  assert.equal(initial.canFinish(ada, first.runId, 250), false);
  assert.equal(initial.canFinish(bryn, first.runId, 200), false);
  const nextBoard = { ...board, id: 'synthetic-next', opensAt: 200, closesAt: 300, finishBy: 330 };
  initial.publishRuleset(nextBoard);
  assert.deepEqual(initial.startAttempt(ada, 'click', () => 200), first);
  assert.deepEqual(initial.startAttempt(ada, 'new', () => 200).ruleset, nextBoard);
  assert.equal(initial.canFinish(ada, first.runId, 249), true);
  initial.close();

  const restarted = new LeaderboardStore(database);
  assert.deepEqual(restarted.startAttempt(ada, 'click', () => 400), first);
  assert.deepEqual({ ...restarted.counts() }, { profiles: 2, rulesets: 2, attempts: 3 });
  restarted.close();

  const sql = new DatabaseSync(database);
  try {
    assert.equal(sql.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(sql.prepare('PRAGMA user_version').get().user_version, 5);
    const insert = sql.prepare("INSERT INTO ranked_attempts VALUES (?, ?, 'click', ?, 8, 'open', 200)");
    assert.throws(() => insert.run('duplicate', ada, board.id), /UNIQUE/);
    assert.throws(() => insert.run('unowned', 'missing', board.id), /FOREIGN KEY/);
    assert.throws(() => sql.exec('UPDATE ranked_attempts SET seed = 0'), /immutable/);
    assert.throws(() => sql.exec('UPDATE rulesets SET rng_version = 2'), /immutable/);
    sql.exec("UPDATE ranked_attempts SET status = 'abandoned'");
  } finally {
    sql.close();
  }

  const closedAttempts = new LeaderboardStore(database);
  assert.equal(closedAttempts.canFinish(ada, first.runId, 249), false);
  closedAttempts.close();
});

test('upgrades the exact preceding schema and rejects opening a future schema', async t => {
  const database = join(await temporary(t), 'upgrade.sqlite');
  const old = new DatabaseSync(database);
  for (const migration of leaderboardMigrations.slice(0, 4)) old.exec(migration);
  old.exec(`PRAGMA user_version = 4;
    INSERT INTO player_profiles VALUES ('prior-owner', 'issuer', 'subject', 'Test', 'test', 42);
    INSERT INTO revoked_provider_sessions VALUES ('issuer', 'revoked');
    INSERT INTO rulesets VALUES ('prior-board', 'policy', 1, 1, 1, 'content', 'score', 100, 200, 250);
    INSERT INTO ranked_attempts VALUES ('prior-run', 'prior-owner', 'prior-key', 'prior-board', 42, 'open', 100);`);
  old.close();

  const upgraded = new LeaderboardStore(database);
  assert.equal(upgraded.ensurePlayer('issuer', 'subject'), 'prior-owner');
  assert.equal(upgraded.getPlayer('issuer', 'subject').alias, 'Test');
  assert.equal(upgraded.getAttempt('prior-owner', 'prior-run').seed, 42);
  assert.equal(upgraded.isSessionRevoked({ issuer: 'issuer', sessionId: 'session' }), false);
  assert.equal(upgraded.isSessionRevoked({ issuer: 'issuer', sessionId: 'revoked' }), true);
  const attempt = upgraded.startAttempt('prior-owner', 'old-profile', () => 123);
  assert.equal(attempt.ruleset.id, 'prior-board');
  assert.deepEqual({ ...upgraded.counts() }, { profiles: 1, rulesets: 1, attempts: 2 });
  upgraded.close();

  const sql = new DatabaseSync(database);
  assert.equal(sql.prepare('SELECT alias FROM player_profiles WHERE id = ?').get('prior-owner').alias, 'Test');
  sql.exec('PRAGMA user_version = 999');
  sql.close();
  assert.throws(() => new LeaderboardStore(database), /schema is unsupported/);
});

async function startIdentityProvider(t, tls) {
  const key = randomBytes(32);
  const apikey = 'sb_publishable_local_fixture';
  const users = new Map();
  const issuer = () => `https://127.0.0.1:${server.address().port}/auth/v1`;
  const mac = data => createHmac('sha256', key).update(data).digest();
  let unavailable = false;
  const server = createHttpsServer(tls, (request, response) => {
    if (request.method !== 'GET' || request.url !== '/auth/v1/user' || request.headers.apikey !== apikey) {
      response.writeHead(404).end();
      return;
    }
    if (unavailable) {
      response.writeHead(503).end();
      return;
    }
    const [header, payload, signature] = (request.headers.authorization ?? '').replace(/^Bearer /, '').split('.');
    const received = Buffer.from(signature ?? '', 'base64url');
    const expected = mac(`${header}.${payload}`);
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      response.writeHead(401).end();
      return;
    }
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const user = users.get(claims.sub);
    if (!user || claims.iss !== issuer() || claims.exp <= Date.now() / 1000) {
      response.writeHead(401).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(user));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  return {
    issuer: issuer(),
    env: { LEADERBOARD_SUPABASE_URL: new URL(issuer()).origin, LEADERBOARD_SUPABASE_PUBLISHABLE_KEY: apikey },
    setUnavailable: value => { unavailable = value; },
    addUser(id, email, options = {}) {
      users.set(id, { id, email, email_confirmed_at: '2026-01-01T00:00:00Z', ...options });
    },
    token(sub, { session_id = randomUUID(), ...overrides } = {}) {
      const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
      const data = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
        iss: issuer(), aud: 'authenticated', role: 'authenticated', sub, session_id,
        exp: Math.floor(Date.now() / 1000) + 900, ...overrides,
      })}`;
      return `${data}.${mac(data).toString('base64url')}`;
    },
  };
}

async function startApi(environment) {
  const child = spawn(process.execPath, [entry, 'api'], { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const exited = once(child, 'exit');
  let stdout = '';
  const port = await Promise.race([
    new Promise(resolve => child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk;
      const match = /listening on port (\d+)/.exec(stdout);
      if (match) resolve(match[1]);
    })),
    exited.then(() => { throw new Error(`API exited during startup: ${stderr}`); }),
  ]);
  return {
    origin: `http://127.0.0.1:${port}`,
    fetch: (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init),
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const [code, signal] = await exited;
      assert.equal(code, 0, stderr || signal);
    },
  };
}

test('API stays online during backup and returns identical rows and identities after isolated restore and restart', { timeout: 30_000 }, async t => {
  const directory = await temporary(t);
  const source = join(directory, 'source.sqlite');
  const key = join(directory, 'staging.token');
  const snapshot = join(directory, 'snapshot.sqlite');
  const fresh = join(directory, 'fresh-staging.sqlite');
  const token = 'leaderboard-isolated-test-token-000';
  await writeFile(key, token, { mode: 0o600 });
  const allowed = 'https://staging.frontend.invalid';
  const env = { ...process.env, LEADERBOARD_MODE: 'staging', LEADERBOARD_DB_PATH: source,
    LEADERBOARD_STAGING_TOKEN_FILE: key, LEADERBOARD_ALLOWED_ORIGINS: allowed,
    LEADERBOARD_HOST: '127.0.0.1', LEADERBOARD_PORT: '0',
    LEADERBOARD_BOARD_OPENS_AT: '2000-01-01T00:00:00Z', LEADERBOARD_BOARD_CLOSES_AT: '2099-01-01T00:00:00Z',
    LEADERBOARD_BOARD_FINISH_BY: '2099-01-08T00:00:00Z' };
  const api = await startApi(env);
  t.after(api.stop);
  const health = '/leaderboard/healthz';
  const collector = '/internal/staging/counts';
  const fixtures = '/internal/staging/fixtures';
  const headers = { Authorization: 'Bearer ' + token };
  const request = (path, opts) => api.fetch(path, { ...opts, headers });
  const read = async (server, path) => {
    const response = await server.fetch(path, { headers });
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const sameOrigin = await api.fetch(health, { headers: { Origin: allowed } });
  assert.equal(sameOrigin.status, 200);
  assert.equal(sameOrigin.headers.get('access-control-allow-origin'), allowed);
  assert.equal(sameOrigin.headers.get('access-control-allow-credentials'), null);
  assert.match(sameOrigin.headers.get('vary'), /Origin/);
  assert.equal((await api.fetch(health, { headers: { Origin: 'https://prod.frontend.invalid' } })).status, 403);
  const preflight = { Origin: allowed, 'Access-Control-Request-Method': 'GET' };
  assert.equal((await api.fetch(health, { method: 'OPTIONS', headers: preflight })).status, 204);
  assert.equal((await api.fetch(health, { method: 'OPTIONS',
    headers: { ...preflight, 'Access-Control-Request-Headers': 'authorization' } })).status, 403);
  assert.equal((await api.fetch(collector)).status, 404);
  assert.equal((await api.fetch(collector, { headers: { Authorization: 'Bearer invalid' } })).status, 404);
  assert.deepEqual(await read(api, collector), { profiles: 0, rulesets: 1, attempts: 0 });

  const copies = await Promise.all(Array.from({ length: 8 }, () => request(fixtures, { method: 'POST' })));
  const receipts = await Promise.all(copies.map(response => {
    assert.equal(response.status, 200);
    return response.json();
  }));
  for (const receipt of receipts) assert.deepEqual(receipt, receipts[0]);
  const { attempts } = receipts[0];
  const counts = await read(api, collector);
  assert.deepEqual(counts, { profiles: 2, rulesets: 1, attempts: 3 });
  const attemptPath = (owner, id) => `/internal/staging/players/${owner}/attempts/${id}`;
  assert.equal((await request(attemptPath(attempts[2].playerId, attempts[0].runId))).status, 404);

  assert.ok((await stat(source + '-wal')).size > 0, 'source has committed pages in the WAL');
  await Promise.all([
    command(process.execPath, [entry, 'backup', snapshot], { env }),
    read(api, collector).then(rows => assert.deepEqual(rows, counts)),
  ]);
  assert.equal((await api.fetch(health)).status, 200);
  const snapshotBytes = await readFile(snapshot);
  await assert.rejects(command(process.execPath, [entry, 'backup', snapshot], { env }), /EEXIST/);
  assert.deepEqual(await readFile(snapshot), snapshotBytes);
  await copyFile(snapshot, fresh);

  const restoreEnv = { ...env, LEADERBOARD_DB_PATH: fresh };
  await command(process.execPath, [entry, 'migrate'], { env: restoreEnv });
  const restored = await startApi(restoreEnv);
  t.after(restored.stop);
  const checkRestore = async server => {
    assert.deepEqual(await read(server, collector), counts);
    for (const attempt of attempts) {
      assert.deepEqual(await read(server, attemptPath(attempt.playerId, attempt.runId)), attempt);
    }
  };
  await checkRestore(restored);
  await restored.stop();
  const restarted = await startApi({ ...env, LEADERBOARD_DB_PATH: fresh });
  t.after(restarted.stop);
  await checkRestore(restarted);

  const production = await startApi({ ...env, LEADERBOARD_DB_PATH: join(directory, 'empty-production.sqlite'),
    LEADERBOARD_MODE: 'production', LEADERBOARD_STAGING_TOKEN_FILE: '',
    LEADERBOARD_BOARD_OPENS_AT: '', LEADERBOARD_BOARD_CLOSES_AT: '', LEADERBOARD_BOARD_FINISH_BY: '' });
  t.after(production.stop);
  assert.equal((await production.fetch(health)).status, 200);
  assert.equal((await production.fetch(collector, { headers })).status, 404);
  assert.equal((await production.fetch('/leaderboard/account/session', { method: 'POST', headers })).status, 404);
});

test('account API verifies provider sessions, arbitrates aliases and scopes private attempts to the session', { timeout: 30_000 }, async t => {
  const directory = await temporary(t);
  const keyPath = join(directory, 'provider.key');
  const certPath = join(directory, 'provider.pem');
  await command('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyPath, '-out', certPath]);
  const tls = { key: await readFile(keyPath), cert: await readFile(certPath) };
  const provider = await startIdentityProvider(t, tls);
  const otherProvider = await startIdentityProvider(t, tls);
  const subject = randomUUID();
  const otherSubject = randomUUID();
  const sessionId = randomUUID();
  const unverified = randomUUID();
  provider.addUser(subject, 'first@example.invalid');
  provider.addUser(otherSubject, 'second@example.invalid');
  provider.addUser(unverified, 'unverified@example.invalid', { email_confirmed_at: null });
  otherProvider.addUser(subject, 'first@example.invalid');
  const first = provider.token(subject, { session_id: sessionId });
  const firstOtherBrowser = provider.token(subject);
  const second = provider.token(otherSubject);
  const otherIssuer = otherProvider.token(subject, { session_id: sessionId });
  const filename = join(directory, 'account.sqlite');
  const origin = 'https://accounts.frontend.invalid';
  const env = { LEADERBOARD_DB_PATH: filename, LEADERBOARD_HOST: '127.0.0.1', LEADERBOARD_PORT: '0',
    LEADERBOARD_ALLOWED_ORIGINS: origin, NODE_EXTRA_CA_CERTS: certPath };
  const launch = async identityProvider => {
    const api = await startApi({ ...env, ...identityProvider.env });
    t.after(api.stop);
    return api;
  };
  const firstApi = await launch(provider);
  const concurrentApi = await launch(provider);
  const otherIssuerApi = await launch(otherProvider);
  const session = '/leaderboard/account/session';
  const profile = '/leaderboard/account/profile';
  const privateAttempt = runId => `/leaderboard/account/attempts/${runId}`;
  const request = (api, path, token, method = 'GET', headers = {}, body) => api.fetch(path, {
    method, headers: { Origin: origin, ...(token && { Authorization: `Bearer ${token}` }), ...headers }, body,
  });
  const json = async (response, status = 200) => {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const signIn = (api, token) => request(api, session, token, 'POST').then(response => json(response));
  const claim = (api, token, alias) => request(api, profile, token, 'PATCH', { 'Content-Type': 'application/json' }, JSON.stringify({ alias }));

  const preflight = await request(firstApi, profile, undefined, 'OPTIONS', {
    'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'authorization, content-type',
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Authorization, Content-Type');
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
  assert.equal((await request(firstApi, profile, undefined, 'OPTIONS', {
    'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'authorization, x-player-id',
  })).status, 403);
  assert.equal((await request(firstApi, session, first, 'POST', { Origin: 'https://unlisted.invalid' })).status, 403);
  const [header, payload, signature] = first.split('.');
  const forged = { ...JSON.parse(Buffer.from(payload, 'base64url').toString()), sub: otherSubject };
  for (const invalid of [undefined, 'local-bypass', otherIssuer, provider.token(unverified),
    provider.token(subject, { exp: 1 }), provider.token(subject, { aud: 'other' }),
    `${header}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${signature}`]) {
    assert.deepEqual(await json(await request(firstApi, session, invalid, 'POST'), 401), { error: 'authenticationRequired' });
  }
  provider.setUnavailable(true);
  assert.deepEqual(await json(await request(firstApi, session, first, 'POST'), 503), { error: 'identityProviderUnavailable' });
  provider.setUnavailable(false);

  const signIns = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    signIn(index % 2 ? firstApi : concurrentApi, index % 2 ? first : firstOtherBrowser)));
  const firstProfile = signIns[0];
  assert.deepEqual(Object.keys(firstProfile).sort(), ['alias', 'id']);
  assert.equal(firstProfile.alias, null);
  assert.ok(signIns.every(row => row.id === firstProfile.id));
  const secondProfile = await signIn(firstApi, second);
  const otherIssuerProfile = await signIn(otherIssuerApi, otherIssuer);
  assert.equal(new Set([firstProfile.id, secondProfile.id, otherIssuerProfile.id]).size, 3);

  for (const [alias, error] of [['  Ｔactics-_Ｇuru  ', 'reservedAlias'], [' A D M I N ', 'reservedAlias'],
    ['ab', 'invalidAlias'], ['email@example.invalid', 'invalidAlias'], ['ab<script>', 'invalidAlias']]) {
    assert.deepEqual(await json(await claim(firstApi, first, alias), 400), { error });
  }
  assert.deepEqual(await json(await request(firstApi, profile, second, 'PATCH', { 'Content-Type': 'application/json' },
    JSON.stringify({ alias: 'Valid Alias', playerId: firstProfile.id })), 400), { error: 'invalidBody' });
  assert.deepEqual(await json(await claim(firstApi, first, 'A'.repeat(2048)), 413), { error: 'bodyTooLarge' });

  const racingClaims = await Promise.all([
    claim(firstApi, first, '  Ｄawn\tBlade  '),
    claim(concurrentApi, second, 'dAwN blade'),
  ]);
  assert.deepEqual(racingClaims.map(response => response.status).sort(), [200, 409]);
  const firstWon = racingClaims[0].status === 200;
  const winner = firstWon ? first : second;
  const savedAlias = firstWon ? 'Dawn Blade' : 'dAwN blade';
  assert.equal((await json(racingClaims[firstWon ? 0 : 1])).alias, savedAlias);
  assert.deepEqual(await json(racingClaims[firstWon ? 1 : 0], 409), { error: 'aliasTaken' });
  assert.equal((await json(await claim(concurrentApi, winner, savedAlias))).alias, savedAlias);

  const store = new LeaderboardStore(filename);
  assert.equal(store.counts().profiles, 3);
  store.publishRuleset({ ...rankedDungeonV1, id: 'expired-fixture', opensAt: 100, closesAt: 200, finishBy: 250 });
  const firstRun = store.startAttempt(firstProfile.id, 'same-device-key', () => 123);
  const secondRun = store.startAttempt(secondProfile.id, 'same-device-key', () => 123);
  store.close();
  const sql = new DatabaseSync(filename);
  try {
    assert.throws(() => sql.prepare('UPDATE player_profiles SET alias = ?, alias_key = ? WHERE id = ?')
      .run('DAWN BLADE', 'dawn blade', otherIssuerProfile.id), /UNIQUE/);
  } finally {
    sql.close();
  }
  assert.deepEqual(await json(await request(firstApi, privateAttempt(firstRun.runId), first)), firstRun);
  assert.deepEqual(await json(await request(firstApi, privateAttempt(firstRun.runId), firstOtherBrowser)), firstRun);
  assert.deepEqual(await json(await request(firstApi, privateAttempt(secondRun.runId), second)), secondRun);
  for (const [api, token] of [[firstApi, second], [otherIssuerApi, otherIssuer]]) {
    assert.deepEqual(await json(await request(api, privateAttempt(firstRun.runId), token, 'GET',
      { 'x-player-id': firstProfile.id }), 404), { error: 'notFound' });
  }

  assert.equal((await request(firstApi, session, first, 'DELETE')).status, 204);
  assert.equal((await request(concurrentApi, session, first, 'DELETE')).status, 204);
  assert.equal((await request(concurrentApi, session, first, 'POST')).status, 401);
  assert.equal((await request(firstApi, privateAttempt(firstRun.runId), undefined)).status, 401);
  const refreshedOldSession = provider.token(subject, { session_id: sessionId, exp: Math.floor(Date.now() / 1000) + 1800 });
  assert.equal((await request(firstApi, privateAttempt(firstRun.runId), refreshedOldSession)).status, 401);
  assert.equal((await request(otherIssuerApi, profile, otherIssuer)).status, 200);
  assert.equal((await request(concurrentApi, privateAttempt(firstRun.runId), firstOtherBrowser)).status, 200);

  await firstApi.stop();
  const restarted = await launch(provider);
  assert.equal((await request(restarted, profile, first)).status, 401);
  assert.equal((await signIn(restarted, provider.token(subject))).id, firstProfile.id);
  const returningWinner = firstWon ? firstOtherBrowser : second;
  const returningLoser = firstWon ? second : firstOtherBrowser;
  assert.equal((await json(await request(restarted, profile, returningWinner))).alias, savedAlias);
  assert.equal((await json(await claim(restarted, returningWinner, 'Another Name'))).alias, 'Another Name');
  assert.equal((await json(await claim(restarted, returningLoser, 'Dawn Blade'))).alias, 'Dawn Blade');

  const collection = '/leaderboard/account/attempts';
  const jsonHeaders = { 'Content-Type': 'application/json' };
  const start = (api, token, startKey) => request(api, collection, token, 'POST', jsonHeaders, JSON.stringify({ startKey }));
  assert.deepEqual(await json(await start(restarted, firstOtherBrowser, 'ranked-start'), 409), { error: 'noOpenRuleset' });
  const currentBoard = { ...rankedDungeonV1, opensAt: Date.now() - 1000, closesAt: Date.now() + 60_000, finishBy: Date.now() + 120_000 };
  const publisher = new LeaderboardStore(filename);
  publisher.publishRuleset(currentBoard);
  publisher.close();
  assert.deepEqual(await json(await start(restarted, firstOtherBrowser, 'same-device-key'), 409), { error: 'attemptExpired' });
  assert.deepEqual(await json(await request(restarted, privateAttempt(firstRun.runId), firstOtherBrowser)), firstRun);
  assert.deepEqual(await json(await start(restarted, undefined, 'ranked-start'), 401), { error: 'authenticationRequired' });
  assert.deepEqual(await json(await start(restarted, otherIssuer, 'ranked-start'), 401), { error: 'authenticationRequired' });
  assert.deepEqual(await json(await start(otherIssuerApi, otherIssuer, 'ranked-start'), 409), { error: 'aliasRequired' });
  assert.deepEqual(await json(await request(restarted, collection, firstOtherBrowser, 'POST', jsonHeaders,
    JSON.stringify({ startKey: 'ranked-start', playerId: secondProfile.id })), 400), { error: 'invalidBody' });
  assert.deepEqual(await json(await start(restarted, firstOtherBrowser, 'invalid key'), 400), { error: 'invalidStartKey' });
  const retries = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    start(i % 2 ? restarted : concurrentApi, firstOtherBrowser, 'ranked-start').then(response => json(response))));
  const ranked = retries[0];
  assert.ok(retries.every(receipt => JSON.stringify(receipt) === JSON.stringify(ranked)));
  assert.deepEqual(ranked.ruleset, currentBoard);
  assert.equal(ranked.playerId, firstProfile.id);
  assert.notEqual((await json(await start(concurrentApi, second, 'ranked-start'))).runId, ranked.runId);
  await restarted.stop();
  const afterRestart = await launch(provider);
  assert.deepEqual(await json(await start(afterRestart, firstOtherBrowser, 'ranked-start')), ranked);
  const retire = (token, status) => request(afterRestart, privateAttempt(ranked.runId), token,
    'PATCH', jsonHeaders, JSON.stringify({ status }));
  assert.deepEqual(await json(await retire(second, 'abandoned'), 404), { error: 'notFound' });
  assert.deepEqual(await json(await retire(firstOtherBrowser, 'finished'), 400), { error: 'invalidStatus' });
  assert.deepEqual(await json(await retire(firstOtherBrowser, 'abandoned')), { ...ranked, status: 'abandoned' });
  assert.deepEqual(await json(await retire(firstOtherBrowser, 'abandoned')), { ...ranked, status: 'abandoned' });
  assert.deepEqual(await json(await retire(firstOtherBrowser, 'replaced'), 409), { error: 'attemptClosed' });
  assert.deepEqual(await json(await start(afterRestart, firstOtherBrowser, 'ranked-start')), { ...ranked, status: 'abandoned' });
});

test('bundled replay-worker command handles one bounded job without a database', { timeout: 20_000 }, async t => {
  const directory = await temporary(t);
  const key = join(directory, 'checkpoint.key');
  await writeFile(key, Buffer.alloc(32, 8), { mode: 0o600 });
  const fixture = await readFile(new URL('../fixtures/replays/ranked-dungeon-v1.json', import.meta.url), 'utf8');
  const { expected, ...replay } = JSON.parse(fixture);
  const { runId, seed, rulesetId } = replay;
  const playerId = 'test-owner';
  const env = { LEADERBOARD_CHECKPOINT_KEY_FILE: key };
  const child = spawn(process.execPath, [entry, 'replay-worker'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const closed = once(child, 'close');
  child.stdin.end(JSON.stringify({ replay: JSON.stringify(replay), playerId, attempt: { playerId, runId, seed, rulesetId, status: 'open' } }));
  const [exit] = await closed;
  assert.equal(exit, 0);
  const result = JSON.parse(output);
  assert.equal(result.status, 'pending', JSON.stringify(result));
  assert.equal(result.work, 24);
  assert.ok(result.checkpoint);
});

test('durable finish queue survives lost acknowledgements and worker claims and commits one verified result', { timeout: 45_000 }, async t => {
  const directory = await temporary(t);
  const filename = join(directory, 'finishes.sqlite');
  const keyPath = join(directory, 'provider.key');
  const certPath = join(directory, 'provider.pem');
  await command('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyPath, '-out', certPath]);
  const provider = await startIdentityProvider(t, { key: await readFile(keyPath), cert: await readFile(certPath) });
  const subject = randomUUID();
  const other = randomUUID();
  provider.addUser(subject, 'first@example.invalid');
  provider.addUser(other, 'second@example.invalid');
  const ownerToken = provider.token(subject);
  const workerSecret = randomBytes(32).toString('base64url');
  const tokenFile = join(directory, 'worker.token');
  const checkpointKey = join(directory, 'checkpoint.key');
  await writeFile(tokenFile, workerSecret, { mode: 0o600 });
  await writeFile(checkpointKey, randomBytes(32), { mode: 0o600 });
  const env = { ...provider.env, LEADERBOARD_DB_PATH: filename, LEADERBOARD_HOST: '127.0.0.1', LEADERBOARD_PORT: '0',
    NODE_EXTRA_CA_CERTS: certPath, LEADERBOARD_WORKER_TOKEN_FILE: tokenFile };
  const launch = async () => { const current = await startApi(env); t.after(current.stop); return current; };
  let api = await launch();
  const fixture = JSON.parse(await readFile(new URL('../fixtures/replays/ranked-dungeon-v1.json', import.meta.url), 'utf8'));
  const { expected, ...input } = fixture;
  const runId = randomUUID(), abandoned = randomUUID(), replaced = randomUUID(), invalid = randomUUID();
  const now = Date.now();
  const store = new LeaderboardStore(filename);
  const player = store.ensurePlayer(provider.issuer, subject);
  store.ensurePlayer(provider.issuer, other);
  store.publishRuleset({ ...rankedDungeonV1, opensAt: now - 1000, closesAt: now + 120_000, finishBy: now + 180_000 });
  store.close();
  const sql = new DatabaseSync(filename);
  t.after(() => sql.close());
  for (const id of [runId, abandoned, replaced, invalid]) {
    sql.prepare(`INSERT INTO ranked_attempts VALUES (?, ?, ?, ?, ?, 'open', ?)`).run(id, player, id, input.rulesetId, input.seed, now);
  }
  const body = JSON.stringify(input).replaceAll(input.runId, runId);
  const finishPath = id => `/leaderboard/account/attempts/${id}/finish`;
  const request = (path, method, token = ownerToken, body) => api.fetch(path, {
    method, headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) }, body,
  });
  const submit = (id, body, token) => request(finishPath(id), 'POST', token, body);
  const status = (id, token) => request(finishPath(id), 'GET', token);
  const claim = () => request('/internal/replay/claim', 'POST', workerSecret);
  const complete = ({ leaseId, revision }, output) => request('/internal/replay/complete', 'POST', workerSecret,
    JSON.stringify({ lease: { runId, leaseId, revision }, output }));
  const read = async (response, code) => { assert.equal(response.status, code); return response.json(); };

  assert.equal((await request('/internal/replay/claim', 'POST')).status, 404);
  assert.equal((await status(runId, provider.token(other))).status, 404);
  assert.equal((await submit(runId, body, provider.token(subject, { exp: 1 }))).status, 401);
  assert.equal((await submit(runId, body, provider.token(other))).status, 404);
  assert.equal((await submit(runId, ' '.repeat(256 * 1024 + 1))).status, 413);
  const lost = await submit(runId, body);
  assert.equal(lost.status, 202);
  assert.equal(lost.headers.get('location'), finishPath(runId));
  await lost.body.cancel();
  await api.stop();
  api = await launch();
  const retries = await Promise.all(Array.from({ length: 6 }, () => submit(runId, body, provider.token(subject))));
  for (const response of retries) assert.deepEqual(await read(response, 202), { runId, status: 'pending' });
  assert.deepEqual(await read(await status(runId), 200), { runId, status: 'pending' });
  assert.deepEqual(await read(await submit(runId, body + ' '), 409), { error: 'submissionConflict' });

  const expired = await read(await claim(), 200);
  assert.equal(expired.revision, 0);
  assert.equal((await claim()).status, 204);
  // Model a worker exit before returning the claim by advancing only the lease expiry.
  sql.prepare('UPDATE ranked_finish_jobs SET lease_until = 1 WHERE run_id = ?').run(runId);
  const current = await read(await claim(), 200);
  assert.equal(current.revision, 0);
  assert.notEqual(current.leaseId, expired.leaseId);
  const output = await new Promise((resolve, reject) => {
    const worker = spawn(process.execPath, [entry, 'replay-worker'], {
      env: { LEADERBOARD_CHECKPOINT_KEY_FILE: checkpointKey }, stdio: ['pipe', 'pipe', 'inherit'],
    });
    worker.on('error', reject);
    worker.stdin.end(JSON.stringify({ ...current, playerId: player }));
    let raw = '';
    worker.stdout.on('data', chunk => { raw += chunk; });
    worker.on('close', code => code === 0 ? resolve(JSON.parse(raw)) : reject(new Error(`Worker exit ${code}`)));
  });
  const checkpoint = { status: output.status, checkpoint: output.checkpoint };
  assert.equal(checkpoint.status, 'pending');
  assert.equal((await complete(expired, checkpoint)).status, 409);
  assert.equal((await complete(current, checkpoint)).status, 200);
  assert.equal((await complete(current, checkpoint)).status, 409);
  const later = await read(await claim(), 200);
  assert.equal(later.revision, 1);
  assert.equal(later.checkpoint, checkpoint.checkpoint);
  assert.equal((await complete({ ...later, revision: 0 }, checkpoint)).status, 409);
  sql.prepare('UPDATE ranked_finish_jobs SET lease_until = 1 WHERE run_id = ?').run(runId);

  // Submitted but retired runs cannot score, including work already assigned to a worker.
  for (const [id, retirement] of [[abandoned, 'abandoned'], [replaced, 'replaced']]) {
    const retired = await request(`/leaderboard/account/attempts/${id}`, 'PATCH', ownerToken, JSON.stringify({ status: retirement }));
    assert.equal((await read(retired, 200)).status, retirement);
    assert.deepEqual(await read(await submit(id, JSON.stringify({ ...input, runId: id })), 409), { error: 'attemptClosed' });
  }
  const illegal = JSON.stringify({ ...input, runId: invalid, inputs: [] });
  assert.equal((await submit(invalid, illegal)).status, 202);
  const worker = spawn(process.execPath, [entry, 'replay-queue-worker'], {
    env: { LEADERBOARD_WORKER_API_URL: api.origin, LEADERBOARD_WORKER_TOKEN_FILE: tokenFile,
      LEADERBOARD_CHECKPOINT_KEY_FILE: checkpointKey }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  const done = once(worker, 'exit');
  t.after(async () => { worker.kill('SIGTERM'); assert.equal((await done)[0], 0); });
  const waitForReceipt = async (id, expectedStatus) => {
    for (let poll = 0; poll < 200; poll++) {
      const receipt = await read(await status(id), 200);
      if (receipt.status !== 'pending') {
        assert.equal(receipt.status, expectedStatus, JSON.stringify(receipt));
        return receipt;
      }
      await delay(100);
    }
    assert.fail(`Timed out waiting for ${expectedStatus}`);
  };
  const verified = await waitForReceipt(runId, 'verified');
  const rejected = await waitForReceipt(invalid, 'rejected');
  assert.equal(rejected.reason, 'missingInput');
  assert.deepEqual(await read(await submit(invalid, illegal), 200), rejected);
  assert.deepEqual(await read(await submit(runId, body), 200), verified);
  assert.deepEqual(await read(await submit(runId, body + ' '), 409), { error: 'submissionConflict' });
  assert.equal((await status(runId, provider.token(other))).status, 404);
  const scores = sql.prepare(`SELECT run_id, player_id, ruleset_id, floors_cleared AS floorsCleared,
    battles_won AS battlesWon FROM ranked_results`).all().map(row => ({ ...row }));
  assert.deepEqual(scores, [{ run_id: runId, player_id: player, ruleset_id: input.rulesetId, ...expected.score }]);
  assert.throws(() => sql.exec('DELETE FROM ranked_results'), /immutable/);
  assert.deepEqual({ ...sql.prepare(`SELECT a.status AS attempt, j.replay, j.checkpoint FROM ranked_attempts a
    JOIN ranked_finish_jobs j USING(run_id) WHERE a.run_id = ?`).get(runId) }, { attempt: 'finished', replay: null, checkpoint: null });
});

test('retirement and evidence expiry discard pending work, including claimed revisions', async t => {
  const filename = join(await temporary(t), 'retirement.sqlite');
  const store = new LeaderboardStore(filename);
  t.after(() => store.close());
  const player = store.ensurePlayer('issuer', 'owner');
  store.publishRuleset({ ...rankedDungeonV1, opensAt: 0, closesAt: 6000, finishBy: 6500 });
  for (const retirement of ['abandoned', 'replaced']) {
    const attempt = store.startAttempt(player, retirement, () => 1000);
    store.finishes.enqueue(player, attempt.runId, '{}', undefined, 2000);
    const lease = store.finishes.claim(2000);
    store.retireAttempt(player, attempt.runId, retirement);
    assert.equal(store.finishes.complete(lease, { status: 'verified', score: { floorsCleared: 0, battlesWon: 0 }, stateHash: 'unused' }, 2000), false);
    assert.deepEqual(store.finishes.receipt(player, attempt.runId), { runId: attempt.runId, status: 'rejected', reason: 'attemptClosed' });
  }
  const expiring = store.startAttempt(player, 'expire', () => 1000);
  assert.deepEqual(store.finishes.enqueue(player, expiring.runId, '{}', undefined, 6500), { error: 'finishWindowClosed' });
  store.finishes.enqueue(player, expiring.runId, '{}', undefined, 6499);
  assert.ok(store.finishes.claim(6500), 'admitted evidence can still verify after the finish deadline');
  store.finishes.expire(6500 + 7 * 24 * 60 * 60_000);
  assert.deepEqual(store.finishes.receipt(player, expiring.runId), { runId: expiring.runId, status: 'rejected', reason: 'evidenceExpired' });
  const sql = new DatabaseSync(filename);
  try {
    assert.equal(sql.prepare('SELECT count(*) AS count FROM ranked_results').get().count, 0);
    assert.equal(sql.prepare('SELECT count(*) AS count FROM ranked_finish_jobs WHERE replay IS NOT NULL OR checkpoint IS NOT NULL').get().count, 0);
  } finally { sql.close(); }
});
