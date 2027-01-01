import { createTradeDispatch } from '../../src/server/leaderboard/tradeDispatch.ts';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { rankDungeonResults } from '../../src/domain/rankedDungeon.ts';
import { dungeonStandingsLimit, recentRankedFinishesLimit } from '../../src/domain/rankedDungeonStandings.ts';
import { rankedDungeonV1, rankedDungeonV2, rankedDungeonV3, rankedDungeonV5, rankedDungeonV6 } from '../../src/domain/rankedDungeonVersions.ts';
import { playerFeatPins } from '../../src/domain/rankedDungeonProductionFeats.ts';
import { leaderboardMigrations } from '../../src/server/leaderboard/migrations.ts';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';

const command = promisify(execFile);
const entry = 'dist-leaderboard/leaderboard.mjs';

async function temporary(t) {
  // Avoid slow VM disk flushes in CI. Keep real, private files so WAL,
  // subprocesses, restarts and restores exercise the same SQLite paths.
  const create = root => mkdtemp(join(root, 'tactics-leaderboard-test-'));
  let directory;
  if (process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true') {
    try {
      const { bavail, bsize } = await statfs('/dev/shm');
      if (bavail * bsize >= 64 * 1024 * 1024) directory = await create('/dev/shm');
    } catch { /* Use the normal temp directory if shared memory is unavailable. */ }
  }
  directory ??= await create(tmpdir());
  // node:test runs after hooks in registration order. Release owners in reverse
  // order instead, including on assertion failure, before unlinking a Windows WAL.
  const resources = new Map();
  t.after(async () => {
    const errors = [];
    for (const release of [...resources.values()].reverse()) {
      try { await release(); } catch (error) { errors.push(error); }
    }
    try { await rm(directory, { recursive: true }); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Leaderboard fixture teardown failed');
  });
  return {
    directory,
    defer(release) { resources.set(release, release); },
    own(handle) {
      resources.set(handle, () => handle.close());
      return handle;
    },
    close(handle) {
      handle.close();
      resources.delete(handle);
    },
  };
}

test('clean install pins identity, enforces owner and start key, rolls over, and preserves grace', async t => {
  const files = await temporary(t);
  const database = join(files.directory, 'clean.sqlite');
  const board = { ...rankedDungeonV1, opensAt: 100, closesAt: 200, finishBy: 250 };
  const initial = files.own(new LeaderboardStore(database));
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
  const nextBoard = { ...rankedDungeonV2, opensAt: 200, closesAt: 300, finishBy: 330 };
  initial.publishRuleset(nextBoard);
  assert.deepEqual(initial.startAttempt(ada, 'click', () => 200), first);
  assert.deepEqual(initial.startAttempt(ada, 'new', () => 200).ruleset, nextBoard);
  assert.equal(initial.canFinish(ada, first.runId, 249), true);
  files.close(initial);

  const restarted = files.own(new LeaderboardStore(database));
  assert.deepEqual(restarted.startAttempt(ada, 'click', () => 400), first);
  assert.deepEqual({ ...restarted.counts() }, { profiles: 2, rulesets: 2, attempts: 3 });
  files.close(restarted);

  const sql = files.own(new DatabaseSync(database));
  try {
    assert.equal(sql.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(sql.prepare('PRAGMA user_version').get().user_version, leaderboardMigrations.length);
    const insert = sql.prepare("INSERT INTO ranked_attempts VALUES (?, ?, 'click', ?, 8, 'open', 200, NULL)");
    assert.throws(() => insert.run('duplicate', ada, board.id), /UNIQUE/);
    assert.throws(() => insert.run('unowned', 'missing', board.id), /FOREIGN KEY/);
    assert.throws(() => sql.exec('UPDATE ranked_attempts SET seed = 0'), /immutable/);
    assert.throws(() => sql.exec('UPDATE rulesets SET rng_version = 2'), /immutable/);
    sql.exec("UPDATE ranked_attempts SET status = 'abandoned'");
  } finally {
    files.close(sql);
  }

  const closedAttempts = files.own(new LeaderboardStore(database));
  assert.equal(closedAttempts.canFinish(ada, first.runId, 249), false);
  files.close(closedAttempts);
});

test('an explicit early rollover changes only new admissions and survives restart', async t => {
  const files = await temporary(t);
  const database = join(files.directory, 'rollover.sqlite');
  const v1 = { ...rankedDungeonV1, opensAt: 100, closesAt: 400, finishBy: 450 };
  const v2 = { ...rankedDungeonV2, opensAt: 200, closesAt: 350, finishBy: 380 };
  const store = files.own(new LeaderboardStore(database));
  const player = store.ensurePlayer('issuer', 'subject');
  store.publishRuleset(v1);
  const original = store.startAttempt(player, 'original', () => 150);
  assert.throws(() => store.publishRuleset(v2), /overlap/);
  store.publishRuleset(v2, v1.id);
  store.publishRuleset(v2, v1.id);
  assert.equal(store.startAttempt(player, 'before', () => 199).ruleset.id, v1.id);
  assert.equal(store.startAttempt(player, 'boundary', () => 200).ruleset.id, v2.id);
  assert.equal(store.startAttempt(player, 'after-v2', () => 350), undefined);
  assert.deepEqual(store.startAttempt(player, 'original', () => 300, false), original);
  assert.equal(store.canFinish(player, original.runId, 449), true);
  assert.equal(store.canFinish(player, original.runId, 450), false);
  assert.equal(store.standings.publicBoard(201).ruleset.id, v2.id);
  assert.equal(store.standings.publicBoard(201, v1.id).ruleset.id, v1.id);
  files.close(store);
  const sql = files.own(new DatabaseSync(database));
  try {
    const insert = sql.prepare('INSERT INTO ranked_admission_rollovers (predecessor_id, successor_id) VALUES (?, ?)');
    assert.throws(() => insert.run(v1.id, v2.id), /Published admission rollover is immutable/);
    assert.throws(() => insert.run('another-predecessor', v2.id), /Published admission rollover is immutable/);
  } finally {
    files.close(sql);
  }
  const restarted = files.own(new LeaderboardStore(database));
  restarted.publishRuleset(v2);
  assert.deepEqual(restarted.getAttempt(player, original.runId), original);
  assert.equal(restarted.startAttempt(player, 'restart', () => 300).ruleset.id, v2.id);
});

test('a conflicting rollover does not shorten its predecessor', async t => {
  const files = await temporary(t);
  const store = files.own(new LeaderboardStore(join(files.directory, 'conflict.sqlite')));
  const v1 = { ...rankedDungeonV1, opensAt: 100, closesAt: 300, finishBy: 380 };
  const v2 = { ...rankedDungeonV2, opensAt: 200, closesAt: 500, finishBy: 600 };
  store.publishRuleset(v1);
  store.publishRuleset({ ...v1, id: 'later', opensAt: 300, closesAt: 400, finishBy: 450 });
  assert.throws(() => store.publishRuleset(v2, v1.id), /overlap/);
  const player = store.ensurePlayer('issuer', 'subject');
  assert.equal(store.startAttempt(player, 'still-v1', () => 250).ruleset.id, v1.id);
  assert.deepEqual({ ...store.counts() }, { profiles: 1, rulesets: 2, attempts: 1 });
});

test('migration CLI publishes a successor from environment without changing issued v1 pins', async t => {
  const files = await temporary(t);
  const database = join(files.directory, 'prior-schema.sqlite');
  const previous = files.own(new DatabaseSync(database));
  // Commit the historical fixture once before the real migration opens it.
  previous.exec('BEGIN');
  for (const migration of leaderboardMigrations.slice(0, 8)) previous.exec(migration);
  previous.exec('PRAGMA user_version = 8');
  previous.prepare('INSERT INTO rulesets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    rankedDungeonV1.id, rankedDungeonV1.encounterPolicy, rankedDungeonV1.replayVersion,
    rankedDungeonV1.rulesVersion, rankedDungeonV1.rngVersion, rankedDungeonV1.contentVersion,
    rankedDungeonV1.scoringVersion, 1000, 4000, 6000,
  );
  previous.exec(`INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES ('player', 'issuer', 'subject', 1000);
    INSERT INTO ranked_attempts VALUES ('first', 'player', 'old-key', 'ranked-dungeon-v1', 42, 'open', 2000, NULL);`);
  previous.exec('COMMIT');
  files.close(previous);
  const env = {
    ...process.env, LEADERBOARD_DB_PATH: database, LEADERBOARD_BOARD_RULESET: rankedDungeonV2.id,
    LEADERBOARD_BOARD_SUCCESSOR_OF: rankedDungeonV1.id,
    LEADERBOARD_BOARD_OPENS_AT: '1970-01-01T00:00:02Z',
    LEADERBOARD_BOARD_CLOSES_AT: '1970-01-01T00:00:04Z',
    LEADERBOARD_BOARD_FINISH_BY: '1970-01-01T00:00:05Z',
  };
  await assert.rejects(command(process.execPath, [entry, 'migrate'], { env }), /precede an issued attempt/);
  env.LEADERBOARD_BOARD_OPENS_AT = '1970-01-01T00:00:03Z';
  await command(process.execPath, [entry, 'migrate'], { env });
  const store = files.own(new LeaderboardStore(database));
  const saved = store.startAttempt('player', 'old-key', () => 3000);
  assert.equal(saved.runId, 'first');
  assert.equal(saved.seed, 42);
  assert.equal(saved.ruleset.closesAt, 4000);
  assert.equal(saved.ruleset.finishBy, 6000);
  assert.equal(store.startAttempt('player', 'new-key', () => 3000).ruleset.id, rankedDungeonV2.id);
});

test('ranked-dungeon-v3 pins crafting in the ruleset row and keeps v2 rows crafting-free', async t => {
  const files = await temporary(t);
  const database = join(files.directory, 'crafting.sqlite');
  const previous = files.own(new DatabaseSync(database));
  const craftingMigration = 9; // Schema immediately before v3 added material and gathering pins.
  for (const migration of leaderboardMigrations.slice(0, craftingMigration)) previous.exec(migration);
  previous.exec(`PRAGMA user_version = ${craftingMigration}`);
  previous.prepare('INSERT INTO rulesets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    rankedDungeonV2.id, rankedDungeonV2.encounterPolicy, rankedDungeonV2.replayVersion,
    rankedDungeonV2.rulesVersion, rankedDungeonV2.rngVersion, rankedDungeonV2.contentVersion,
    rankedDungeonV2.scoringVersion, 1000, 4000, 6000,
  );
  files.close(previous);
  const env = {
    ...process.env, LEADERBOARD_DB_PATH: database, LEADERBOARD_BOARD_RULESET: rankedDungeonV3.id,
    LEADERBOARD_BOARD_SUCCESSOR_OF: rankedDungeonV2.id,
    LEADERBOARD_BOARD_OPENS_AT: '1970-01-01T00:00:03Z',
    LEADERBOARD_BOARD_CLOSES_AT: '1970-01-01T00:00:08Z',
    LEADERBOARD_BOARD_FINISH_BY: '1970-01-01T00:00:09Z',
  };
  await command(process.execPath, [entry, 'migrate'], { env });
  const store = files.own(new LeaderboardStore(database));
  const player = store.ensurePlayer('issuer', 'subject');
  const before = store.startAttempt(player, 'before', () => 2000);
  assert.deepEqual(before.ruleset, { ...rankedDungeonV2, opensAt: 1000, closesAt: 4000, finishBy: 6000 });
  const after = store.startAttempt(player, 'after', () => 3000);
  assert.deepEqual(after.ruleset, { ...rankedDungeonV3, opensAt: 3000, closesAt: 8000, finishBy: 9000 });
  store.publishRuleset(after.ruleset, rankedDungeonV2.id);
  const { materialLoot: _, ...unpinned } = after.ruleset;
  assert.throws(() => store.publishRuleset(unpinned), /immutable/);
  assert.throws(() => store.publishRuleset({ ...before.ruleset, gathering: rankedDungeonV3.gathering }), /immutable/);
  const sql = files.own(new DatabaseSync(database));
  try {
    assert.deepEqual({ ...sql.prepare('SELECT material_loot, gathering FROM rulesets WHERE id = ?').get(rankedDungeonV2.id) },
      { material_loot: null, gathering: null });
    assert.throws(() => sql.prepare(`INSERT INTO rulesets (id, encounter_policy, replay_version, rules_version, rng_version,
      content_version, scoring_version, material_loot, gathering, opens_at, closes_at, finish_by)
      VALUES ('broken', 'p', 1, 1, 1, 'c', 's', NULL, 'gathering-v1', 9000, 9001, 9002)`).run(), /CHECK/);
  } finally {
    files.close(sql);
  }
});

test('upgrades schema 5 with verified results and rejects opening a future schema', async t => {
  const files = await temporary(t);
  const database = join(files.directory, 'upgrade.sqlite');
  const old = files.own(new DatabaseSync(database));
  old.exec('BEGIN');
  for (const migration of leaderboardMigrations.slice(0, 5)) old.exec(migration);
  old.exec(`PRAGMA user_version = 5;
    INSERT INTO player_profiles VALUES ('prior-owner', 'issuer', 'subject', 'Test', 'test', 42);
    INSERT INTO revoked_provider_sessions VALUES ('issuer', 'revoked');
    INSERT INTO rulesets VALUES ('prior-board', 'policy', 1, 1, 1, 'content', 'score', 100, 200, 250);
    INSERT INTO ranked_attempts VALUES ('prior-run', 'prior-owner', 'prior-key', 'prior-board', 42, 'finished', 100);
    INSERT INTO ranked_finish_jobs (run_id, digest, received_at, status) VALUES ('prior-run', 'replay-digest', 150, 'verified');
    INSERT INTO ranked_results VALUES ('prior-run', 'prior-owner', 'prior-board', 1, 3, 151, 'state-digest');`);
  old.exec('COMMIT');
  files.close(old);

  const upgraded = files.own(new LeaderboardStore(database));
  assert.equal(upgraded.ensurePlayer('issuer', 'subject'), 'prior-owner');
  assert.equal(upgraded.getPlayer('issuer', 'subject').alias, 'Test');
  assert.equal(upgraded.standings.personal('prior-owner', 130).recent[0].alias, 'Test');
  assert.equal(upgraded.getAttempt('prior-owner', 'prior-run').seed, 42);
  assert.deepEqual(upgraded.finishes.receipt('prior-owner', 'prior-run'), { runId: 'prior-run', status: 'verified' });
  assert.deepEqual(upgraded.standings.personal('prior-owner', 130).recent[0].score, { floorsCleared: 1, battlesWon: 3 });
  assert.equal(upgraded.isSessionRevoked({ issuer: 'issuer', sessionId: 'session' }), false);
  assert.equal(upgraded.isSessionRevoked({ issuer: 'issuer', sessionId: 'revoked' }), true);
  const attempt = upgraded.startAttempt('prior-owner', 'old-profile', () => 123);
  assert.equal(attempt.ruleset.id, 'prior-board');
  assert.deepEqual({ ...upgraded.counts() }, { profiles: 1, rulesets: 1, attempts: 2 });
  files.close(upgraded);

  const sql = files.own(new DatabaseSync(database));
  assert.equal(sql.prepare('SELECT alias FROM player_profiles WHERE id = ?').get('prior-owner').alias, 'Test');
  sql.exec('PRAGMA user_version = 999');
  files.close(sql);
  assert.throws(() => new LeaderboardStore(database), /schema is unsupported/);
});

test('standings and personal rank agree on shared ranks, equal bests, limits and eligibility', async t => {
  const files = await temporary(t);
  const filename = join(files.directory, 'standings.sqlite');
  const store = files.own(new LeaderboardStore(filename));
  const ruleset = { ...rankedDungeonV1, opensAt: 100, closesAt: 10_000, finishBy: 11_000 };
  const oldRuleset = { ...ruleset, id: 'old', opensAt: 10, closesAt: 100, finishBy: 250 };
  const nextRuleset = { ...ruleset, id: 'next', opensAt: 10_000, closesAt: 20_000, finishBy: 21_000 };
  for (const board of [oldRuleset, ruleset, nextRuleset]) store.publishRuleset(board);
  const issuer = 'https://standings.invalid';
  const aliases = new Map();
  const profile = alias => {
    const id = store.ensurePlayer(issuer, alias);
    if (alias !== 'No alias') store.setAlias(id, alias, alias.toLowerCase());
    aliases.set(id, alias);
    return id;
  };
  const results = [];
  const finish = (playerId, acceptedAt, floorsCleared, battlesWon, startedAt = 100) => {
    const run = store.startAttempt(playerId, 'fixture-' + results.length, () => startedAt);
    const replay = 'staged-score-' + run.runId;
    assert.equal(store.finishes.enqueue(playerId, run.runId, replay, undefined, acceptedAt - 1).status, 'pending');
    const lease = store.finishes.claim(acceptedAt - 1);
    assert.equal(lease.runId, run.runId);
    const score = { floorsCleared, battlesWon };
    assert.equal(store.finishes.complete(lease, { status: 'verified', score, stateHash: 'fixture' }, acceptedAt), true);
    results.push({ playerId, runId: run.runId, rulesetId: run.rulesetId, acceptedAt, ...score });
    return run.runId;
  };

  const ada = profile('Dawn Blade');
  const bryn = profile('Dusk Blade');
  // Fixture scores enter through the same atomic result commit as replay workers.
  const earlyAda = finish(ada, 121, 2, 7);
  const tiedBryn = finish(bryn, 122, 2, 7);
  const laterAda = finish(ada, 123, 2, 7);
  const third = profile('Deep Delver');
  finish(third, 124, 2, 6);
  for (let index = 0; index < dungeonStandingsLimit; index++) finish(profile('Delver ' + index), 130 + index, 1, 5);
  for (let index = 0; index < recentRankedFinishesLimit; index++) finish(ada, 200 + index, 0, 2);
  const low = profile('Out of List');
  finish(low, 250, 0, 1);
  finish(profile('No alias'), 260, 3, 9);
  const archivedAda = finish(ada, 201, 6, 18, 25);
  const now = 500;
  const expected = rankDungeonResults(results.filter(row => aliases.get(row.playerId) !== 'No alias'), ruleset.id)
    .map(({ playerId, rank, floorsCleared, battlesWon }) => ({ rank, alias: aliases.get(playerId), floorsCleared, battlesWon }));
  const board = store.standings.publicBoard(now);
  assert.deepEqual(board.ruleset, { id: ruleset.id, scoringVersion: ruleset.scoringVersion });
  assert.deepEqual(board.rows, expected.slice(0, dungeonStandingsLimit));
  assert.deepEqual(board.rows.slice(0, 3).map(({ alias, rank }) => [alias, rank]), [['Dawn Blade', 1], ['Dusk Blade', 1], ['Deep Delver', 3]]);
  assert.equal(store.standings.publicBoard(9).ruleset, null);
  assert.deepEqual(board.rulesets, [ruleset.id, oldRuleset.id]);
  assert.equal(store.standings.publicBoard(now, nextRuleset.id).ruleset, null);
  assert.deepEqual(store.standings.publicBoard(10_000).rows, []);
  assert.deepEqual(store.standings.publicBoard(10_000).rulesets, [nextRuleset.id, ruleset.id, oldRuleset.id]);
  assert.deepEqual(store.standings.publicBoard(10_000, ruleset.id).rows, board.rows);
  assert.deepEqual(store.standings.publicBoard(10_000, oldRuleset.id).rows,
    [{ alias: 'Dawn Blade', rank: 1, floorsCleared: 6, battlesWon: 18 }]);
  assert.deepEqual(store.standings.personal(low, now).best, expected.at(-1));
  assert.ok(store.standings.personal(low, now).best.rank > dungeonStandingsLimit);
  assert.equal(store.standings.personal(ada, now).recent.length, recentRankedFinishesLimit);
  assert.deepEqual(store.standings.personal(bryn, now).recent.map(finish => finish.runId), [tiedBryn]);

  assert.equal(store.setDisqualified(earlyAda, true), true);
  assert.deepEqual(store.standings.publicBoard(now).rows.slice(0, 2).map(({ alias, rank }) => [alias, rank]),
    [['Dusk Blade', 1], ['Dawn Blade', 1]]);
  assert.equal(store.setDisqualified(laterAda, true), true);
  assert.equal(store.standings.personal(ada, now).best.floorsCleared, 0);
  assert.equal(store.standings.personal(bryn, now).best.rank, 1);
  assert.equal(store.setDisqualified(tiedBryn, true), true);
  assert.equal(store.standings.personal(bryn, now).best, null);
  assert.equal(store.standings.personal(bryn, now).recent[0].status, 'disqualified');
  assert.equal(store.standings.publicBoard(now).rows[0].alias, 'Deep Delver');
  assert.equal(store.setDisqualified(earlyAda, false), true);
  assert.equal(store.standings.publicBoard(now).rows[0].alias, 'Dawn Blade');
  store.setAlias(ada, 'Bravo', 'bravo');
  const claimant = store.ensurePlayer(issuer, 'claimant');
  assert.equal(store.setAlias(claimant, 'DAWN BLADE', 'dawn blade', now), undefined);
  assert.equal(store.setAlias(ada, 'Dawn Blade', 'dawn blade', now).alias, 'Dawn Blade');
  assert.equal(store.setAlias(ada, 'Bravo', 'bravo', now).alias, 'Bravo');
  const worse = finish(ada, 300, 1, 1);
  assert.equal(store.standings.personal(ada, now).best.alias, 'Dawn Blade');
  assert.equal(store.standings.personal(ada, now).recent.find(row => row.runId === worse).alias, 'Bravo');
  assert.equal(store.standings.publicBoard(now).rows[0].alias, 'Dawn Blade');
  const newBest = finish(ada, 301, 3, 1);
  assert.equal(store.standings.publicBoard(now).rows[0].alias, 'Bravo');
  assert.ok(!store.standings.publicBoard(now).rows.some(row => row.alias === 'Dawn Blade'));
  assert.equal(store.setAlias(claimant, 'DAWN BLADE', 'dawn blade', now), undefined);
  assert.ok(store.setDisqualified(archivedAda, true));
  assert.equal(store.setAlias(claimant, 'DAWN BLADE', 'dawn blade', now).alias, 'DAWN BLADE');
  finish(claimant, 302, 2, 5);
  store.setDisqualified(newBest, true);
  assert.equal(store.standings.publicBoard(now).rows[0].alias, 'Dawn Blade');
  const sharedAlias = store.standings.publicBoard(now).rows.filter(row => row.alias.toLowerCase() === 'dawn blade');
  assert.deepEqual(sharedAlias.map(row => row.alias), ['Dawn Blade', 'DAWN BLADE']);
  assert.ok(sharedAlias.every(row => /^[a-f0-9]{8}$/.test(row.aliasTag)));
  assert.notEqual(sharedAlias[0].aliasTag, sharedAlias[1].aliasTag);
  assert.equal(store.setAlias(claimant, 'Dawn Blade', 'dawn blade', now).alias, 'Dawn Blade');
  assert.ok(store.deletePlayer(ada));
  assert.ok(store.standings.personal(ada, now).recent.every(finish => finish.alias === null));
  assert.equal(store.ensurePlayer(issuer, 'Dawn Blade'), undefined);
  assert.equal(store.getPlayer(issuer, 'Dawn Blade'), undefined);
  assert.equal(store.standings.publicBoard(now).rows[0].alias, 'Deep Delver');
  assert.ok(!store.standings.publicBoard(now).rows.some(row => row.alias === 'Dawn Blade'));
  assert.equal(store.standings.publicBoard(now).rows.find(row => row.alias === 'DAWN BLADE').aliasTag, undefined);
});

test('migration preserves deletion markers from schema 6', async t => {
  const files = await temporary(t);
  const filename = join(files.directory, 'deleted-profiles.sqlite');
  const issuer = 'https://deletion-migration.invalid';
  const subject = 'removed-profile';
  const digest = createHash('sha256').update(JSON.stringify([issuer, subject])).digest('hex');
  const sql = files.own(new DatabaseSync(filename));
  sql.exec('BEGIN');
  for (const migration of leaderboardMigrations.slice(0, 6)) sql.exec(migration);
  sql.exec('PRAGMA user_version = 6');
  sql.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at, deleted_at) VALUES (?, 'deleted', ?, 1, 2)")
    .run(randomUUID(), digest);
  sql.exec('COMMIT');
  files.close(sql);

  const upgraded = files.own(new LeaderboardStore(filename));
  try {
    assert.equal(upgraded.ensurePlayer(issuer, subject), undefined);
    assert.deepEqual(upgraded.playerDeletions().map(marker => ({ ...marker })), [{ digest, deletedAt: 2 }]);
  } finally { files.close(upgraded); }
});

test('restore reapplies deletions for identities created before and after the snapshot', async t => {
  const files = await temporary(t);
  const { directory } = files;
  const live = join(directory, 'live.sqlite');
  const snapshot = join(directory, 'restore.sqlite');
  const issuer = 'https://deletion-recovery.invalid';
  const store = files.own(new LeaderboardStore(live));
  const existing = store.ensurePlayer(issuer, 'before-snapshot');
  store.setAlias(existing, 'Dawn Blade', 'dawn blade');
  await command(process.execPath, [entry, 'backup', snapshot], { env: { LEADERBOARD_DB_PATH: live } });
  const addedLater = store.ensurePlayer(issuer, 'after-snapshot');
  const first = store.deletePlayer(existing);
  const second = store.deletePlayer(addedLater);
  files.close(store);

  const { stdout } = await command(process.execPath, [entry, 'moderate', 'export-deletions'],
    { env: { LEADERBOARD_DB_PATH: live } });
  assert.deepEqual(new Set(JSON.parse(stdout).map(marker => marker.digest)), new Set([first.digest, second.digest]));
  const restore = () => spawnSync(process.execPath, [entry, 'moderate', 'restore-deletions'], {
    env: { LEADERBOARD_DB_PATH: snapshot }, input: stdout, encoding: 'utf8',
  });
  for (let repeat = 0; repeat < 2; repeat++) {
    const result = restore();
    assert.equal(result.status, 0, result.stderr);
  }
  const recovered = files.own(new LeaderboardStore(snapshot));
  try {
    for (const subject of ['before-snapshot', 'after-snapshot']) {
      assert.equal(recovered.getPlayer(issuer, subject), undefined);
      assert.equal(recovered.ensurePlayer(issuer, subject), undefined);
    }
    const eligible = recovered.ensurePlayer(issuer, 'another-profile');
    assert.equal(recovered.setAlias(eligible, 'Dawn Blade', 'dawn blade').alias, 'Dawn Blade');
  } finally { files.close(recovered); }
});

async function startIdentityProvider(files, tls) {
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
  files.defer(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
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

// Windows child.kill forcibly terminates Node. Relay a shutdown request to
// the same SIGTERM handler in the child so both platforms must exit cleanly.
function startService(command, env, stderr) {
  const windows = process.platform === 'win32';
  const relay = "process.once('message', () => process.emit('SIGTERM')); process.channel.unref();";
  const args = windows ? ['--import', 'data:text/javascript,' + encodeURIComponent(relay)] : [];
  const stdio = ['ignore', 'pipe', stderr];
  if (windows) stdio.push('ipc');
  const child = spawn(process.execPath, [...args, entry, command], { env, stdio });
  let diagnostics = '';
  child.stderr?.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
  const exited = once(child, 'exit');
  // Both services announce startup on stdout. In particular the queue worker
  // installs SIGTERM before that first write, after asynchronous setup.
  const started = once(child.stdout, 'data');
  let stopping;
  const stop = () => stopping ??= (async () => {
    await Promise.race([started, exited]);
    if (child.exitCode === null && child.signalCode === null) {
      if (windows) child.send('stop');
      else child.kill('SIGTERM');
    }
    const [code, signal] = await exited;
    assert.equal(code, 0, diagnostics || signal || undefined);
  })();
  return { child, exited, stop, diagnostics: () => diagnostics };
}

async function startApi(files, environment) {
  const { child, exited, stop, diagnostics } = startService('api', environment, 'pipe');
  files.defer(stop);
  let stdout = '';
  const port = await Promise.race([
    new Promise(resolve => child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk;
      const match = /listening on port (\d+)/.exec(stdout);
      if (match) resolve(match[1]);
    })),
    exited.then(() => { throw new Error(`API exited during startup: ${diagnostics()}`); }),
  ]);
  return {
    origin: `http://127.0.0.1:${port}`,
    fetch: (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init),
    stop,
  };
}

test('an immediate teardown waits for the replay queue worker to handle shutdown', async t => {
  const files = await temporary(t);
  const token = join(files.directory, 'worker.token');
  const key = join(files.directory, 'checkpoint.key');
  await writeFile(token, randomBytes(32).toString('base64url'), { mode: 0o600 });
  await writeFile(key, randomBytes(32), { mode: 0o600 });
  const api = await startApi(files, {
    LEADERBOARD_DB_PATH: join(files.directory, 'early-stop.sqlite'),
    LEADERBOARD_HOST: '127.0.0.1', LEADERBOARD_PORT: '0', LEADERBOARD_WORKER_TOKEN_FILE: token,
  });
  const { child, stop } = startService('replay-queue-worker', {
    LEADERBOARD_WORKER_API_URL: api.origin, LEADERBOARD_WORKER_TOKEN_FILE: token,
    LEADERBOARD_CHECKPOINT_KEY_FILE: key,
  }, 'pipe');
  files.defer(stop);
  // A lost shutdown message must fail this test instead of hanging its after hook.
  const guard = setTimeout(() => child.kill('SIGKILL'), 10_000);
  try { await stop(); } finally { clearTimeout(guard); }
});

test('worker completion applies the attempt’s pinned battle-win limit', async t => {
  const files = await temporary(t);
  const { directory } = files;
  const filename = join(directory, 'limits.sqlite');
  const workerSecret = randomBytes(32).toString('base64url');
  const tokenFile = join(directory, 'worker.token');
  await writeFile(tokenFile, workerSecret, { mode: 0o600 });
  const store = files.own(new LeaderboardStore(filename));
  const now = Date.now();
  const rollover = now - 1000;
  store.publishRuleset({ ...rankedDungeonV1, opensAt: 0, closesAt: rollover, finishBy: now + 60_000 });
  store.publishRuleset({ ...rankedDungeonV2, opensAt: rollover, closesAt: now + 30_000, finishBy: now + 60_000 });
  const player = store.ensurePlayer('https://issuer.invalid', 'score-limits');
  const api = await startApi(files, { LEADERBOARD_DB_PATH: filename, LEADERBOARD_HOST: '127.0.0.1',
    LEADERBOARD_PORT: '0', LEADERBOARD_WORKER_TOKEN_FILE: tokenFile });

  for (const [pin, createdAt, rejectedWins, acceptedWins] of [
    [rankedDungeonV1, rollover - 1, 97, 96],
    [rankedDungeonV2, rollover, 129, 97],
    [rankedDungeonV2, rollover, 129, 128],
  ]) {
    const attempt = store.startAttempt(player, randomUUID(), () => createdAt);
    assert.equal(attempt.rulesetId, pin.id);
    assert.equal(store.finishes.enqueue(player, attempt.runId, 'score-limit-fixture').status, 'pending');
    const { runId, leaseId, revision } = store.finishes.claim();
    assert.equal(runId, attempt.runId);
    const complete = async battlesWon => {
      const response = await api.fetch('/internal/replay/complete', {
        method: 'POST', headers: { Authorization: 'Bearer ' + workerSecret, 'Content-Type': 'application/json' },
        body: JSON.stringify({ lease: { runId, leaseId, revision }, output: {
          status: 'verified', score: { floorsCleared: 31, battlesWon }, stateHash: 'sha256:' + 'a'.repeat(64),
        } }),
      });
      return [response.status, await response.json()];
    };
    assert.deepEqual(await complete(rejectedWins), [400, { error: 'invalidBody' }]);
    assert.equal(store.finishes.receipt(player, runId).status, 'pending');
    assert.deepEqual(await complete(acceptedWins), [200, { status: 'committed' }]);
    assert.equal(store.finishes.receipt(player, runId).status, 'verified');
  }
});

test('historical restore preserves revocations and deletions while requiring fresh access tokens', async t => {
  const files = await temporary(t);
  const { directory } = files;
  const live = join(directory, 'live.sqlite');
  const snapshot = join(directory, 'restore.sqlite');
  const certPath = join(directory, 'provider.pem');
  const keyPath = join(directory, 'provider.key');
  await command('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyPath, '-out', certPath]);
  const provider = await startIdentityProvider(files, { key: await readFile(keyPath), cert: await readFile(certPath) });
  const retainedSubject = randomUUID();
  const deletedSubject = randomUUID();
  provider.addUser(retainedSubject, 'retained@example.invalid');
  provider.addUser(deletedSubject, 'deleted@example.invalid');
  const cutoff = Math.floor(Date.now() / 1000) - 30;
  const signedOutSession = randomUUID();
  const old = provider.token(retainedSubject, { session_id: signedOutSession, iat: cutoff - 1 });
  const deleted = provider.token(deletedSubject, { iat: cutoff - 1 });
  const env = { ...provider.env, LEADERBOARD_DB_PATH: live, LEADERBOARD_HOST: '127.0.0.1',
    LEADERBOARD_PORT: '0', NODE_EXTRA_CA_CERTS: certPath };
  const source = await startApi(files, env);
  const session = '/leaderboard/account/session';
  const profile = '/leaderboard/account/profile';
  const request = (api, path, method, token) => api.fetch(path, {
    method, headers: { Authorization: `Bearer ${token}` },
  });

  const retained = await request(source, session, 'POST', old);
  assert.equal(retained.status, 200);
  const originalProfile = await retained.json();
  assert.equal((await request(source, session, 'POST', deleted)).status, 200);
  await command(process.execPath, [entry, 'backup', snapshot], { env });
  assert.equal((await request(source, session, 'DELETE', old)).status, 204);
  assert.equal((await request(source, profile, 'GET', old)).status, 401);
  assert.equal((await request(source, profile, 'DELETE', deleted)).status, 204);

  const restoreEnv = { ...env, LEADERBOARD_DB_PATH: snapshot,
    LEADERBOARD_SESSION_ISSUED_AFTER: new Date(cutoff * 1000).toISOString().replace('.000Z', 'Z') };
  for (const records of ['deletions', 'session-revocations']) {
    const { stdout } = await command(process.execPath, [entry, 'moderate', `export-${records}`], { env });
    const restoredMarkers = spawnSync(process.execPath, [entry, 'moderate', `restore-${records}`], {
      env: restoreEnv, input: stdout, encoding: 'utf8',
    });
    assert.equal(restoredMarkers.status, 0, restoredMarkers.stderr);
  }
  const { stdout: recoveredRevocations } = await command(
    process.execPath, [entry, 'moderate', 'export-session-revocations'], { env: restoreEnv },
  );
  assert.deepEqual(JSON.parse(recoveredRevocations), [{ issuer: provider.issuer, sessionId: signedOutSession }]);
  const recovered = await startApi(files, restoreEnv);

  assert.equal((await request(recovered, session, 'POST', old)).status, 401);
  assert.equal((await request(recovered, session, 'POST', provider.token(retainedSubject, { iat: cutoff }))).status, 401);
  assert.equal((await request(recovered, session, 'POST', provider.token(retainedSubject))).status, 401);
  const fresh = await request(recovered, session, 'POST', provider.token(retainedSubject, { iat: cutoff + 1 }));
  assert.equal(fresh.status, 200);
  assert.deepEqual(await fresh.json(), originalProfile);
  const stillDeleted = await request(recovered, session, 'POST', provider.token(deletedSubject, { iat: cutoff + 1 }));
  assert.equal(stillDeleted.status, 410);
  assert.deepEqual(await stillDeleted.json(), { error: 'accountDeleted' });
});

test('API stays online during backup and returns identical rows and identities after isolated restore and restart', { timeout: 30_000 }, async t => {
  const files = await temporary(t);
  const { directory } = files;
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
  const api = await startApi(files, env);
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
  const restored = await startApi(files, restoreEnv);
  const checkRestore = async server => {
    assert.deepEqual(await read(server, collector), counts);
    for (const attempt of attempts) {
      assert.deepEqual(await read(server, attemptPath(attempt.playerId, attempt.runId)), attempt);
    }
  };
  await checkRestore(restored);
  await restored.stop();
  const restarted = await startApi(files, { ...env, LEADERBOARD_DB_PATH: fresh });
  await checkRestore(restarted);

  const production = await startApi(files, { ...env, LEADERBOARD_DB_PATH: join(directory, 'empty-production.sqlite'),
    LEADERBOARD_MODE: 'production', LEADERBOARD_STAGING_TOKEN_FILE: '',
    LEADERBOARD_BOARD_OPENS_AT: '', LEADERBOARD_BOARD_CLOSES_AT: '', LEADERBOARD_BOARD_FINISH_BY: '' });
  assert.equal((await production.fetch(health)).status, 200);
  assert.equal((await production.fetch(collector, { headers })).status, 404);
  assert.equal((await production.fetch('/leaderboard/account/session', { method: 'POST', headers })).status, 404);
});

test('account API verifies provider sessions, arbitrates aliases and scopes private attempts to the session', { timeout: 30_000 }, async t => {
  const files = await temporary(t);
  const { directory } = files;
  const keyPath = join(directory, 'provider.key');
  const certPath = join(directory, 'provider.pem');
  await command('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyPath, '-out', certPath]);
  const tls = { key: await readFile(keyPath), cert: await readFile(certPath) };
  const provider = await startIdentityProvider(files, tls);
  const otherProvider = await startIdentityProvider(files, tls);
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
    LEADERBOARD_ALLOWED_ORIGINS: origin, NODE_EXTRA_CA_CERTS: certPath, LEADERBOARD_ADMISSIONS: 'open' };
  const launch = async identityProvider => {
    const api = await startApi(files, { ...env, ...identityProvider.env });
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

  const store = files.own(new LeaderboardStore(filename));
  assert.equal(store.counts().profiles, 3);
  store.publishRuleset({ ...rankedDungeonV1, id: 'expired-fixture', opensAt: 100, closesAt: 200, finishBy: 250 });
  const firstRun = store.startAttempt(firstProfile.id, 'same-device-key', () => 123);
  const secondRun = store.startAttempt(secondProfile.id, 'same-device-key', () => 123);
  files.close(store);
  const sql = files.own(new DatabaseSync(filename));
  try {
    assert.throws(() => sql.prepare('UPDATE player_profiles SET alias = ?, alias_key = ? WHERE id = ?')
      .run('DAWN BLADE', 'dawn blade', otherIssuerProfile.id), /UNIQUE/);
  } finally {
    files.close(sql);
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
  const recover = (api, token, startKey) => request(api, collection + '/recover', token, 'POST', jsonHeaders, JSON.stringify({ startKey }));
  assert.deepEqual(await json(await start(restarted, firstOtherBrowser, 'ranked-start'), 409), { error: 'noOpenRuleset' });
  const currentBoard = { ...rankedDungeonV1, opensAt: Date.now() - 1000, closesAt: Date.now() + 60_000, finishBy: Date.now() + 120_000 };
  const publisher = files.own(new LeaderboardStore(filename));
  publisher.publishRuleset(currentBoard);
  files.close(publisher);
  assert.deepEqual(await json(await start(restarted, firstOtherBrowser, 'same-device-key'), 409), { error: 'attemptExpired' });
  assert.deepEqual(await json(await recover(restarted, firstOtherBrowser, 'same-device-key'), 409), { error: 'attemptExpired' });
  assert.deepEqual(await json(await recover(restarted, firstOtherBrowser, 'ranked-start'), 404), { error: 'rankedStartNotFound' });
  assert.deepEqual(await json(await recover(restarted, first, 'ranked-start'), 401), { error: 'authenticationRequired' });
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
  assert.deepEqual(await json(await recover(restarted, firstOtherBrowser, 'ranked-start')), ranked);
  assert.deepEqual(await json(await recover(restarted, second, 'ranked-start'), 404), { error: 'rankedStartNotFound' });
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
  const files = await temporary(t);
  const { directory } = files;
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

for (const [pin, fixtureName] of [
  [rankedDungeonV1, 'ranked-dungeon-v1'],
  [rankedDungeonV2, 'ranked-dungeon-v2-vault'],
  [rankedDungeonV3, 'ranked-dungeon-v3-crafting'],
  [playerFeatPins, 'ranked-dungeon-v2-vault'],
]) {
  test(`durable finish queue commits ${pin.id} results during gate changes and preserves them through restore`,
    { timeout: 65_000 }, t => verifyDurableFinishes(t, pin, fixtureName));
}

async function verifyDurableFinishes(t, pin, fixtureName) {
  const files = await temporary(t);
  const { directory } = files;
  const filename = join(directory, 'finishes.sqlite');
  const keyPath = join(directory, 'provider.key');
  const certPath = join(directory, 'provider.pem');
  await command('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyPath, '-out', certPath]);
  const provider = await startIdentityProvider(files, { key: await readFile(keyPath), cert: await readFile(certPath) });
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
    NODE_EXTRA_CA_CERTS: certPath, LEADERBOARD_WORKER_TOKEN_FILE: tokenFile,
    LEADERBOARD_MODE: 'staging', LEADERBOARD_STAGING_TOKEN_FILE: tokenFile };
  const launch = overrides => startApi(files, { ...env, ...overrides });
  const fixture = JSON.parse(await readFile(new URL(`../fixtures/replays/${fixtureName}.json`, import.meta.url), 'utf8'));
  const { expected, ...input } = fixture;
  if (pin === playerFeatPins) {
    input.rulesetId = pin.id;
    input.version = pin.replayVersion;
    input.versions = { ...input.versions, mechanics: pin.mechanicsVersion, progression: pin.progressionVersion };
    input.inputs.splice(6, 0, { type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:frost-snare' });
    input.inputs.splice(2, 0, { type: 'feat', heroId: 'fighter', earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' });
  }
  const runId = randomUUID(), inFlight = randomUUID(), abandoned = randomUUID(), replaced = randomUUID(), invalid = randomUUID();
  const now = Date.now();
  const store = files.own(new LeaderboardStore(filename));
  const player = store.ensurePlayer(provider.issuer, subject);
  const bystander = store.ensurePlayer(provider.issuer, other);
  store.setAlias(player, 'Dawn Blade', 'dawn blade');
  store.setAlias(bystander, 'Dusk Blade', 'dusk blade');
  store.publishRuleset({ ...rankedDungeonV1, id: pin === rankedDungeonV1 ? 'previous-board' : rankedDungeonV1.id, opensAt: now - 30_000, closesAt: Math.floor((now - 1000) / 1000) * 1000, finishBy: now });
  const utc = time => new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const boardEnv = { ...env, LEADERBOARD_BOARD_RULESET: pin.id,
    LEADERBOARD_BOARD_OPENS_AT: utc(now - 1000), LEADERBOARD_BOARD_CLOSES_AT: utc(now + 120_000),
    LEADERBOARD_BOARD_FINISH_BY: utc(now + 180_000) };
  store.publishRuleset({ ...rankedDungeonV1, id: 'future-board', opensAt: now + 120_000, closesAt: now + 240_000, finishBy: now + 300_000 });
  files.close(store);
  await command(process.execPath, [entry, 'migrate'], { env: boardEnv });
  const sql = files.own(new DatabaseSync(filename));
  for (const id of [runId, abandoned, replaced, invalid]) {
    sql.prepare(`INSERT INTO ranked_attempts VALUES (?, ?, ?, ?, ?, 'open', ?, 'Dawn Blade')`).run(id, player, id, input.rulesetId, input.seed, now);
  }
  let api = await launch({ LEADERBOARD_ADMISSIONS: 'pilot', LEADERBOARD_PILOT_PLAYER_IDS: player });
  sql.prepare(`INSERT INTO ranked_attempts VALUES (?, ?, ?, ?, ?, 'open', ?, 'Dusk Blade')`)
    .run(inFlight, bystander, inFlight, input.rulesetId, input.seed, now);
  const replayFor = id => JSON.stringify(input).replaceAll(input.runId, id);
  const body = replayFor(runId);
  const publicPath = '/leaderboard/standings';
  const ownedPath = '/leaderboard/account/records';
  const admissionPath = '/leaderboard/account/attempts';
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

  const start = (key, token) => request(admissionPath, 'POST', token, JSON.stringify({ startKey: key }));
  const otherToken = provider.token(other);
  assert.deepEqual(await read(await api.fetch(publicPath), 503), { error: 'publicLeaderboardClosed' });
  const admitted = await read(await start('pilot-key'), 200);
  assert.equal(admitted.playerId, player);
  assert.equal(admitted.rulesetId, pin.id);
  assert.equal(admitted.ruleset.encounterPolicy, pin.encounterPolicy);
  assert.equal(admitted.ruleset.materialLoot, pin.materialLoot);
  assert.equal(admitted.ruleset.gathering, pin.gathering);
  assert.deepEqual(await read(await start('pilot-key', otherToken), 409), { error: 'admissionsClosed' });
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
  api = await launch({ LEADERBOARD_PUBLIC_READS: 'on', LEADERBOARD_ADMISSIONS: 'closed' });
  assert.deepEqual(await read(await start('pilot-key'), 200), admitted);
  assert.deepEqual(await read(await request(admissionPath + '/recover', 'POST', undefined,
    JSON.stringify({ startKey: 'pilot-key' })), 200), admitted);
  assert.deepEqual(await read(await start('new-key'), 409), { error: 'admissionsClosed' });
  const publicEmpty = await read(await api.fetch(publicPath), 200);
  const previousBoardId = pin === rankedDungeonV1 ? 'previous-board' : rankedDungeonV1.id;
  assert.deepEqual(publicEmpty, {
    rulesets: [pin.id, previousBoardId],
    ruleset: { id: pin.id, scoringVersion: pin.scoringVersion }, rows: [],
  });
  const previous = await read(await api.fetch(publicPath + '?ruleset=' + previousBoardId), 200);
  assert.equal(previous.ruleset.id, previousBoardId);
  assert.deepEqual(await read(await api.fetch(publicPath + '?ruleset=future-board'), 404), { error: 'rulesetNotFound' });
  assert.deepEqual((await read(await request(ownedPath, 'GET'), 200)).recent.map(item => item.status), ['pending']);
  assert.deepEqual((await read(await request(ownedPath, 'GET', otherToken), 200)).recent, []);
  const metricsPath = '/internal/staging/pilot';
  assert.equal((await api.fetch(metricsPath)).status, 404);
  const waiting = await read(await request(metricsPath, 'GET', workerSecret), 200);
  assert.equal(waiting.pending, 1);
  assert.ok(waiting.oldestQueuedMs >= 0);
  assert.equal(waiting.admissions.admissionsClosed, 1);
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
  const { child: worker, stop } = startService('replay-queue-worker', {
    LEADERBOARD_WORKER_API_URL: api.origin, LEADERBOARD_WORKER_TOKEN_FILE: tokenFile,
    LEADERBOARD_CHECKPOINT_KEY_FILE: checkpointKey, LEADERBOARD_LOG_VERIFIER_METRICS: '1',
  }, 'inherit');
  files.defer(stop);
  const slices = [];
  let workerLog = '';
  worker.stdout.setEncoding('utf8').on('data', chunk => {
    workerLog += chunk;
    const lines = workerLog.split('\n');
    workerLog = lines.pop();
    for (const line of lines) if (line.startsWith('{')) slices.push(JSON.parse(line));
  });
  const waitForReceipt = async (id, expectedStatus, token = ownerToken) => {
    for (let poll = 0; poll < 200; poll++) {
      const receipt = await read(await status(id, token), 200);
      if (receipt.status !== 'pending') {
        assert.equal(receipt.status, expectedStatus, JSON.stringify(receipt));
        return receipt;
      }
      await delay(100);
    }
    assert.fail(`Timed out waiting for ${expectedStatus}`);
  };
  const reads = [];
  const readFailures = [];
  const whileWorking = setInterval(async () => {
    const start = performance.now();
    try {
      await read(await api.fetch(publicPath), 200);
      reads.push(performance.now() - start);
    } catch (error) { readFailures.push(error); }
  }, 40);
  let verified, rejected, tied;
  try {
    verified = await waitForReceipt(runId, 'verified');
    rejected = await waitForReceipt(invalid, 'rejected');
    assert.equal((await submit(inFlight, replayFor(inFlight), otherToken)).status, 202);
    tied = await waitForReceipt(inFlight, 'verified', otherToken);
  } finally {
    clearInterval(whileWorking);
  }
  assert.ok(reads.length > 0 && slices.some(slice => slice.status === 'complete'));
  assert.deepEqual(readFailures, []);
  assert.ok(slices.every(slice => slice.cpuMs >= 0 && slice.wallMs >= 0 && slice.peakRssKiB > 0));
  assert.equal(rejected.reason, 'missingInput');
  assert.deepEqual(await read(await submit(invalid, illegal), 200), rejected);
  assert.deepEqual(await read(await submit(runId, body), 200), verified);
  assert.deepEqual(await read(await submit(runId, body + ' '), 409), { error: 'submissionConflict' });
  assert.equal((await status(runId, provider.token(other))).status, 404);
  const scores = sql.prepare(`SELECT run_id, player_id, ruleset_id, floors_cleared AS floorsCleared,
    battles_won AS battlesWon FROM ranked_results`).all().map(row => ({ ...row }));
  assert.deepEqual(new Map(scores.map(row => [row.run_id, row])), new Map([
    { run_id: runId, player_id: player, ruleset_id: input.rulesetId, ...expected.score },
    { run_id: inFlight, player_id: bystander, ruleset_id: input.rulesetId, ...expected.score },
  ].map(row => [row.run_id, row])));
  const board = await read(await api.fetch(publicPath), 200);
  assert.deepEqual(board.rows, [
    { rank: 1, alias: 'Dawn Blade', ...expected.score },
    { rank: 1, alias: 'Dusk Blade', ...expected.score },
  ]);
  assert.deepEqual(await read(await api.fetch(publicPath + '?ruleset=' + previousBoardId), 200), previous);
  const personal = await read(await request(ownedPath, 'GET'), 200);
  assert.deepEqual(personal.best, board.rows[0]);
  assert.deepEqual(personal.recent.find(finish => finish.runId === runId).score, expected.score);
  const otherPersonal = await read(await request(ownedPath, 'GET', otherToken), 200);
  assert.deepEqual(otherPersonal.best, board.rows[1]);
  assert.deepEqual(otherPersonal.recent.map(finish => finish.runId), [inFlight]);
  assert.equal((await api.fetch(ownedPath)).status, 401);
  const measurements = await read(await request(metricsPath, 'GET', workerSecret), 200);
  assert.ok(measurements.boardRead.count >= reads.length);
  assert.equal(measurements.pending, 0);
  assert.equal(measurements.oldestQueuedMs, null);
  assert.deepEqual(measurements.rejected, [{ reason: 'missingInput', count: 1 }]);
  assert.equal(measurements.verification.count, 2);
  assert.equal(measurements.sqliteBusy, 0);
  assert.ok(measurements.writeLock.count > 1);
  console.log(JSON.stringify({ localPilot: { boardSamples: reads.length,
    maxHttpReadMs: Math.ceil(Math.max(...reads)), api: measurements, workerSlices: slices } }));

  const snapshot = join(directory, 'off-host-export.sqlite');
  const recovered = join(directory, 'isolated-restore.sqlite');
  await command(process.execPath, [entry, 'backup', snapshot], { env });
  await copyFile(snapshot, recovered);
  const restore = await launch({ LEADERBOARD_DB_PATH: recovered, LEADERBOARD_PUBLIC_READS: 'on' });
  assert.deepEqual(await read(await restore.fetch(publicPath), 200), board);
  assert.deepEqual(await read(await restore.fetch(ownedPath, { headers: { Authorization: `Bearer ${ownerToken}` } }), 200), personal);
  assert.deepEqual(await read(await restore.fetch(ownedPath, { headers: { Authorization: `Bearer ${otherToken}` } }), 200), otherPersonal);
  for (const [receipt, token] of [[verified, ownerToken], [rejected, ownerToken], [tied, otherToken]]) {
    assert.deepEqual(await read(await restore.fetch(finishPath(receipt.runId),
      { headers: { Authorization: `Bearer ${token}` } }), 200), receipt);
  }
  await restore.stop();
  const moderationEnv = { ...env, LEADERBOARD_DB_PATH: recovered };
  await command(process.execPath, [entry, 'moderate', 'disqualify', runId], { env: moderationEnv });
  const disqualified = await launch({ ...moderationEnv, LEADERBOARD_PUBLIC_READS: 'on' });
  assert.deepEqual((await read(await disqualified.fetch(publicPath), 200)).rows, [board.rows[1]]);
  assert.equal((await read(await disqualified.fetch(ownedPath, { headers: { Authorization: `Bearer ${ownerToken}` } }), 200))
    .recent.find(finish => finish.runId === runId).status, 'disqualified');
  await disqualified.stop();
  await command(process.execPath, [entry, 'moderate', 'reinstate', runId], { env: moderationEnv });
  const reinstated = await launch({ ...moderationEnv, LEADERBOARD_PUBLIC_READS: 'on' });
  assert.deepEqual(await read(await reinstated.fetch(publicPath), 200), board);
  const restoredStore = files.own(new LeaderboardStore(recovered));
  const pendingRun = admitted.runId;
  const pending = restoredStore.finishes.enqueue(player, pendingRun, replayFor(pendingRun));
  assert.equal(pending.status, 'pending');
  const evidence = files.own(new DatabaseSync(recovered));
  evidence.prepare('UPDATE ranked_finish_jobs SET checkpoint = ? WHERE run_id = ?').run('saved checkpoint', pendingRun);
  const pendingEvidence = evidence.prepare('SELECT status, reason, replay, checkpoint FROM ranked_finish_jobs WHERE run_id = ?');
  assert.deepEqual({ ...pendingEvidence.get(pendingRun) }, {
    status: 'pending', reason: null, replay: replayFor(pendingRun), checkpoint: 'saved checkpoint',
  });
  assert.equal((await reinstated.fetch('/leaderboard/account/profile', {
    method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` },
  })).status, 204);
  assert.deepEqual((await read(await reinstated.fetch(publicPath), 200)).rows, [board.rows[1]]);
  const otherBrowser = { Authorization: `Bearer ${provider.token(subject)}` };
  assert.deepEqual(await read(await reinstated.fetch(ownedPath, { headers: otherBrowser }), 410), { error: 'accountDeleted' });
  assert.equal((await reinstated.fetch('/leaderboard/account/session', { method: 'POST', headers: otherBrowser })).status, 410);
  assert.equal((await reinstated.fetch(ownedPath, { headers: { Authorization: `Bearer ${otherToken}` } })).status, 200);
  assert.deepEqual({ ...pendingEvidence.get(pendingRun) }, {
    status: 'rejected', reason: 'attemptClosed', replay: null, checkpoint: null,
  });
  assert.throws(() => evidence.exec('DELETE FROM ranked_results'), /immutable/);
  assert.deepEqual({ ...evidence.prepare(`SELECT a.status AS attempt, j.replay, j.checkpoint FROM ranked_attempts a
    JOIN ranked_finish_jobs j USING(run_id) WHERE a.run_id = ?`).get(runId) }, { attempt: 'finished', replay: null, checkpoint: null });
}

test('retirement and evidence expiry discard pending work, including claimed revisions', async t => {
  const files = await temporary(t);
  const filename = join(files.directory, 'retirement.sqlite');
  const store = files.own(new LeaderboardStore(filename));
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
  const sql = files.own(new DatabaseSync(filename));
  try {
    assert.equal(sql.prepare('SELECT count(*) AS count FROM ranked_results').get().count, 0);
    assert.equal(sql.prepare('SELECT count(*) AS count FROM ranked_finish_jobs WHERE replay IS NOT NULL OR checkpoint IS NOT NULL').get().count, 0);
  } finally { files.close(sql); }
});

for (const boardId of [rankedDungeonV5.id, rankedDungeonV6.id])
test('only explicit private staging can issue ' + boardId + ' and it cannot displace the public season', async t => {
  const files = await temporary(t);
  const file = join(files.directory, 'private.sqlite');
  const env = { LEADERBOARD_DB_PATH: file, LEADERBOARD_MODE: 'staging', LEADERBOARD_PROFILE_SHOPS: 'on',
    LEADERBOARD_BOARD_RULESET: boardId, LEADERBOARD_BOARD_OPENS_AT: '2026-06-01T00:00:00Z',
    LEADERBOARD_BOARD_CLOSES_AT: '2026-06-02T00:00:00Z', LEADERBOARD_BOARD_FINISH_BY: '2026-06-03T00:00:00Z' };
  const configure = overrides => command(process.execPath, [entry, 'migrate'], { env: { ...env, ...overrides } });
  await assert.rejects(configure({ LEADERBOARD_MODE: 'production' }), /explicit staging/);
  await assert.rejects(configure({ LEADERBOARD_PROFILE_SHOPS: 'off' }), /Unknown LEADERBOARD_BOARD_RULESET/);
  await assert.rejects(configure({ LEADERBOARD_ADMISSIONS: 'open' }), /private admissions/);
  await assert.rejects(configure({ LEADERBOARD_PUBLIC_READS: 'on' }), /disabled public reads/);
  const previous = files.own(new LeaderboardStore(file));
  try { previous.publishRuleset({ ...rankedDungeonV1, opensAt: 100, closesAt: 2000, finishBy: 3000 }); }
  finally { files.close(previous); }
  await assert.rejects(configure({ LEADERBOARD_BOARD_SUCCESSOR_OF: rankedDungeonV1.id,
    LEADERBOARD_BOARD_OPENS_AT: '1970-01-01T00:00:01Z' }), /cannot replace a public season/);
  const resumed = files.own(new LeaderboardStore(file));
  try {
    const owner = resumed.ensurePlayer('issuer', 'ordinary');
    assert.equal(resumed.startAttempt(owner, 'after-restart', () => 1500).rulesetId, rankedDungeonV1.id);
  } finally { files.close(resumed); }
  await configure({ LEADERBOARD_ADMISSIONS: 'closed' });
  const now = Date.parse(env.LEADERBOARD_BOARD_OPENS_AT) + 1000;
  const board = files.own(new LeaderboardStore(file));
  try {
    assert.equal(board.standings.publicBoard(now).ruleset.id, rankedDungeonV1.id);
    assert.equal(board.standings.publicBoard(now, env.LEADERBOARD_BOARD_RULESET).ruleset, null);
    const owner = board.ensurePlayer('issuer', 'player');
    assert.equal(board.startAttempt(owner, 'disabled', () => now), undefined);
  } finally { files.close(board); }
});

test('bundled trade worker verifies the private prefix outside the API with bounded concurrency', async () => {
  const verify = createTradeDispatch(join(process.cwd(), 'dist-leaderboard', 'trade-proof.mjs'));
  const owner = 'private-test', shopOpening = { materials: [{ materialId: 'material:arcane-dust', quantity: 2 }] };
  const attempt = { playerId: owner, runId: 'trade-worker', seed: 7, rulesetId: 'ranked-dungeon-v4', status: 'open', shopOpening };
  const text = JSON.stringify({ version: 4, runId: attempt.runId, seed: 7, rulesetId: attempt.rulesetId,
    encounterPolicy: rankedDungeonV3.encounterPolicy, versions: { content: rankedDungeonV3.contentVersion, rules: rankedDungeonV3.rulesVersion,
      rng: rankedDungeonV3.rngVersion }, shopOpening, inputs: [{ type: 'walk', cells: [62] },
      { type: 'trade', quote: { side: 'sell', materialId: 'material:arcane-dust', owned: 2, revision: 0 } }] });
  const started = verify(text, attempt, owner, async () => true);
  await assert.rejects(verify(text, attempt, owner, async () => true), /busy/);
  const result = await started;
  assert.deepEqual(result.after.wallet, { silver: 4, revision: 1 });
  assert.equal(await verify(text, attempt, 'other', async () => true), null);
  assert.equal(await verify(text, attempt, owner, async () => false), null);
  const hung = createTradeDispatch(join(process.cwd(), 'dist-leaderboard', 'trade-proof.mjs'), 1);
  await assert.rejects(hung(text, attempt, owner, async () => true), /timed out/);
  // The slot is free again: a second try reaches its own time limit instead of finding the verifier busy.
  await assert.rejects(hung(text, attempt, owner, async () => true), /timed out/);
});

test('profile shops start only in staging', async t => {
  const files = await temporary(t);
  const { directory } = files;
  const key = join(directory, 'token'), path = join(directory, 'board.sqlite');
  await writeFile(key, 'leaderboard-isolated-test-token-000', { mode: 0o600 });
  const env = { ...process.env, LEADERBOARD_DB_PATH: path, LEADERBOARD_HOST: '127.0.0.1', LEADERBOARD_PORT: '0',
    LEADERBOARD_STAGING_TOKEN_FILE: key, LEADERBOARD_PROFILE_SHOPS: 'on' };
  for (const LEADERBOARD_MODE of ['production', undefined]) {
    const refused = spawnSync(process.execPath, [entry, 'api'], { env: { ...env, LEADERBOARD_MODE }, encoding: 'utf8', timeout: 20_000 });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /Profile shops require explicit staging mode/);
  }
  const api = await startApi(files, { ...env, LEADERBOARD_MODE: 'staging' });
  assert.equal((await api.fetch('/leaderboard/healthz')).status, 200);
  const db = files.own(new DatabaseSync(path, { readOnly: true }));
  try { assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'ranked_shop_journals'").get()); }
  finally { files.close(db); }
});
