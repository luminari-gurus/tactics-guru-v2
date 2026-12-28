import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { isDungeonStandings } from '../../src/domain/rankedDungeonStandings.ts';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions.ts';
import { migrate } from '../../src/server/leaderboard/migrations.ts';
import { RankedStandings } from '../../src/server/leaderboard/standings.ts';

const local = createRequire(join(process.env.MF_ROOT, 'package.json'));
const { Miniflare } = local('miniflare');
const { build } = local('esbuild');
const origin = 'https://game.invalid';
const path = '/leaderboard/standings';

test('Worker D1 public reads match the Node HTTP API', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'standings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const api = join(dir, 'api.mjs');
  const worker = join(dir, 'worker.mjs');
  const bundle = { bundle: true, format: 'esm', absWorkingDir: import.meta.dirname };
  await build({ ...bundle, entryPoints: ['../../src/server/leaderboard/api.ts'], platform: 'node',
    define: { __BATTLE_IMAGE_URLS__: '{}' }, outfile: api });
  await build({ ...bundle, entryPoints: ['worker.mjs'], platform: 'browser', outfile: worker });
  const { createLeaderboardApi } = await import(pathToFileURL(api));
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrate(db);
  const options = { origins: new Set([origin]), publicReads: false };
  const server = createLeaderboardApi({
    standings: new RankedStandings(db), pilot: { boardRead: { observe() {} } },
  }, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;

  async function runtime(publicReads) {
    options.publicReads = publicReads;
    return new Miniflare({
      host: '127.0.0.1', port: 0, cf: false, modules: true, scriptPath: worker,
      modulesRoot: dir, compatibilityDate: '2026-07-01',
      outboundService: () => new Response(null, { status: 403 }),
      bindings: { ORIGINS: [origin], PUBLIC_READS: publicReads },
      d1Databases: { DB: 'fictional' }, d1Persist: join(dir, 'd1'),
    });
  }
  let mf = await runtime(false);
  t.after(() => mf.dispose());
  async function compare(query = '', status = 200, method = 'GET', from = origin) {
    const init = { method, headers: from ? { Origin: from } : {} };
    const expected = await fetch(base + path + query, init);
    const actual = await mf.dispatchFetch('https://api.invalid' + path + query, init);
    assert.equal(expected.status, status);
    assert.equal(actual.status, status, method + ' ' + query);
    for (const name of ['content-type', 'cache-control', 'vary', 'access-control-allow-origin', 'allow']) {
      assert.equal(actual.headers.get(name), expected.headers.get(name), name);
    }
    const body = await actual.json();
    assert.deepEqual(body, await expected.json());
    if (status === 200) assert.ok(isDungeonStandings(body));
    return body;
  }
  await compare('', 503);
  await compare('', 403, 'GET', 'https://other.invalid');
  await compare('', 405, 'POST');
  await mf.dispose();
  mf = await runtime(true);
  await compare('', 405, 'OPTIONS');
  await compare('?ruleset=', 400);
  await compare('?ruleset=x&ruleset=y', 400);
  for (const route of ['/leaderboard/healthz', '/leaderboard/account/records', '/internal/replay/jobs']) {
    const response = await mf.dispatchFetch('https://api.invalid' + route);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'notFound' });
  }

  const unavailable = await mf.dispatchFetch('https://api.invalid' + path);
  assert.equal(unavailable.status, 500);
  assert.deepEqual(await unavailable.json(), { error: 'internalError' });
  const write = await mf.dispatchFetch('https://api.invalid/leaderboard/account/attempts', { method: 'POST' });
  assert.equal(write.status, 404);

  const d1 = await mf.getD1Database('DB');
  const schema = await readFile(new URL('./0001-standings.sql', import.meta.url), 'utf8');
  await d1.batch(schema.split(';').filter(sql => sql.trim()).map(sql => d1.prepare(sql)));
  assert.deepEqual(await compare('', 200, 'GET', null), { rulesets: [], ruleset: null, rows: [] });

  // Seed equivalent fictional records directly, without adding fixture routes.
  async function board(id, opens, scoring = rankedDungeonV1.scoringVersion) {
    db.prepare(`INSERT INTO rulesets (id, opens_at, scoring_version, closes_at, finish_by,
      encounter_policy, replay_version, rules_version, rng_version, content_version)
      VALUES (?, ?, ?, ?, ?, 'fictional', 1, 1, 1, 'fictional')`).run(id, opens, scoring, opens + 10, opens + 100);
    await d1.prepare('INSERT INTO rulesets VALUES (?, ?, ?)').bind(id, opens, scoring).run();
  }
  async function result(board, run, player, alias, floors, battles, accepted) {
    db.prepare("INSERT OR IGNORE INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fictional', ?, 0)")
      .run(player, player);
    db.prepare(`INSERT INTO ranked_attempts (run_id, player_id, ruleset_id, run_alias, start_key, seed, status, created_at)
      VALUES (?, ?, ?, ?, ?, 1, 'finished', 0)`).run(run, player, board, alias, run);
    db.prepare("INSERT INTO ranked_results VALUES (?, ?, ?, ?, ?, ?, 'fictional')")
      .run(run, player, board, floors, battles, accepted);
    await d1.batch([
      d1.prepare('INSERT OR IGNORE INTO player_profiles (id) VALUES (?)').bind(player),
      d1.prepare('INSERT INTO ranked_attempts VALUES (?, ?, ?, ?)').bind(run, player, board, alias),
      d1.prepare('INSERT INTO ranked_results VALUES (?, ?, ?, ?)').bind(run, floors, battles, accepted),
    ]);
  }
  await board('old', 10);
  await board('future', 8e15);
  await board('unsupported', 100, 'other');
  await compare('?ruleset=future', 404);
  await compare('?ruleset=unsupported', 404);
  await compare('?ruleset=missing', 404);
  assert.deepEqual((await compare()).rows, []);
  await result('old', 'previous', 'one', 'First', 1, 2, 12);
  await compare();
  await board('zeta', 50);
  assert.equal((await compare()).ruleset.id, 'zeta');
  await board('current', 50);
  assert.deepEqual((await compare()).rulesets, ['current', 'zeta', 'old']);
  await compare('?ruleset=old');
  await compare('?ruleset=%7Aeta');
  await result('current', 'c', 'one', 'Later', 4, 10, 54);
  await result('current', 'b', 'one', 'River', 4, 10, 53);
  await result('current', 'a', 'two', 'Brook', 4, 10, 53);
  await result('current', 'd', 'three', 'RIVER', 4, 9, 52);
  await result('current', 'e', 'one', 'Delta', 5, 12, 55);
  await result('current', 'f', 'four', null, 6, 14, 56);
  assert.deepEqual((await compare('?ruleset=current')).rows.map(r => r.alias), ['Delta', 'Brook', 'RIVER']);

  async function both(sql, ...args) {
    db.prepare(sql).run(...args);
    await d1.prepare(sql).bind(...args).run();
  }
  await both('INSERT INTO ranked_disqualifications VALUES (?, ?)', 'e', 60);
  const fallback = await compare();
  assert.deepEqual(fallback.rows.map(r => r.rank), [1, 1, 3]);
  assert.ok(fallback.rows[1].aliasTag && fallback.rows[2].aliasTag);
  await both('UPDATE player_profiles SET deleted_at = ? WHERE id = ?', 61, 'one');
  assert.equal((await compare('?ruleset=old')).rows.length, 0);
  assert.equal((await compare()).rows[1].aliasTag, undefined);
  await both('UPDATE ranked_attempts SET run_alias = NULL WHERE player_id = ?', 'one');

  for (let i = 0; i < 19; i++) {
    await result('current', 'tie-' + i, 'player-' + i, i === 18 ? 'brook' : 'Player ' + i, 3, 8, 100 + i);
  }
  const limited = await compare('?limit=1');
  assert.equal(limited.rows.length, 20);
  assert.equal(limited.rows[0].aliasTag, undefined);
  assert.equal(limited.rows.at(-1).alias, 'Player 17');
  await mf.dispose();
  mf = await runtime(true);
  await compare();
  await compare('?ruleset=old');
});
