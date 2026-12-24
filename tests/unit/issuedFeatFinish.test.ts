import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assert, beforeAll, expect, it } from 'vitest';
import { rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions';
import { AccountError, PlayerAccount } from '../../src/accounts/playerAccount';
import { RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';
import { issuedFinishOutbox, readIssuedFinish } from '../../src/persistence/issuedFeatJournal';
import { processIssuedFeatFinish, submitIssuedFeatFinish } from '../../src/server/leaderboard/issuedFeatFinish';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { setupSecondWind } from './rankedDungeonReplayFixture';

const suite = setupSecondWind();
let replay: string;
let frozen: Map<string, string>;
beforeAll(async () => {
  const { combat, continued, storage, account, clock, bytes } = await suite.playElite(true);
  expect(await combat.finish()).toBe('saved');
  continued.dispose();
  const finish = readIssuedFinish(storage, account, suite.fixture.runId);
  assert(finish);
  replay = finish.replay;
  frozen = new Map(bytes);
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
  const lost = db.store.finishes.claimRuleset(rankedDungeonFeatsL10.id, 4)!;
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

it('routes mixed jobs to their own workers', ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  db.store.publishRuleset({ ...rankedDungeonV1, opensAt: 4, closesAt: 6, finishBy: 8 });
  const { playerId } = suite.fixture;
  const legacy = db.store.startAttempt(playerId, 'legacy', () => 4)!;
  db.store.finishes.enqueue(playerId, legacy.runId, 'legacy', undefined, 5);
  expect(db.process(5)).toBeUndefined();
  expect(db.submit(3)).toMatchObject({ status: 'pending' });
  expect(db.store.finishes.claim(6)?.runId).toBe(legacy.runId);
  expect(db.store.finishes.claim(6)).toBeUndefined();
  expect(db.process(6)).toBe(true);
}, 60_000);

function clientFixture(db: ReturnType<typeof database>) {
  const { account, storage, bytes, clock } = suite.scenario();
  bytes.clear();
  for (const [key, value] of frozen) bytes.set(key, value);
  const { playerId, runId } = suite.fixture;
  const requests: Array<[string, string, string?]> = [];
  let now = 3;
  let loseResponse = false;
  const local = {
    async request(path: string, method: string, body?: string) {
      requests.push([path, method, body]);
      const result = body === undefined ? db.store.finishes.receipt(playerId, runId)
        : submitIssuedFeatFinish(db.store, playerId, runId, body, now);
      if (loseResponse) { loseResponse = false; throw Error('response lost'); }
      if (!result || 'error' in result) throw new AccountError(result?.error ?? 'notFound');
      return result;
    },
  };
  account.canConnect = true;
  function reload(enabled = true) {
    const capture = new RankedDungeonCapture(account, () => storage as Storage);
    if (enabled) capture.connectIssuedFinishTestOnly(issuedFinishOutbox,
      PlayerAccount.prototype.rankedDungeonFinish.bind(local));
    return capture;
  }
  return { reload, requests, bytes, account, loseNext: () => { loseResponse = true; }, advance: () => { now = 5; clock.mockReturnValue(now); } };
}

it('recovers lost acceptance by exact POST, then polls by GET after reload without touching the save', async ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  const { runId } = suite.fixture;
  const client = clientFixture(db);
  const path = `attempts/${runId}/finish`;
  expect(client.reload(false).finishStatuses()).toEqual([]);
  await client.reload(false).flushFinishes();
  expect(client.requests).toHaveLength(0);
  client.loseNext();
  await client.reload().flushFinishes();
  expect(db.results()).toEqual([]);
  expect(db.store.finishes.receipt(suite.fixture.playerId, runId)?.status).toBe('pending');
  db.restart();
  client.advance();
  await client.reload().flushFinishes();
  expect(client.reload().finishStatuses()).toEqual([{ runId, finish: { at: 3, status: 'pending' } }]);
  expect(db.store.finishes.claim(5)).toBeUndefined();
  expect(db.process(5)).toBe(true);
  db.restart();
  client.loseNext();
  await client.reload().flushFinishes();
  await client.reload().flushFinishes();
  await client.reload().flushFinishes();
  expect(client.requests).toEqual([[path, 'POST', replay], [path, 'POST', replay],
    [path, 'GET', undefined], [path, 'GET', undefined]]);
  expect(client.reload().finishStatuses()).toEqual([{ runId, finish: { at: 3, status: 'verified' } }]);
  expect(db.results()).toHaveLength(1);
  expect(client.bytes.size).toBe(frozen.size + 1);
  for (const [key, value] of frozen) expect(client.bytes.get(key)).toBe(value);
}, 60_000);

it('persists a late first upload rejection without a score or further requests', async ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  const client = clientFixture(db);
  client.advance();
  await client.reload().flushFinishes();
  db.restart();
  const resumed = client.reload();
  await resumed.flushFinishes();
  expect(resumed.finishStatuses()).toEqual([{ runId: suite.fixture.runId,
    finish: { at: 3, status: 'rejected', reason: 'finishWindowClosed' } }]);
  expect(client.requests).toHaveLength(1);
  expect(db.process(6)).toBeUndefined();
  expect(db.results()).toEqual([]);
}, 60_000);
