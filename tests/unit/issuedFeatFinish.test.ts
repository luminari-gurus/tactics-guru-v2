import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assert, beforeAll, expect, it } from 'vitest';
import { rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions';
import { readIssuedFinish } from '../../src/persistence/issuedFeatJournal';
import { processIssuedFeatFinish, submitIssuedFeatFinish } from '../../src/server/leaderboard/issuedFeatFinish';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { setupSecondWind } from './rankedDungeonReplayFixture';

const suite = setupSecondWind();
let replay: string;
beforeAll(async () => {
  const { combat, continued, storage, account, clock } = await suite.playElite(true);
  expect(await combat.finish()).toBe('saved');
  continued.dispose();
  const finish = readIssuedFinish(storage, account, suite.fixture.runId);
  assert(finish);
  replay = finish.replay;
  clock.mockRestore();
}, 60_000);

function database() {
  const dir = mkdtempSync(join(tmpdir(), 'issued-finish-'));
  const file = join(dir, 'local.sqlite');
  let store = new LeaderboardStore(file);
  const sql = new DatabaseSync(file);
  const { playerId, runId } = suite.fixture;
  const { seed } = JSON.parse(suite.fixture.journal).admission;
  store.publishRuleset({ ...rankedDungeonFeatsL10, opensAt: 0, closesAt: 2, finishBy: 4 });
  sql.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fixture', 'robin', 0)").run(playerId);
  sql.prepare(`INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
    VALUES (?, ?, 'start', ?, ?, 'open', 1, 'Robin')`).run(runId, playerId, rankedDungeonFeatsL10.id, seed);
  return {
    sql, get store() { return store; },
    restart() { store.close(); store = new LeaderboardStore(file); },
    close() { store.close(); sql.close(); rmSync(dir, { recursive: true }); },
    submit: (now: number, bytes = replay) => submitIssuedFeatFinish(store, playerId, runId, bytes, now),
    process: (now: number) => processIssuedFeatFinish(store, () => now),
    results: () => sql.prepare('SELECT run_id, battles_won, floors_cleared, accepted_at FROM ranked_results').all(),
  };
}

it('recovers a timely receipt and a lost lease after finishBy, settling once across retries', ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  const { runId, playerId } = suite.fixture;
  expect(db.submit(3)).toEqual({ runId, status: 'pending' });
  const lost = db.store.finishes.claim(4)!;
  db.restart();
  expect(db.submit(5)).toEqual({ runId, status: 'pending' });
  expect(db.submit(5, replay + ' ')).toEqual({ error: 'submissionConflict' });
  expect(db.process(60_003)).toBeUndefined();
  expect(db.process(60_004)).toBe(true);
  expect(db.store.finishes.complete(lost, { status: 'rejected', reason: 'invalidReplay' }, 60_005)).toBe(false);
  db.restart();
  expect(db.submit(60_006)).toEqual({ runId, status: 'verified' });
  expect(db.process(60_006)).toBeUndefined();
  expect(db.store.getAttempt(playerId, runId)?.status).toBe('finished');
  expect(db.results()).toEqual([{ run_id: runId, battles_won: 1, floors_cleared: 0, accepted_at: 60_004 }]);
  expect(db.store.standings.personal(playerId, 60_006)).toMatchObject({
    best: { rank: 1, battlesWon: 1, floorsCleared: 0 },
    recent: [{ runId, receivedAt: 3, status: 'verified', score: { battlesWon: 1, floorsCleared: 0 } }],
  });
  expect(db.sql.prepare('SELECT replay, checkpoint, lease_id FROM ranked_finish_jobs').get())
    .toEqual({ replay: null, checkpoint: null, lease_id: null });
}, 60_000);

it('does not queue a first submission at finishBy even when the local defeat was earlier', ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  expect(db.submit(4)).toEqual({ error: 'finishWindowClosed' });
  expect(db.process(5)).toBeUndefined();
  expect(db.store.standings.personal(suite.fixture.playerId, 5).recent).toEqual([]);
});

it('rolls back the receipt and attempt if score accounting fails', ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  db.submit(3);
  db.sql.exec("CREATE TRIGGER unavailable BEFORE INSERT ON ranked_results BEGIN SELECT RAISE(ABORT, 'unavailable'); END");
  expect(() => db.process(4)).toThrow('unavailable');
  expect(db.results()).toEqual([]);
  expect(db.submit(5)).toMatchObject({ status: 'pending' });
  db.sql.exec('DROP TRIGGER unavailable');
  db.restart();
  expect(db.process(60_004)).toBe(true);
  expect(db.results()).toHaveLength(1);
}, 60_000);

it.each(['unfinished', 'expired', 'retired'])('gives no credit for %s evidence', kind => {
  const db = database();
  try {
    const { runId, playerId, selected } = suite.fixture;
    const bytes = kind === 'unfinished' ? selected : replay;
    expect(db.submit(3, bytes)).toMatchObject({ status: 'pending' });
    if (kind === 'retired') db.store.retireAttempt(playerId, runId, 'replaced');
    const now = kind === 'expired' ? 3 + 7 * 86_400_000 : 4;
    db.process(now);
    expect(db.submit(now, bytes)).toMatchObject({ status: 'rejected',
      reason: kind === 'expired' ? 'evidenceExpired' : kind === 'retired' ? 'attemptClosed' : 'missingInput' });
    expect(db.results()).toEqual([]);
  } finally { db.close(); }
}, 60_000);

it('leaves legacy jobs available to their existing worker', ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  db.store.publishRuleset({ ...rankedDungeonV1, opensAt: 4, closesAt: 6, finishBy: 8 });
  const { playerId } = suite.fixture;
  const legacy = db.store.startAttempt(playerId, 'legacy', () => 4)!;
  db.store.finishes.enqueue(playerId, legacy.runId, 'legacy', undefined, 5);
  expect(db.process(6)).toBeUndefined();
  expect(db.store.finishes.claim(6)?.runId).toBe(legacy.runId);
});
