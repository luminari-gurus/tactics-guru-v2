import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { rankedIdPattern } from '../../src/domain/rankedDungeonAdmission.ts';
import { isPersonalDungeonRecords } from '../../src/domain/rankedDungeonStandings.ts';
import { productionFeatBoard, rankedDungeonV1, rankedDungeonV2 } from '../../src/domain/rankedDungeonVersions.ts';
import { createLeaderboardApi } from '../../src/server/leaderboard/api.ts';
import { IdentityProviderUnavailable } from '../../src/server/leaderboard/session.ts';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';
import { deleteProfile, retireAttempt, setAlias } from './lifecycle.mjs';
import { enqueue } from './finish.mjs';
import { accountFixture, publish } from './accountFixture.mjs';
import { getAttempt, receipt, startAttempt } from './issuance.mjs';

const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');
const origin = 'https://game.invalid';
const path = '/leaderboard/account/';

test('fictional verified account HTTP matches Node across sign-out and deletion', async t => {
  const alice = { issuer: 'https://auth.invalid/auth/v1', subject: randomUUID(),
    sessionId: randomUUID(), expiresAt: Date.now() + 300000 };
  const sessions = { alice, refreshed: alice, next: { ...alice, sessionId: randomUUID() },
    unused: { ...alice, subject: randomUUID(), sessionId: randomUUID() },
    gone: { ...alice, subject: randomUUID(), sessionId: randomUUID() },
    retained: { ...alice, subject: randomUUID(), sessionId: randomUUID() },
    bob: { ...alice, subject: randomUUID(), sessionId: randomUUID() },
    other: { ...alice, issuer: 'https://other.invalid/auth/v1' } };
  sessions.returned = { ...sessions.retained, sessionId: randomUUID() };
  const verifySession = async token => {
    if (token === 'offline') throw new IdentityProviderUnavailable();
    return Object.hasOwn(sessions, token) ? sessions[token] : undefined;
  };
  const dir = await mkdtemp(join(tmpdir(), 'accounts-'));
  const file = join(dir, 'reference.sqlite');
  const store = new LeaderboardStore(file);
  const sql = new DatabaseSync(file);
  const options = { origins: new Set([origin]), verifySession };
  const server = createLeaderboardApi(store, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    sql.close();
    store.close();
    await rm(dir, { recursive: true });
  });

  // No verifier or credentials in the default public Worker.
  const script = () => buildSync({ stdin: { resolveDir: import.meta.dirname, contents: `
    import { accountWorker } from './accountWorker.mjs';
    import { IdentityProviderUnavailable } from '../../src/server/leaderboard/session.ts';
    const sessions = ${JSON.stringify(sessions)};
    export default accountWorker(async token => {
      if (token === 'offline') throw new IdentityProviderUnavailable();
      if (token === 'malformed') return { ...sessions.alice, issuer: 'http://bad.invalid/auth/v1' };
      if (token === 'expired') return { ...sessions.alice, expiresAt: 1 };
      return Object.hasOwn(sessions, token) ? sessions[token] : undefined;
    }, ${JSON.stringify(options.admissions)});` }, bundle: true, write: false, format: 'esm' }).outputFiles[0].text;
  const runtime = { script: script(), bindings: { ORIGINS: [origin] } };
  const f = await accountFixture(t, runtime);

  const ids = new Map();
  let count = 0, referenceStart;
  async function compare(route, method, status, token = 'alice', body, extra = {}, referenceRoute = route) {
    const headers = { Origin: origin, ...token && { Authorization: 'Bearer ' + token },
      ...body !== undefined && { 'Content-Type': 'application/json' }, ...extra };
    const init = { method, headers, body };
    const reference = await fetch('http://127.0.0.1:' + server.address().port + path + referenceRoute, init);
    const response = await f.fetch('https://api.invalid' + path + route, init);
    assert.equal(reference.status, status, 'Node ' + route);
    const text = await response.text();
    assert.equal(response.status, status, method + ' ' + route + ' ' + text.slice(0, 120));
    for (const name of ['location', 'cache-control', 'content-type', 'vary', 'allow', 'www-authenticate',
      'access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers']) {
      assert.equal(response.headers.get(name), reference.headers.get(name), name);
    }
    count++;
    const expected = await reference.text();
    if (status === 204) return assert.equal(text, expected);
    const node = JSON.parse(expected), actual = JSON.parse(text);
    if (node.id) {
      assert.match(actual.id, rankedIdPattern);
      if (!ids.has(node.id)) {
        assert.ok(![...ids.values()].includes(actual.id));
        ids.set(node.id, actual.id);
      }
      node.id = ids.get(node.id);
    }
    if (node.runId && (route === 'attempts' || route === 'attempts/recover' || referenceRoute !== route)) {
      // Each backend generates its own random ID, seed and issuance time.
      assert.deepEqual(node, store.getAttempt(retained, node.runId));
      assert.deepEqual(actual, await getAttempt(f.db, { trustedPlayerId: retained }, actual.runId));
      referenceStart ??= { ...node };
      assert.deepEqual(node, { ...referenceStart, status: actual.status });
      for (const field of ['runId', 'seed', 'createdAt']) node[field] = actual[field];
    }
    assert.deepEqual(actual, node);
    if (route === 'records' && status === 200) assert.ok(isPersonalDungeonRecords(actual));
    return actual;
  }

  // Account continuity is independent of any historical leaderboard import.
  const digest = ({ issuer, subject }) => createHash('sha256').update(JSON.stringify([issuer, subject])).digest('hex');
  const retained = store.ensurePlayer(alice.issuer, sessions.retained.subject);
  store.setAlias(retained, 'Finch', 'finch');
  await f.db.prepare('INSERT INTO player_profiles (id, identity_digest, alias) VALUES (?, ?, ?)')
    .bind(retained, digest(sessions.retained), 'Finch').run();
  const marker = { digest: digest(sessions.gone), deletedAt: 1000 };
  store.restorePlayerDeletions([marker]);
  await f.db.prepare('INSERT INTO deleted_player_identities VALUES (?, ?)').bind(marker.digest, marker.deletedAt).run();
  assert.deepEqual(await compare('session', 'POST', 200, 'retained'), { id: retained, alias: 'Finch' });
  await compare('session', 'POST', 410, 'gone');
  await compare('profile', 'GET', 401, null);
  await compare('profile', 'GET', 401, 'unknown');
  await compare('session', 'POST', 401, 'expired');
  await compare('session', 'POST', 401, 'malformed');
  await compare('session', 'DELETE', 204, 'unused');
  await compare('session', 'POST', 401, 'unused');
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM player_profiles').first('n'), 1);
  await compare('session', 'POST', 503, 'offline');
  await compare('profile', 'GET', 403, 'alice', undefined, { Origin: 'https://denied.invalid' });
  await compare('profile', 'OPTIONS', 204, null, undefined, {
    'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'authorization, content-type' });
  await compare('records', 'OPTIONS', 403, null, undefined, {
    'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'x-player-id' });
  await compare('records', 'POST', 405);
  await compare('profile', 'GET', 404);
  await compare('records', 'GET', 404);
  const a = await compare('session', 'POST', 200);
  const b = await compare('session', 'POST', 200, 'bob');
  await compare('session', 'POST', 200, 'other');
  await compare('session', 'POST', 200, 'next');
  await compare('profile?playerId=' + b.id, 'GET', 404);
  await compare('profile', 'PATCH', 400, 'alice', JSON.stringify({ alias: 'Robin', id: b.id }));
  await compare('profile', 'PATCH', 400, 'alice', '{"alias":"admin"}');
  await compare('profile', 'PATCH', 400, 'alice', '{"alias":"x"}');
  await compare('profile', 'PATCH', 400, 'alice', new Uint8Array([255]));
  await compare('profile', 'PATCH', 413, 'alice', 'é'.repeat(513));
  await compare('profile', 'PATCH', 415, 'alice', '{}', { 'Content-Type': 'text/plain' });
  await compare('profile', 'PATCH', 200, 'alice', '{"alias":"  Robin  "}', { 'X-Player-Id': b.id });
  await compare('profile', 'PATCH', 409, 'bob', '{"alias":"robin"}');
  await compare('profile', 'GET', 200, 'bob', undefined, { 'X-Player-Id': a.id });
  // Seed a new pending receipt only for Alice. No private fixture endpoint.
  const runId = randomUUID();
  const board = { ...rankedDungeonV2, opensAt: 0, closesAt: 6000, finishBy: 6500 };
  store.publishRuleset(board);
  await publish(f.db, board);
  const insert = `INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
    VALUES (?, ?, 'start', ?, 1, 'open', 1000, 'Robin')`;
  const owner = store.getPlayer(alice.issuer, alice.subject).id;
  sql.prepare(insert).run(runId, owner, board.id);
  await f.db.prepare(insert).bind(runId, a.id, board.id).run();
  const body = '{"startKey":"start"}';
  for (const route of ['attempts', 'attempts/recover']) {
    await compare(route, 'OPTIONS', 204, null, undefined, {
      'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type' });
    await compare(route, 'OPTIONS', 403, null, undefined, {
      'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-player-id' });
    await compare(route, 'GET', 405);
    await compare(route, 'POST', 401, null, body);
    await compare(route, 'POST', 410, 'gone', body);
    await compare(route, 'POST', 415, 'alice', body, { 'Content-Type': 'text/plain' });
    await compare(route, 'POST', 413, 'alice', 'é'.repeat(513));
    await compare(route, 'POST', 400, 'alice', JSON.stringify({ startKey: 'start', playerId: b.id }));
    await compare(route, 'POST', 400, 'alice', '{"startKey":"a b"}');
    assert.equal((await compare(route, 'POST', 409, 'alice', body)).error, 'attemptExpired');
  }
  await compare('attempts/recover', 'POST', 404, 'bob', body, { 'X-Player-Id': a.id });
  assert.equal((await compare('attempts', 'POST', 409, 'bob', body)).error, 'aliasRequired');
  assert.equal((await compare('attempts', 'POST', 409, 'retained', body)).error, 'admissionsClosed');
  store.finishes.enqueue(owner, runId, '{}', undefined, 6400);
  await f.db.prepare(`INSERT INTO ranked_finish_jobs (run_id, status, received_at, replay)
    VALUES (?, 'pending', 6400, '{}')`).bind(runId).run();
  assert.equal((await compare('records', 'GET', 200, 'bob', undefined, { 'X-Player-Id': a.id })).recent.length, 0);
  await compare('session', 'DELETE', 204);
  await compare('session', 'DELETE', 204, 'refreshed');
  options.admissions = 'open';
  runtime.script = script();
  await f.restart();
  await compare('attempts', 'POST', 401, 'refreshed', body);
  assert.equal((await compare('attempts', 'POST', 409, 'retained', body)).error, 'noOpenRuleset');
  const live = { ...productionFeatBoard, opensAt: 7000, closesAt: Date.now() + 60000, finishBy: Date.now() + 120000 };
  store.publishRuleset(live);
  await publish(f.db, live);
  const issued = await compare('attempts', 'POST', 200, 'retained', body);
  assert.deepEqual(issued.ruleset, live);
  assert.deepEqual(await compare('attempts/recover', 'POST', 200, 'retained', body), issued);
  await compare('session', 'POST', 401, 'refreshed');
  await compare('profile', 'GET', 200, 'other');
  await compare('profile', 'GET', 200, 'next');
  // Simulate revocation between resolution and mutation.
  const trusted = { trustedPlayerId: a.id };
  assert.equal(await startAttempt(f.db, trusted, 'revoked', { admit: true, session: alice }), undefined);
  assert.equal(await retireAttempt(f.db, trusted, runId, 'abandoned', alice), undefined);
  assert.equal(await f.db.prepare('SELECT status FROM ranked_finish_jobs WHERE run_id = ?').bind(runId).first('status'), 'pending');
  await compare('attempts/' + runId, 'PATCH', 401, 'refreshed', '{"status":"abandoned"}');
  assert.equal(await setAlias(f.db, trusted, 'Wrong', Date.now(), alice), null);
  assert.equal(await deleteProfile(f.db, trusted, Date.now(), alice), undefined);
  assert.equal((await compare('records', 'GET', 200, 'next')).recent[0].runId, runId);
  await compare('profile', 'DELETE', 204, 'next');
  options.admissions = 'closed';
  runtime.script = script();
  await f.restart();
  await compare('attempts/recover', 'POST', 410, 'next', body);
  assert.deepEqual(await compare('attempts', 'POST', 200, 'retained', body), issued);
  assert.deepEqual(await compare('attempts/recover', 'POST', 200, 'retained', body), issued);
  // Both APIs generated independent IDs for the same seven-choice start.
  const attempt = (method, status, token = 'retained', data, headers) =>
    compare('attempts/' + issued.runId, method, status, token, data, headers, 'attempts/' + referenceStart.runId);
  const replace = '{"status":"replaced"}', abandon = '{"status":"abandoned"}';
  await attempt('OPTIONS', 204, null, undefined, {
    'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'authorization, content-type' });
  await attempt('OPTIONS', 403, null, undefined, {
    'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'content-type' });
  await attempt('DELETE', 405);
  await attempt('GET', 401, null);
  await attempt('GET', 403, 'retained', undefined, { Origin: 'https://denied.invalid' });
  await attempt('GET', 401, 'refreshed');
  await compare('attempts/not-an-id', 'GET', 404, 'retained');
  await attempt('GET', 410, 'next');
  await attempt('GET', 404, 'bob', undefined, { 'X-Player-Id': retained });
  await attempt('PATCH', 404, 'bob', replace);
  await attempt('PATCH', 404, 'bob', '{}');
  await compare('attempts/' + randomUUID(), 'GET', 404, 'retained');
  await attempt('PATCH', 400, 'retained', '{"status":"finished"}');
  await attempt('PATCH', 400, 'retained', '{"status":"abandoned","id":"other"}');
  await attempt('PATCH', 413, 'retained', 'é'.repeat(513));
  await attempt('PATCH', 415, 'retained', replace, { 'Content-Type': 'text/plain' });
  assert.deepEqual(await attempt('GET', 200), issued);
  const replaced = { ...issued, status: 'replaced' };
  assert.deepEqual(await attempt('PATCH', 200, 'retained', replace), replaced);
  assert.deepEqual(await attempt('PATCH', 200, 'retained', replace), replaced);
  assert.equal((await attempt('PATCH', 409, 'retained', abandon)).error, 'attemptClosed');
  assert.deepEqual(await attempt('GET', 200), replaced);
  for (const route of ['attempts', 'attempts/recover']) {
    assert.deepEqual(await compare(route, 'POST', 200, 'retained', body), { ...issued, status: 'replaced' });
  }
  await compare('profile', 'DELETE', 204, 'next');
  await compare('session', 'POST', 410, 'next');
  await compare('records', 'GET', 410, 'next');
  await compare('profile', 'PATCH', 200, 'bob', '{"alias":"Robin"}');
  assert.deepEqual(await f.db.prepare(`SELECT a.status, a.run_alias, j.reason, j.replay FROM ranked_attempts a
    JOIN ranked_finish_jobs j USING (run_id)`).first(),
    { status: 'abandoned', run_alias: null, reason: 'attemptClosed', replay: null });
  assert.deepEqual((await f.db.prepare('SELECT digest FROM deleted_player_identities ORDER BY digest').all())
    .results.map(row => row.digest), store.playerDeletions().map(row => row.digest).sort());
  assert.equal((await compare('profile', 'GET', 200, 'retained')).id, retained);
  await compare('records', 'GET', 401, 'alice');
  await compare('records', 'GET', 200, 'bob');
  // Seed matching IDs to compare every field without normalizing generated values.
  for (const status of ['open', 'finished']) {
    const id = randomUUID(), route = 'attempts/' + id;
    const seed = `INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
      VALUES (?, ?, ?, ?, 42, ?, 1000, 'Finch')`;
    sql.prepare(seed).run(id, retained, id, board.id, status);
    await f.db.prepare(seed).bind(id, retained, id, board.id, status).run();
    const expired = await compare(route, 'GET', 200, 'retained');
    assert.equal(expired.status, status);
    if (status === 'finished') {
      await compare(route, 'PATCH', 409, 'retained', abandon);
      assert.deepEqual(await compare(route, 'GET', 200, 'retained'), expired);
      continue;
    }
    assert.equal((await compare(route + '/finish', 'POST', 409, 'retained', '{}')).error, 'finishWindowClosed');
    store.finishes.enqueue(retained, id, '{}', undefined, 6400);
    await f.db.prepare(`INSERT INTO ranked_finish_jobs (run_id, status, received_at, replay, checkpoint, lease_id, lease_until)
      VALUES (?, 'pending', 6400, '{}', 'fixture', 'lease', 6600)`).bind(id).run();
    assert.deepEqual(await compare(route, 'PATCH', 200, 'retained', abandon), { ...expired, status: 'abandoned' });
    await f.restart();
    await compare(route, 'PATCH', 200, 'retained', abandon);
    await compare(route, 'PATCH', 409, 'retained', replace);
    assert.deepEqual(await receipt(f.db, { trustedPlayerId: retained }, id), store.finishes.receipt(retained, id));
    assert.deepEqual(await f.db.prepare(`SELECT status, reason, received_at, replay, checkpoint, lease_id, lease_until
      FROM ranked_finish_jobs WHERE run_id = ?`).bind(id).first(), { status: 'rejected', reason: 'attemptClosed',
      received_at: 6400, replay: null, checkpoint: null, lease_id: null, lease_until: null });
  }
  // Matched owner and IDs for HTTP edge cases only. The full queue test starts via HTTP.
  async function openRun(ruleset, createdAt = Date.now()) {
    const id = randomUUID();
    const statement = `INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
      VALUES (?, ?, ?, ?, 42, 'open', ?, 'Finch')`;
    const args = [id, retained, id, ruleset.id, createdAt];
    sql.prepare(statement).run(...args);
    await f.db.prepare(statement).bind(...args).run();
    return 'attempts/' + id;
  }
  const ordinary = { ...rankedDungeonV1, opensAt: 6000, closesAt: 7000, finishBy: live.finishBy };
  store.publishRuleset(ordinary);
  await publish(f.db, ordinary);
  const ordinaryRoute = await openRun(ordinary, 6500) + '/finish';
  assert.equal((await compare(ordinaryRoute, 'POST', 422, 'retained', '{}')).error, 'invalidReplay');
  await compare(ordinaryRoute, 'GET', 404, 'retained');
  const fresh = await openRun(live);
  const finish = fresh + '/finish';
  await compare(finish, 'OPTIONS', 204, null, undefined, {
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type' });
  await compare(finish, 'OPTIONS', 403, null, undefined, {
    'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'content-type' });
  await compare(finish, 'PATCH', 405);
  await compare(finish, 'GET', 404, 'retained');
  await compare(finish, 'POST', 401, 'refreshed', '{}');
  await compare(finish, 'POST', 410, 'next', '{}');
  await compare(finish, 'POST', 404, 'bob', '{}', { 'X-Player-Id': retained });
  await compare(finish, 'POST', 415, 'retained', '{}', { 'Content-Type': 'text/plain' });
  await compare(finish, 'POST', 400, 'retained', new Uint8Array([255]));
  const exact = '"' + 'é'.repeat(131071) + '"';
  await compare(finish, 'POST', 413, 'retained', exact + ' ');
  // Simulate sign-out after profile resolution but before the batch.
  await compare('session', 'DELETE', 204, 'retained');
  const id = fresh.split('/')[1];
  const player = { trustedPlayerId: retained };
  await enqueue(f.db, player, id, '{}', undefined, Date.now(), sessions.retained);
  assert.equal(await receipt(f.db, player, id), undefined);
  const pending = await compare(finish, 'POST', 202, 'returned', exact);
  assert.deepEqual(await compare(finish, 'GET', 200, 'returned'), pending);
  await compare(finish, 'GET', 404, 'bob');
  await compare(finish, 'GET', 401, 'retained');
  assert.deepEqual(await compare(finish, 'POST', 202, 'returned', exact), pending);
  await compare(finish, 'POST', 409, 'returned', '{}');
  await compare(fresh, 'PATCH', 200, 'returned', abandon);
  const rejected = await compare(finish, 'GET', 200, 'returned');
  assert.deepEqual(rejected, { runId: id, status: 'rejected', reason: 'attemptClosed' });
  assert.deepEqual(await compare(finish, 'POST', 200, 'returned', exact), rejected);
  for (let i = 0; i < 5; i++) {
    const run = await openRun(live);
    await compare(run + '/finish', 'POST', i === 4 ? 429 : 202, 'returned', '{}');
  }
  t.diagnostic(count + ' Node/workerd HTTP comparisons');
});
