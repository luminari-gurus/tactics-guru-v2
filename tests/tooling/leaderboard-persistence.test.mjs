import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';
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
    assert.equal(sql.prepare('PRAGMA user_version').get().user_version, 3);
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
  for (const migration of leaderboardMigrations.slice(0, 2)) old.exec(migration);
  old.exec(`PRAGMA user_version = 2;
    INSERT INTO player_profiles VALUES ('prior-owner', 'issuer', 'subject', 'Test', 'test', 42);
    INSERT INTO rulesets VALUES ('prior-board', 'policy', 1, 1, 1, 'content', 'score', 100, 200, 250);`);
  old.close();

  const upgraded = new LeaderboardStore(database);
  assert.equal(upgraded.ensurePlayer('issuer', 'subject'), 'prior-owner');
  const attempt = upgraded.startAttempt('prior-owner', 'old-profile', () => 123);
  assert.equal(attempt.ruleset.id, 'prior-board');
  assert.deepEqual({ ...upgraded.counts() }, { profiles: 1, rulesets: 1, attempts: 1 });
  upgraded.close();

  const sql = new DatabaseSync(database);
  assert.equal(sql.prepare('SELECT alias FROM player_profiles WHERE id = ?').get('prior-owner').alias, 'Test');
  sql.exec('PRAGMA user_version = 999');
  sql.close();
  assert.throws(() => new LeaderboardStore(database), /schema is unsupported/);
});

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
