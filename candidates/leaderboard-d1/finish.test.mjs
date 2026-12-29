import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { rankedDungeonV1 as pins, rankedDungeonV2 as successor } from '../../src/domain/rankedDungeonVersions.ts';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';
import { claim, complete, renew } from './processing.mjs';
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
  if (!deferFinish) {
    await migrate('0006-finish');
    await migrate('0007-processing');
  }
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
  return { get sql() { return sql; }, migrate, restart, issue, submit, jobs, player, id, get db() { return db; }, get store() { return store; } };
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
  await f.migrate('0007-processing');
  await f.restart();
  assert.equal(await claim(f.db, 4001), undefined);
  assert.deepEqual(await results(), [{ ...before[0], state_hash: null }]);
});

async function take(f, now) {
  const node = f.store.finishes.claim(now);
  const d1 = await claim(f.db, now);
  if (!node) {
    assert.equal(d1, undefined);
    return;
  }
  assert.ok(d1.leaseId);
  const { received_at: receivedAt } = f.sql.prepare('SELECT received_at FROM ranked_finish_jobs WHERE run_id = ?').get(node.runId);
  assert.deepEqual({ ...d1, leaseId: node.leaseId }, { ...node, receivedAt });
  return { node, d1 };
}

async function finish(f, lease, output, now, expected) {
  assert.equal(f.store.finishes.complete(lease.node, output, now), expected);
  assert.equal(await complete(f.db, lease.d1, output, now), expected);
}

async function progress(f, runId) {
  const query = `SELECT j.*, a.status AS attempt_status FROM ranked_finish_jobs j
    JOIN ranked_attempts a USING (run_id) WHERE j.run_id = ?`;
  const row = await f.db.prepare(query).bind(runId).first();
  const node = f.sql.prepare(query).get(runId);
  const { settlement_id, ...job } = row;
  assert.equal(!!job.lease_id, !!node.lease_id);
  assert.deepEqual({ ...job, lease_id: node.lease_id }, { ...node });
  return row;
}

const verified = { status: 'verified', score: { floorsCleared: 1, battlesWon: 3 }, stateHash: 'fictional' };

test('same-revision reclaim fences late completion, checkpoint resumes and settlement survives lost acknowledgment', async t => {
  const f = await fixture(t);
  const attempt = await f.issue('resume');
  const { runId } = attempt;
  const replay = 'é'.repeat(131072);
  await f.submit(runId, 6499, replay);
  f.store.publishRuleset({ ...successor, opensAt: 6000, closesAt: 80000, finishBy: 81000 });
  await f.db.prepare(`INSERT INTO rulesets (id, opens_at, closes_at, finish_by, encounter_policy,
    replay_version, rules_version, rng_version, content_version, scoring_version)
    VALUES (?, 6000, 80000, 81000, ?, ?, ?, ?, ?, ?)`).bind(successor.id, successor.encounterPolicy,
      successor.replayVersion, successor.rulesVersion, successor.rngVersion, successor.contentVersion, successor.scoringVersion).run();

  const a = await take(f, 6500);
  assert.equal(a.d1.revision, 0);
  assert.deepEqual(a.d1.attempt, attempt);
  await f.restart();
  assert.equal(await take(f, 66499), undefined);
  const b = await take(f, 66500);
  assert.notEqual(a.d1.leaseId, b.d1.leaseId);
  assert.notEqual(a.node.leaseId, b.node.leaseId);
  assert.equal(b.d1.revision, a.d1.revision);
  const before = await progress(f, runId);
  assert.equal(before.lease_id, b.d1.leaseId);
  assert.equal(before.status, 'pending');
  assert.equal(before.attempt_status, 'open');
  assert.equal(before.replay, replay);
  await finish(f, a, verified, 66501, false);
  assert.deepEqual(await progress(f, runId), before);
  await f.jobs(); // Both stores still have zero results.
  await finish(f, a, { status: 'pending', checkpoint: 'late' }, 66501, false);
  assert.deepEqual(await progress(f, runId), before);
  const checkpoint = '界'.repeat(87381) + '!';
  assert.equal(Buffer.byteLength(checkpoint), 256 * 1024);
  await finish(f, b, { status: 'pending', checkpoint }, 66502, true);
  await f.restart();
  const saved = await progress(f, runId);
  assert.equal(saved.revision, 1);
  assert.equal(saved.lease_id, null);
  assert.equal(saved.checkpoint, checkpoint);
  await f.jobs();
  const c = await take(f, 66503);
  assert.deepEqual(c.d1.attempt, attempt);
  assert.equal(c.d1.replay, replay);
  assert.equal(c.d1.checkpoint, checkpoint);
  assert.notEqual(c.d1.leaseId, b.d1.leaseId);
  await finish(f, c, { ...verified, score: { floorsCleared: 1, battlesWon: 97 } }, 66504, 'invalidScore');
  await f.jobs();
  // Discard both acknowledgments and retry after reopening.
  f.store.finishes.complete(c.node, verified, 66505);
  await complete(f.db, c.d1, verified, 66505);
  await f.restart();
  await finish(f, c, verified, 66506, false);
  assert.deepEqual(await f.submit(runId, 66507, replay), { runId, status: 'verified' });
  assert.equal(await take(f, 66508), undefined);
  const done = await progress(f, runId);
  assert.equal(done.revision, 2);
  assert.equal(done.attempt_status, 'finished');
  assert.equal(done.replay, null);
  assert.equal(done.checkpoint, null);
  const results = (await f.db.prepare(`SELECT r.*, a.player_id, a.ruleset_id FROM ranked_results r
    JOIN ranked_attempts a USING (run_id)`).all()).results;
  assert.deepEqual(results, f.sql.prepare('SELECT * FROM ranked_results').all().map(row => ({ ...row })));
  assert.deepEqual(results, [{ run_id: runId, player_id: f.id, ruleset_id: pins.id,
    floors_cleared: 1, battles_won: 3, state_hash: 'fictional', accepted_at: 66505 }]);
});

test('renewal extends only the current live revision and remains finite across restart', async t => {
  const f = await fixture(t);
  const { runId } = await f.issue('renew');
  await f.submit(runId, 1000);
  const lease = await claim(f.db, 1000);
  const mismatch = { ...lease, revision: lease.revision + 1 };
  assert.equal(await renew(f.db, mismatch, 2000), false);
  assert.equal(await complete(f.db, mismatch, verified, 2000), false);
  assert.equal(await renew(f.db, lease, 60000), true);
  await f.restart();
  assert.equal(await claim(f.db, 61000), undefined);
  assert.equal(await renew(f.db, lease, 120000), false);
  assert.equal(await complete(f.db, lease, verified, 120000), false);
  const next = await claim(f.db, 120000);
  assert.equal(await renew(f.db, lease, 120001), false);
  assert.notEqual(next.leaseId, lease.leaseId);
  assert.equal(next.revision, 0);
  await assert.rejects(complete(f.db, next, { status: 'pending', checkpoint: 'é'.repeat(131073) }, 120002), RangeError);
  assert.equal(await complete(f.db, next, { status: 'pending', checkpoint: 'ok' }, 120003), true);
  await f.jobs();
});

test('rejection, expiry, retirement and deletion clear leased progress without scores', async t => {
  const f = await fixture(t);
  for (const end of ['reject', 'retire', 'expire', 'delete']) {
    const { runId } = await f.issue(end);
    await f.submit(runId, 1000);
    const first = await take(f, 1001);
    await finish(f, first, { status: 'pending', checkpoint: 'saved' }, 1002, true);
    const lease = await take(f, end === 'expire' ? 999 + week : 1003);
    if (end === 'reject') {
      await finish(f, lease, { status: 'rejected', reason: 'invalidReplay' }, 1004, true);
    } else if (end === 'retire') {
      f.store.retireAttempt(f.id, runId, 'replaced');
      await retireAttempt(f.db, f.player, runId, 'replaced');
    } else if (end === 'delete') {
      const { deletedAt } = f.store.deletePlayer(f.id);
      await deleteProfile(f.db, f.player, deletedAt);
    }
    await finish(f, lease, verified, end === 'expire' ? 1000 + week : 1005, false);
    const row = await progress(f, runId);
    assert.equal(row.status, 'rejected');
    assert.equal(row.checkpoint, null);
    assert.equal(row.replay, null);
    assert.equal(row.lease_id, null);
    await f.jobs();
  }
});

test('0007 claims populated submissions in receipt and run order, skipping live leases', async t => {
  const f = await fixture(t, { deferFinish: true });
  await f.migrate('0006-finish');
  const runs = [];
  for (const key of ['one', 'two', 'three']) runs.push((await f.issue(key)).runId);
  runs.sort();
  await f.submit(runs[1], 2000);
  await f.submit(runs[0], 2000);
  await f.submit(runs[2], 1999);
  await f.migrate('0007-processing');
  await f.restart();
  for (const runId of [runs[2], runs[0], runs[1]]) {
    assert.equal((await take(f, 3000)).d1.runId, runId);
  }
  assert.equal(await take(f, 3000), undefined);
  await f.jobs();
});
