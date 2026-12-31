import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { isDungeonStandings, isPersonalDungeonRecords } from '../../src/domain/rankedDungeonStandings.ts';
import { canFinish, resolveStart } from './admission.mjs';
import { getAttempt, getAttemptByStartKey, receipt, startAttempt } from './issuance.mjs';
import { isRankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission.ts';
import { rankedDungeonV1, rankedDungeonV2, rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions.ts';
import { normalizeAlias } from '../../src/server/leaderboard/alias.ts';
import { deleteProfile, ensureProfile, profileState, retireAttempt, setAlias } from './lifecycle.mjs';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';
import { readProfile, readRecords } from './personal.mjs';

const local = createRequire(join(process.env.MF_ROOT, 'package.json'));
const { Miniflare } = local('miniflare');
const { build } = local('esbuild');
const origin = 'https://game.invalid';
const path = '/leaderboard/standings';

test('D1 matches Node public HTTP and internal profile and attempt lifecycles and personal reads', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'standings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const api = join(dir, 'api.mjs');
  const worker = join(dir, 'worker.mjs');
  const bundle = { bundle: true, format: 'esm', absWorkingDir: import.meta.dirname };
  await build({ ...bundle, entryPoints: ['../../src/server/leaderboard/api.ts'], platform: 'node',
    define: { __BATTLE_IMAGE_URLS__: '{}' }, outfile: api });
  await build({ ...bundle, entryPoints: ['worker.mjs'], platform: 'browser', outfile: worker });
  const { createLeaderboardApi } = await import(pathToFileURL(api));
  const file = join(dir, 'reference.sqlite');
  const store = new LeaderboardStore(file);
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); store.close(); });
  const options = { origins: new Set([origin]), publicReads: false };
  const server = createLeaderboardApi(store, options);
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
  for (const route of ['/leaderboard/healthz', '/leaderboard/account/session',
    '/leaderboard/account/profile', '/leaderboard/account/records', '/internal/replay/jobs']) {
    const response = await mf.dispatchFetch('https://api.invalid' + route);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'notFound' });
  }

  const unavailable = await mf.dispatchFetch('https://api.invalid' + path);
  assert.equal(unavailable.status, 500);
  assert.deepEqual(await unavailable.json(), { error: 'internalError' });
  const write = await mf.dispatchFetch('https://api.invalid/leaderboard/account/attempts', { method: 'POST' });
  assert.equal(write.status, 404);

  let d1 = await mf.getD1Database('DB');
  async function migrateD1(name) {
    const schema = await readFile(new URL(name, import.meta.url), 'utf8');
    // Split at line endings, preserving the inline semicolon in each trigger body.
    await d1.batch(schema.split(/;(?=\s*$)/m).filter(sql => sql.trim()).map(sql => d1.prepare(sql)));
  }
  await migrateD1('./0001-standings.sql');
  assert.deepEqual(await compare('', 200, 'GET', null), { rulesets: [], ruleset: null, rows: [] });

  // Seed equivalent fictional records directly, without adding fixture routes.
  async function board(id, opens, scoring = rankedDungeonV1.scoringVersion) {
    db.prepare(`INSERT INTO rulesets (id, opens_at, scoring_version, closes_at, finish_by,
      encounter_policy, replay_version, rules_version, rng_version, content_version)
      VALUES (?, ?, ?, ?, ?, 'fictional', 1, 1, 1, 'fictional')`).run(id, opens, scoring, opens + 10, opens + 100);
    await d1.prepare('INSERT INTO rulesets (id, opens_at, scoring_version) VALUES (?, ?, ?)').bind(id, opens, scoring).run();
  }
  const runId = key => key.toString(16).padStart(36, '0');
  async function attempt(board, run, player, alias, status = 'open') {
    db.prepare("INSERT OR IGNORE INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fictional', ?, 0)")
      .run(player, player);
    db.prepare(`INSERT INTO ranked_attempts (run_id, player_id, ruleset_id, run_alias, start_key, seed, status, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, 0)`).run(run, player, board, alias, run, status);
    await d1.batch([
      d1.prepare('INSERT OR IGNORE INTO player_profiles (id) VALUES (?)').bind(player),
      d1.prepare('INSERT INTO ranked_attempts (run_id, player_id, ruleset_id, run_alias, status) VALUES (?, ?, ?, ?, ?)')
        .bind(run, player, board, alias, status),
    ]);
  }
  async function job(run, received, status, reason = null) {
    db.prepare(`INSERT INTO ranked_finish_jobs (run_id, digest, received_at, status, reason, replay)
      VALUES (?, 'fictional', ?, ?, ?, ?)`).run(run, received, status, reason, status === 'pending' ? '{}' : null);
    await d1.prepare('INSERT INTO ranked_finish_jobs VALUES (?, ?, ?, ?)').bind(run, received, status, reason).run();
  }
  async function result(board, key, player, alias, floors, battles, accepted) {
    const run = runId(key);
    await attempt(board, run, player, alias, 'finished');
    db.prepare("INSERT INTO ranked_results VALUES (?, ?, ?, ?, ?, ?, 'fictional')")
      .run(run, player, board, floors, battles, accepted);
    await d1.prepare('INSERT INTO ranked_results VALUES (?, ?, ?, ?)').bind(run, floors, battles, accepted).run();
    await job(run, accepted, 'verified');
  }

  // Compare after the Node handler's identity boundary. Missing/deleted profiles
  // have no records read. HTTP error selection stays with the future caller.
  async function personal(player, now = 200) {
    const trusted = { trustedPlayerId: player };
    const profile = store.getPlayer('fictional', player);
    assert.deepEqual(await readProfile(d1, trusted), profile ? { ...profile } : null);
    const records = await readRecords(d1, trusted, now);
    assert.deepEqual(records, profile ? store.standings.personal(profile.id, now) : null);
    if (profile) assert.ok(isPersonalDungeonRecords(records));
    return records;
  }
  db.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES ('one', 'fictional', 'one', 0)").run();
  await d1.prepare("INSERT INTO player_profiles (id) VALUES ('one')").run();
  await migrateD1('./0002-personal.sql');
  await personal('missing');
  assert.deepEqual(await personal('one'), { ruleset: null, best: null, recent: [] });
  await board('old', 10);
  await migrateD1('./0003-alias.sql');
  // A legacy read row alone cannot establish whether retirement is allowed.
  await d1.prepare("INSERT INTO ranked_attempts VALUES (?, 'one', 'old', 'Legacy')").bind(runId(0)).run();
  await migrateD1('./0004-attempts.sql');
  await migrateD1('./0005-issuance.sql');
  assert.equal(await getAttempt(d1, { trustedPlayerId: 'one' }, runId(0)), undefined);
  assert.equal(await canFinish(d1, { trustedPlayerId: 'one' }, runId(0), 1000), false);
  assert.equal(await retireAttempt(d1, { trustedPlayerId: 'one' }, runId(0), 'abandoned'), undefined);
  assert.deepEqual(await d1.prepare('SELECT status, run_alias FROM ranked_attempts').first(),
    { status: null, run_alias: 'Legacy' });
  await d1.prepare('DELETE FROM ranked_attempts WHERE run_id = ?').bind(runId(0)).run();
  await board('future', 8e15);
  await board('unsupported', 100, 'other');
  await compare('?ruleset=future', 404);
  await compare('?ruleset=unsupported', 404);
  await compare('?ruleset=missing', 404);
  assert.deepEqual((await compare()).rows, []);
  await result('old', 1, 'one', 'First', 1, 2, 12);
  await compare();
  const beforeOpening = await personal('one', 9);
  assert.equal(beforeOpening.ruleset, null);
  assert.equal(beforeOpening.recent.length, 1);
  await board('zeta', 50);
  assert.equal((await personal('one')).best, null);
  assert.equal((await compare()).ruleset.id, 'zeta');
  await board('current', 50);
  assert.deepEqual((await compare()).rulesets, ['current', 'zeta', 'old']);
  await compare('?ruleset=old');
  await compare('?ruleset=%7Aeta');
  await result('current', 9, 'one', 'Later', 4, 10, 54);
  await result('current', 12, 'one', 'Tied', 4, 10, 53);
  await result('current', 11, 'one', 'River', 4, 10, 53);
  await result('current', 10, 'two', 'Brook', 4, 10, 53);
  await result('current', 13, 'three', 'RIVER', 4, 9, 52);
  await result('current', 14, 'one', 'Delta', 5, 12, 55);
  await result('current', 15, 'four', null, 6, 14, 56);
  assert.deepEqual((await compare('?ruleset=current')).rows.map(r => r.alias), ['Delta', 'Brook', 'RIVER']);

  async function both(sql, ...args) {
    db.prepare(sql).run(...args);
    await d1.prepare(sql).bind(...args).run();
  }
  db.prepare("UPDATE player_profiles SET alias = 'Now', alias_key = 'now' WHERE id = 'one'").run();
  await d1.prepare("UPDATE player_profiles SET alias = 'Now' WHERE id = 'one'").run();
  const trusted = trustedPlayerId => ({ trustedPlayerId });
  async function rename(id, input, expected, now = 200) {
    const value = normalizeAlias(input);
    const reference = typeof value === 'string' ? value : store.setAlias(id, value.alias, value.key, now);
    const actual = await setAlias(d1, trusted(id), input, now);
    assert.deepEqual(actual, typeof reference === 'object' ? { ...reference } : reference ?? null);
    assert.deepEqual(actual, expected);
  }
  await rename('missing', 'Sun Bird', null);
  assert.equal(await profileState(d1, trusted('missing')), 'missing');
  // Use the reference's generated fictional ID as the already resolved D1 ID.
  assert.equal(store.getPlayer('fictional', 'new'), undefined);
  const id = store.ensurePlayer('fictional', 'new');
  const fresh = trusted(id);
  assert.equal(await profileState(d1, fresh), 'missing');
  async function repeatFirstUse() {
    assert.equal(store.ensurePlayer('fictional', 'new'), id);
    const expected = { ...store.getPlayer('fictional', 'new') };
    assert.deepEqual(await ensureProfile(d1, fresh), expected);
    assert.deepEqual(await profileState(d1, fresh), expected);
    assert.deepEqual(await readProfile(d1, fresh), expected);
  }
  await repeatFirstUse();
  await rename(id, '  Ｓun   Bird ', { id, alias: 'Sun Bird' });
  await rename(id, 'Sun Bird', { id, alias: 'Sun Bird' });
  await rename(id, 'SUN BIRD', { id, alias: 'SUN BIRD' });
  await rename(id, 'x', 'invalidAlias');
  await rename(id, 'Guest', 'reservedAlias');
  await rename(id, 'NOW', null);
  await rename(id, 'FIRST', null); // archived board
  await rename(id, 'dELTa', null);
  await repeatFirstUse();
  await rename('two', 'sun bird', null);
  await rename(id, 'Delta', { id, alias: 'Delta' }, 49);
  // The board opens with another player's Delta. The current owner can still recase it.
  await rename(id, 'DELTA', { id, alias: 'DELTA' });
  await rename(id, 'Later', { id, alias: 'Later' }); // not a public best
  await rename('one', 'Delta', { id: 'one', alias: 'Delta' });
  await rename('one', 'Now', { id: 'one', alias: 'Now' });
  assert.equal((await personal('one', 49)).best.alias, 'First');
  assert.equal((await personal('one', 50)).best.alias, 'Delta');
  assert.equal((await personal('four')).best, null);
  await both('INSERT INTO ranked_disqualifications VALUES (?, ?)', runId(14), 60);
  await rename(id, 'Delta', { id, alias: 'Delta' }); // disqualified
  assert.deepEqual(await ensureProfile(d1, trusted('one')), { id: 'one', alias: 'Now' });
  await rename('two', 'Sun Bird', { id: 'two', alias: 'Sun Bird' });
  const fallback = await compare();
  assert.deepEqual(fallback.rows.map(r => r.rank), [1, 1, 3]);
  assert.ok(fallback.rows[1].aliasTag && fallback.rows[2].aliasTag);
  const records = await personal('one');
  assert.equal(records.best.alias, 'River');
  assert.equal(records.recent[0].status, 'disqualified');
  assert.equal((await personal('three')).best.rank, 3);
  assert.equal(store.deletePlayer('missing'), undefined);
  assert.equal(await deleteProfile(d1, trusted('missing')), undefined);
  assert.equal(await profileState(d1, trusted('missing')), 'missing');

  await attempt('unsupported', runId(16), 'one', 'Waiting');
  await job(runId(16), 57, 'pending');
  await attempt('old', runId(17), 'one', 'Rejected', 'finished');
  await job(runId(17), 58, 'rejected', 'unsupportedVersion');
  await attempt('current', runId(18), 'two', 'Waiting Too');
  await job(runId(18), 59, 'pending');
  // Project only the fields present in this candidate. Compare retained
  // storage separately, including when the operation returns no attempt.
  async function retire(player, key, status, expected) {
    const run = runId(key);
    const node = store.retireAttempt(player, run, status);
    const actual = await retireAttempt(d1, trusted(player), run, status);
    assert.deepEqual(actual, node && {
      playerId: node.playerId, runId: node.runId, rulesetId: node.rulesetId, status: node.status,
    });
    assert.equal(actual?.status, expected);
    const sql = `SELECT a.status, a.run_alias, j.received_at, j.status AS job_status, j.reason
      FROM ranked_attempts a LEFT JOIN ranked_finish_jobs j USING (run_id) WHERE run_id = ?`;
    const row = await d1.prepare(sql).bind(run).first();
    assert.deepEqual(row, { ...db.prepare(sql).get(run) });
    assert.deepEqual(await receipt(d1, trusted(player), run), store.finishes.receipt(player, run));
  }
  await attempt('current', runId(19), 'two', 'Earlier');
  await attempt('old', runId(20), 'two', 'Archived');
  await job(runId(20), 60, 'pending');
  await personal('two');
  async function checkRetirement() {
    await retire('two', 19, 'abandoned', 'abandoned'); // no receipt
    await retire('two', 20, 'replaced', 'replaced');
    await retire('two', 20, 'abandoned', undefined);
    await retire('two', 10, 'replaced', undefined); // finished with a score
    const { recent } = await personal('two');
    assert.equal(recent.find(row => row.runId === runId(20)).reason, 'attemptClosed');
    assert.equal(recent.find(row => row.runId === runId(18)).status, 'pending');
    assert.ok(!recent.some(row => row.runId === runId(19)));
  }
  await checkRetirement();
  await checkRetirement();
  await retire('one', 17, 'abandoned', undefined); // prior rejection
  const otherRecords = await personal('two');
  const { deletedAt } = store.deletePlayer('one');
  assert.deepEqual(await deleteProfile(d1, trusted('one'), deletedAt), { deletedAt });

  async function checkDeletion() {
    // Hidden rows still need to match Node, including on archived boards.
    const sql = `SELECT p.alias, p.deleted_at, a.run_id, a.ruleset_id, a.run_alias, a.status AS attempt_status,
        j.received_at, j.status, j.reason, r.floors_cleared, r.battles_won,
        r.accepted_at, d.disqualified_at
      FROM player_profiles p JOIN ranked_attempts a ON a.player_id = p.id
      LEFT JOIN ranked_finish_jobs j ON j.run_id = a.run_id
      LEFT JOIN ranked_results r ON r.run_id = a.run_id
      LEFT JOIN ranked_disqualifications d ON d.run_id = a.run_id
      WHERE p.id = 'one' ORDER BY a.run_id`;
    const rows = (await d1.prepare(sql).all()).results;
    assert.deepEqual(rows, db.prepare(sql).all().map(row => ({ ...row })));
    assert.equal(rows.length, 7);
    assert.ok(rows.every(row => row.alias === null && row.run_alias === null));
    assert.equal(rows.find(row => row.run_id === runId(16)).attempt_status, 'abandoned');
    assert.equal(rows.find(row => row.run_id === runId(16)).reason, 'attemptClosed');
    assert.deepEqual((await personal('two')).recent, otherRecords.recent);
    assert.equal(store.deletePlayer('one').deletedAt, deletedAt);
    assert.deepEqual(await deleteProfile(d1, trusted('one'), deletedAt + 1), { deletedAt });
  }
  await checkDeletion();
  assert.equal(await profileState(d1, trusted('one')), 'deleted');
  assert.equal(await ensureProfile(d1, trusted('one')), 'deleted');
  await rename('one', 'Marsh', null);
  await rename(id, 'First', { id, alias: 'First' });
  assert.equal((await compare('?ruleset=old')).rows.length, 0);
  assert.equal((await compare()).rows[1].aliasTag, undefined);
  await personal('one');
  assert.equal((await personal('three')).best.rank, 2);
  await rename(id, 'NOW', { id, alias: 'NOW' }); // released profile claim

  for (let i = 0; i < 19; i++) {
    await result('current', 100 + i, 'player-' + i, i === 18 ? 'brook' : 'Player ' + i, 3, 8, 100 + i);
  }
  const limited = await compare('?limit=1');
  assert.equal(limited.rows.length, 20);
  assert.equal(limited.rows[0].aliasTag, undefined);
  assert.equal(limited.rows.at(-1).alias, 'Player 17');
  // Outside the public cutoff, with history spanning scoring versions.
  await result('current', 200, 'tail', 'Tail', 1, 1, 120);
  assert.equal((await personal('tail')).best.rank, 22);
  for (let i = 0; i < 11; i++) {
    const run = runId(201 + i);
    await attempt(i % 2 ? 'old' : 'unsupported', run, 'tail', null, i % 2 ? 'open' : 'finished');
    if (i % 2) await job(run, 130, 'pending');
    else await job(run, 130, 'rejected', 'unsupportedVersion');
  }
  const tail = await personal('tail');
  assert.equal(tail.recent.length, 10);
  assert.equal(tail.recent.at(-1).runId, runId(210));
  await rename(id, 'Tail', { id, alias: 'Tail' }); // outside public cutoff
  await rename(id, 'Player 17', null);
  assert.deepEqual(await personal('tail'), tail);
  await compare();
  const checkIssued = await issuanceParity({ d1, db, store, trusted, rename, job });
  await mf.dispose();
  mf = await runtime(true);
  d1 = await mf.getD1Database('DB');
  await checkIssued(d1);
  await repeatFirstUse();
  // Check persisted state before retries could repair a lost transition.
  const persisted = 'SELECT run_id, status FROM ranked_attempts WHERE player_id = ? ORDER BY run_id';
  assert.deepEqual((await d1.prepare(persisted).bind('two').all()).results,
    db.prepare(persisted).all('two').map(row => ({ ...row })));
  await personal('two');
  await checkRetirement();
  await rename('two', 'TAIL', null);
  await checkDeletion();
  assert.equal(await ensureProfile(d1, trusted('one')), 'deleted');
  assert.deepEqual(await personal('tail'), tail);
  await personal('one');
  await compare();
  await compare('?ruleset=old');
});

async function issuanceParity({ d1, db, store, trusted, rename, job }) {
  async function publish(pins, opensAt, closesAt, finishBy, predecessor) {
    store.publishRuleset({ ...pins, opensAt, closesAt, finishBy }, predecessor);
    await d1.prepare(`INSERT INTO rulesets (id, opens_at, closes_at, finish_by, encounter_policy,
      replay_version, rules_version, rng_version, content_version, scoring_version, material_loot, gathering)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(pins.id, opensAt, closesAt, finishBy,
        pins.encounterPolicy, pins.replayVersion, pins.rulesVersion, pins.rngVersion, pins.contentVersion,
        pins.scoringVersion, pins.materialLoot ?? null, pins.gathering ?? null).run();
    if (predecessor) await d1.prepare('INSERT INTO ranked_admission_rollovers VALUES (?, ?)')
      .bind(predecessor, pins.id).run();
  }
  await publish(rankedDungeonV2, 1000, 2000, 3000);
  await publish(rankedDungeonV3, 1500, 2500, 3500, rankedDungeonV2.id);

  const player = trusted('runner');
  const key = 'A-_0'.repeat(32);
  const options = { admit: true, now: 1500, generate: () => ({ runId: 'f'.repeat(36), seed: 0 }) };
  for (const id of ['runner', 'second']) {
    db.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fictional', ?, 0)").run(id, id);
    await ensureProfile(d1, trusted(id));
  }
  for (const id of ['missing', 'one', 'runner']) {
    const before = await profileState(d1, trusted(id));
    assert.equal(await startAttempt(d1, trusted(id), key, options), undefined);
    assert.deepEqual(await profileState(d1, trusted(id)), before);
  }
  for (const [id, error] of [['missing', 'notFound'], ['one', 'accountDeleted'], ['runner', 'aliasRequired']]) {
    assert.deepEqual(await resolveStart(d1, trusted(id), key, { clock: () => 1500 }), { error });
  }
  assert.deepEqual(await resolveStart(d1, player, key, { recover: true }), { error: 'rankedStartNotFound' });
  await rename('runner', 'Robin', { id: 'runner', alias: 'Robin' });
  await rename('second', 'Swift', { id: 'second', alias: 'Swift' });
  for (const invalid of ['', 'two words', key + 'x']) {
    assert.deepEqual(await resolveStart(d1, player, invalid), { error: 'invalidStartKey' });
    assert.throws(() => store.startAttempt('runner', invalid), /Invalid start request key/);
    await assert.rejects(startAttempt(d1, player, invalid, options), /Invalid start request key/);
  }
  for (const [now, admit] of [[999, true], [2500, true], [1500, false]]) {
    assert.equal(store.startAttempt('runner', key, () => now, admit), undefined);
    assert.equal(await startAttempt(d1, player, key, { ...options, now, admit }), undefined);
  }

  // Explicit error expectations follow the Node handler after profile resolution.
  // Use the actual SQLite store for selection, retention and finish eligibility.
  const members = new Set(['runner']);
  for (const [now, admissions, error] of [
    [1000, undefined, 'admissionsClosed'], [1500, 'closed', 'admissionsClosed'],
    [1500, new Set(['second']), 'admissionsClosed'],
    [999, 'open', 'noOpenRuleset'], [2500, members, 'noOpenRuleset'],
  ]) {
    assert.deepEqual(await resolveStart(d1, player, key, { admissions, clock: () => now }), { error });
    assert.equal(await getAttemptByStartKey(d1, player, key), undefined);
  }
  assert.deepEqual(await resolveStart(d1, player, key, {
    recover: true, admissions: 'open', clock: () => 1500,
  }), { error: 'rankedStartNotFound' });

  async function issue(id, request, now, admissions = 'open') {
    const expected = store.startAttempt(id, request, () => now);
    // Share only Node's random draws. All persisted fields are read back independently.
    const actual = await resolveStart(d1, trusted(id), request, {
      admissions, clock: () => now, generate: () => ({ runId: expected.runId, seed: expected.seed }),
    });
    assert.ok(isRankedDungeonAdmission(actual, id));
    assert.deepEqual(actual, expected);
    return actual;
  }
  const earlier = await issue('runner', 'early', 1000, members);
  assert.equal(earlier.rulesetId, rankedDungeonV2.id);
  assert.equal(earlier.ruleset.closesAt, 2000);
  assert.deepEqual(await startAttempt(d1, player, 'early', options), earlier);
  assert.equal((await issue('runner', 'last-before-rollover', 1499)).rulesetId, rankedDungeonV2.id);
  const issued = await issue('runner', key, 1500);
  assert.equal(issued.rulesetId, rankedDungeonV3.id);
  await issue('second', key, 2499);
  await rename('runner', 'Wren', { id: 'runner', alias: 'Wren' });
  assert.deepEqual(await startAttempt(d1, player, key, options), issued);
  assert.deepEqual(await startAttempt(d1, player, key, { admit: false }), issued);
  assert.deepEqual(await resolveStart(d1, player, 'early', { admissions: 'open', clock: () => 1500 }), earlier);
  // Rollover shortens enrollment only. A retry keeps the old alias snapshot,
  // pins and deadline even when the player leaves the enrollment set.
  for (const now of [999, 1000, 1499, 1500, 2000, 2500, 2999, 3000, 3001]) {
    const expected = store.canFinish('runner', earlier.runId, now);
    assert.equal(expected, now >= 1000 && now < 3000);
    assert.equal(await canFinish(d1, player, earlier.runId, now), expected);
  }
  for (const recover of [false, true]) {
    for (const now of [1500, 2999, 3000, 3001]) {
      const retained = store.startAttempt('runner', 'early', () => now, false);
      assert.deepEqual(await resolveStart(d1, player, 'early', {
        recover, admissions: new Set(['second']), clock: () => now,
      }), now < 3000 ? retained : { error: 'attemptExpired' });
    }
  }
  const run = issued.runId;
  assert.equal(await receipt(d1, player, run), undefined);
  for (const [sql, target] of [
    ['UPDATE ranked_attempts SET seed = 0 WHERE run_id = ?', run],
    ['UPDATE rulesets SET finish_by = 4000 WHERE id = ?', issued.rulesetId],
  ]) {
    assert.throws(() => db.prepare(sql).run(target), /immutable/);
    await assert.rejects(d1.prepare(sql).bind(target).run(), /immutable/);
  }
  for (const seed of [0, 2 ** 32 - 1]) {
    const boundary = await startAttempt(d1, trusted('second'), 'seed-' + seed, {
      ...options, generate: () => ({ runId: seed.toString(16).padStart(36, 'a'), seed }),
    });
    assert.equal(boundary.seed, seed);
    assert.ok(isRankedDungeonAdmission(boundary, 'second'));
  }
  await job(run, 1501, 'pending');
  assert.deepEqual(await receipt(d1, player, run), store.finishes.receipt('runner', run));
  const retired = store.retireAttempt('runner', run, 'replaced');
  assert.equal((await retireAttempt(d1, player, run, 'replaced')).status, retired.status);

  async function checkIssued(binding) {
    assert.deepEqual(await getAttempt(binding, player, earlier.runId), earlier);
    assert.equal(await canFinish(binding, player, run, 1600), store.canFinish('runner', run, 1600));
    assert.equal(await canFinish(binding, player, earlier.runId, 2999), true);
    assert.deepEqual(await resolveStart(binding, player, 'early', { clock: () => 3000 }), { error: 'attemptExpired' });
    assert.deepEqual(await resolveStart(binding, player, key, { clock: () => 4000 }), retired);
    assert.deepEqual(await getAttempt(binding, player, run), store.getAttempt('runner', run));
    assert.deepEqual(await getAttemptByStartKey(binding, player, key), store.getAttemptByStartKey('runner', key));
    assert.deepEqual(await startAttempt(binding, player, key, { ...options, now: 4000 }), retired);
    assert.deepEqual(await receipt(binding, player, run), store.finishes.receipt('runner', run));
    const sql = 'SELECT start_key, run_alias, seed, created_at FROM ranked_attempts WHERE player_id = ? ORDER BY start_key';
    assert.deepEqual((await binding.prepare(sql).bind('runner').all()).results,
      db.prepare(sql).all('runner').map(row => ({ ...row })));
  }
  await checkIssued(d1);
  return checkIssued;
}
