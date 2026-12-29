import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { rankedDungeonV1 as pins } from '../../src/domain/rankedDungeonVersions.ts';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';
import { enqueue, expire } from './finish.mjs';
import { getAttempt, receipt, startAttempt } from './issuance.mjs';
import { deleteProfile, ensureProfile, retireAttempt, setAlias } from './lifecycle.mjs';

const { Miniflare } = createRequire(join(process.env.MF_ROOT, 'package.json'))('miniflare');
const week = 7 * 24 * 60 * 60_000;

async function fixture(t, { deferFinish = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'finish-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'reference.sqlite');
  let store, sql, mf, db;
  async function close() {
    sql.close();
    store.close();
    await mf.dispose();
  }
  async function restart() {
    if (mf) await close();
    store = new LeaderboardStore(file);
    sql = new DatabaseSync(file);
    mf = new Miniflare({
      modules: true, script: 'export default {}', cf: false, compatibilityDate: '2026-07-01',
      outboundService: () => new Response(null, { status: 403 }),
      d1Databases: { DB: 'fictional' }, d1Persist: join(dir, 'd1'),
    });
    db = await mf.getD1Database('DB');
  }
  await restart();
  t.after(close);
  async function migrate(name) {
    const schema = await readFile(new URL('./' + name + '.sql', import.meta.url), 'utf8');
    await db.batch(schema.split(/;(?=\s*$)/m).filter(s => s.trim()).map(s => db.prepare(s)));
  }
  for (const name of ['0001-standings', '0002-personal', '0003-alias', '0004-attempts', '0005-issuance']) {
    await migrate(name);
  }
  if (!deferFinish) await migrate('0006-finish');
  store.publishRuleset({ ...pins, opensAt: 0, closesAt: 6000, finishBy: 6500 });
  await db.prepare(`INSERT INTO rulesets (id, opens_at, closes_at, finish_by, encounter_policy,
    replay_version, rules_version, rng_version, content_version, scoring_version)
    VALUES (?, 0, 6000, 6500, ?, ?, ?, ?, ?, ?)`).bind(pins.id, pins.encounterPolicy,
      pins.replayVersion, pins.rulesVersion, pins.rngVersion, pins.contentVersion, pins.scoringVersion).run();
  const id = store.ensurePlayer('fictional', 'runner');
  const player = { trustedPlayerId: id };
  await ensureProfile(db, player);
  assert.deepEqual(await setAlias(db, player, 'Runner', 0), { ...store.setAlias(id, 'Runner', 'runner', 0) });

  async function issue(key) {
    const attempt = store.startAttempt(id, key, () => 1000);
    assert.deepEqual(await startAttempt(db, player, key, {
      admit: true, now: 1000, generate: () => attempt,
    }), attempt);
    return attempt;
  }
  async function submit(run, now, replay = '{}', invalid) {
    const expected = store.finishes.enqueue(id, run, replay, invalid, now);
    const actual = await enqueue(db, player, run, replay, invalid, now);
    assert.deepEqual(actual, expected);
    return actual;
  }
  async function jobs() {
    const query = 'SELECT run_id, digest, received_at, status, reason, replay FROM ranked_finish_jobs ORDER BY run_id';
    const rows = (await db.prepare(query).all()).results;
    assert.deepEqual(rows, sql.prepare(query).all().map(row => ({ ...row })));
    assert.equal(await db.prepare('SELECT count(*) FROM ranked_results').first('count(*)'), 0);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM ranked_results').get().n, 0);
    return rows;
  }
  return { migrate, restart, issue, submit, jobs, player, id, get db() { return db; }, get store() { return store; } };
}

test('lost response before finishBy survives restart, cutoff and separate evidence expiry', async t => {
  const f = await fixture(t);
  const attempt = await f.issue('retry');
  const { runId } = attempt;
  const unseen = await f.issue('unseen');
  // Lose both responses. Recover solely from durable state.
  f.store.finishes.enqueue(f.id, runId, '{}', undefined, 6499);
  await enqueue(f.db, f.player, runId, '{}', undefined, 6499);
  await f.restart();
  const pending = { runId, status: 'pending' };
  assert.deepEqual(await f.submit(unseen.runId, 6500), { error: 'finishWindowClosed' });
  assert.equal(await receipt(f.db, f.player, unseen.runId), undefined);
  for (const now of [6500, 6501, 6499 + week - 1]) {
    assert.deepEqual(await f.submit(runId, now), pending);
    assert.deepEqual(await f.submit(runId, now, '{} '), { error: 'submissionConflict' });
  }
  assert.deepEqual(await receipt(f.db, f.player, runId), pending);
  const rows = await f.jobs();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].received_at, 6499);
  assert.equal(rows[0].replay, '{}');
  const rejected = { runId, status: 'rejected', reason: 'evidenceExpired' };
  assert.deepEqual(await f.submit(runId, 6499 + week), rejected);
  await f.restart();
  assert.deepEqual(await receipt(f.db, f.player, runId), rejected);
  assert.deepEqual(await f.submit(runId, 6500 + week), rejected);
  assert.deepEqual(await f.submit(runId, 6500 + week, '{} '), { error: 'submissionConflict' });
  assert.deepEqual(await f.jobs(), [{ ...rows[0], status: 'rejected', reason: rejected.reason, replay: null }]);
  assert.deepEqual(await getAttempt(f.db, f.player, runId), attempt);
});

test('first submission checks, full-sized UTF-8 evidence, queue cap and retirement', async t => {
  const f = await fixture(t);
  const { runId } = await f.issue('first');
  assert.deepEqual(await f.submit(runId, 999), { error: 'finishWindowClosed' });
  assert.deepEqual(await f.submit(runId, 1000, '{}', 'invalidReplay'), { error: 'invalidReplay' });
  assert.deepEqual(await f.jobs(), []);
  const replay = JSON.stringify('é'.repeat(131071)); // Storage boundary only.
  assert.equal(Buffer.byteLength(replay), 256 * 1024);
  assert.deepEqual(await f.submit(runId, 1000, replay), { runId, status: 'pending' });
  for (const key of ['second', 'third', 'fourth']) await f.submit((await f.issue(key)).runId, 1000);
  const fifth = await f.issue('fifth');
  assert.deepEqual(await f.submit(fifth.runId, 1001), { error: 'queueFull' });
  assert.equal((await f.jobs()).length, 4);
  assert.equal((await f.submit(runId, 1001, replay)).status, 'pending');
  f.store.retireAttempt(f.id, runId, 'replaced');
  await retireAttempt(f.db, f.player, runId, 'replaced');
  assert.deepEqual(await f.submit(runId, 1002, replay), { runId, status: 'rejected', reason: 'attemptClosed' });
  assert.equal((await f.submit(fifth.runId, 1002)).status, 'pending');
  await f.restart();
  assert.deepEqual(await f.submit(runId, 6500, replay), { runId, status: 'rejected', reason: 'attemptClosed' });
  assert.deepEqual(await f.submit(runId, 6501, '{}'), { error: 'submissionConflict' });
  f.store.finishes.expire(1000 + week);
  await expire(f.db, 1000 + week);
  assert.equal((await f.jobs()).filter(row => row.replay !== null).length, 1);
  const { deletedAt } = f.store.deletePlayer(f.id);
  await deleteProfile(f.db, f.player, deletedAt);
  assert.ok((await f.jobs()).every(row => row.replay === null));
});

test('0006 preserves populated receipts and result without inventing retry evidence', async t => {
  const f = await fixture(t, { deferFinish: true });
  const jobs = [];
  for (const status of ['pending', 'rejected', 'verified']) {
    const { runId } = await f.issue(status);
    const reason = status === 'rejected' ? 'invalidReplay' : null;
    const received = 2000 + jobs.length;
    await f.db.prepare('INSERT INTO ranked_finish_jobs (run_id, received_at, status, reason) VALUES (?, ?, ?, ?)')
      .bind(runId, received, status, reason).run();
    if (status !== 'pending') {
      await f.db.prepare("UPDATE ranked_attempts SET status = 'finished' WHERE run_id = ?").bind(runId).run();
    }
    if (status === 'verified') {
      await f.db.prepare('INSERT INTO ranked_results VALUES (?, 1, 3, 3000)').bind(runId).run();
    }
    jobs.push({ run_id: runId, received_at: received, status, reason, digest: null, replay: null });
  }
  const results = async () => (await f.db.prepare('SELECT * FROM ranked_results').all()).results;
  const before = await results();
  assert.equal(before.length, 1);
  await f.migrate('0006-finish');
  await f.restart();
  for (const { run_id: runId, status, reason } of jobs) {
    assert.deepEqual(await receipt(f.db, f.player, runId), reason ? { runId, status, reason } : { runId, status });
    assert.deepEqual(await enqueue(f.db, f.player, runId, '{}', undefined, 4000), { error: 'submissionConflict' });
  }
  assert.deepEqual((await f.db.prepare('SELECT * FROM ranked_finish_jobs ORDER BY received_at').all()).results, jobs);
  assert.deepEqual(await results(), before);
});
