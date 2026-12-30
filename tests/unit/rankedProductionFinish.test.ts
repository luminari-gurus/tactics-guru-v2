import { mkdtempSync, rmSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import { hashJson } from '../../src/domain/contentIdentity';
import { rankedInputLimits } from '../../src/domain/rankedDungeonAdmission';
import { rankedDungeonProductionFeats as pins } from '../../src/domain/rankedDungeonProductionFeats';
import { replayProductionFeats } from '../../src/domain/rankedProductionFeatReplay';
import { rankedDungeonCheckpointLimits } from '../../src/server/rankedDungeonVerification';
import { processProductionFeatFinish, submitProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { combat, full, record, window } from '../helpers/rankedEarned';
import { end } from '../helpers/partyFloorTwo';

// Rebind the fictional run and its equipment instance IDs to an issued-format ID.
const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const playerId = 'aaabaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const recording = (inputs: unknown[]) => record(inputs).replaceAll(window.runId, runId);
const terminal = recording([...full,
  { type: 'walk', cells: [259, 260, 261, 293, 325, 357, 358, 359, 360, 361, 393, 425, 457, 489,
    490, 491, 492, 493, 494, 495, 496, 497, 498, 466, 434] },
  // Only the Fighter remains. Pass until the enemies win.
  combat(Array.from({ length: 9 }, () => end(1))),
]);

const terminalHash = 'sha256:2be88da9dce1873a4ae1601a140fe154a9f3f3fff3462de627daa2b7a0fec456';

it('reaches defeat through the twelfth encounter with eleven earned victories', () => {
  const result = replayProductionFeats(terminal, { ...window, runId }, 3);
  assert(result);
  expect(result.phase).toBe('defeat');
  expect(result.battles).toHaveLength(12);
  expect(result.battles.at(-1)).toMatchObject({ outcome: 'playerLoss', battlesWon: 11, floorsCleared: 3 });
  expect(result.party.map(h => h.xp)).toEqual([625, 475, 385]);
  expect(result.reloads).toHaveLength(2);
  expect(result.dungeon.ownership.equipment.filter(item => item.instanceId === `${runId}:floor:4:reward:0:loot`)).toHaveLength(1);
  expect(hashJson(result.dungeon)).toBe(terminalHash);
});

function temporaryDirectory() {
  // Match leaderboard-persistence.test.mjs on CI. Keep file-backed SQLite,
  // WAL and FULL synchronization while avoiding the VM disk's flush latency.
  const create = (root: string) => mkdtempSync(join(root, 'production-feat-finish-'));
  if (process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true') {
    try {
      const { bavail, bsize } = statfsSync('/dev/shm');
      if (bavail * bsize >= 64 * 1024 * 1024) return create('/dev/shm');
    } catch { /* Fall back to the normal temporary directory. */ }
  }
  return create(tmpdir());
}

function database() {
  const dir = temporaryDirectory();
  const file = join(dir, 'local.sqlite');
  let store = new LeaderboardStore(file);
  const sql = new DatabaseSync(file);
  const { opensAt, closesAt, finishBy, seed } = window;
  store.publishRuleset({ ...pins, opensAt, closesAt, finishBy });
  sql.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fixture', 'robin', 0)").run(playerId);
  sql.prepare(`INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
    VALUES (?, ?, 'start', ?, ?, 'open', 1, 'Robin')`).run(runId, playerId, pins.id, seed);
  return {
    get store() { return store; },
    restart() { store.close(); store = new LeaderboardStore(file); },
    close() { store.close(); sql.close(); rmSync(dir, { recursive: true }); },
    submit: (now: number, bytes = terminal) => submitProductionFeatFinish(store, playerId, runId, bytes, now),
    process: (now: number, key = 1) => processProductionFeatFinish(store, Buffer.alloc(32, key), () => now),
    jobs: () => sql.prepare('SELECT received_at, status, revision, checkpoint, replay FROM ranked_finish_jobs').all(),
    results: () => sql.prepare('SELECT * FROM ranked_results').all(),
  };
}

describe('timely production feat finish', () => {
  let db: ReturnType<typeof database>;
  const pending = { runId, status: 'pending' };
  afterAll(() => db?.close());

  // Build the real signed prefix once. Recovery replays it independently
  // before continuing, so give each verifier invocation its own 5 s check.
  beforeAll(() => {
    db = database();
    expect(db.store.startAttempt(playerId, 'late', () => 2)).toBeUndefined();
    expect(db.submit(3)).toEqual(pending);
    expect(db.store.finishes.claim(4)).toBeUndefined();
    expect(db.process(4)).toBe(true);
  }, 5000);

  it('reopens after cutoff, recovers a lost lease and settles the same run once', () => {
    db.restart();
    expect(db.submit(5)).toEqual(pending);
    expect(db.submit(5, terminal + ' ')).toEqual({ error: 'submissionConflict' });
    const jobs = db.jobs();
    expect(jobs).toEqual([{ received_at: 3, status: 'pending', revision: 1, checkpoint: expect.any(String), replay: terminal }]);
    const token = String(jobs[0].checkpoint);
    expect(Buffer.byteLength(token)).toBeLessThanOrEqual(rankedDungeonCheckpointLimits.bytes);
    const saved = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());
    expect(saved.battles).toHaveLength(10);
    expect(saved.decisionIndex).toBe(4);
    expect(JSON.parse(saved.world).boundary).toBe('active');
    expect(db.results()).toEqual([]);
    expect(() => db.process(6, 2)).toThrow('could not be authenticated');
    db.restart();
    expect(db.process(60_005)).toBeUndefined();
    expect(db.process(60_006)).toBe(true);
    db.restart();
    expect(db.submit(60_007)).toEqual({ runId, status: 'verified' });
    expect(db.process(60_008)).toBeUndefined();
    expect(db.jobs()).toEqual([{ received_at: 3, status: 'verified', revision: 2, checkpoint: null, replay: null }]);
    expect(db.results()).toEqual([{ run_id: runId, player_id: playerId, ruleset_id: pins.id, floors_cleared: 3,
      battles_won: 11, state_hash: terminalHash, accepted_at: 60_006 }]);
    expect(db.store.standings.personal(playerId, 60_008)).toMatchObject({
      best: { rank: 1, floorsCleared: 3, battlesWon: 11 },
      recent: [{ runId, rulesetId: pins.id, receivedAt: 3, status: 'verified', score: { floorsCleared: 3, battlesWon: 11 } }],
    });
    expect(db.store.getAttempt(playerId, runId)?.status).toBe('finished');
  });
});

it('refuses a genuinely first submission at finishBy without creating a receipt', ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  expect(db.submit(4)).toEqual({ error: 'finishWindowClosed' });
  expect(db.jobs()).toEqual([]);
  expect(db.results()).toEqual([]);
});

it('checks owner, UTF-8 byte limit and replay pins independently of the board ID', ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  expect(submitProductionFeatFinish(db.store, 'other', runId, terminal, 3)).toEqual({ error: 'notFound' });
  expect(db.submit(3, 'é'.repeat(rankedInputLimits.bytes / 2 + 1))).toEqual({ error: 'resourceLimit' });
  expect(db.jobs()).toEqual([]);
  const changed = terminal.replace(pins.progressionVersion, pins.mechanicsVersion);
  expect(db.submit(3, changed)).toEqual({ runId, status: 'pending' });
  expect(db.process(4)).toBe(true);
  expect(db.store.finishes.receipt(playerId, runId)).toMatchObject({ status: 'rejected', reason: 'invalidReplay' });
  expect(db.results()).toEqual([]);
});

it('expires evidence by processing time even for a timely receipt', ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  expect(db.submit(3)).toMatchObject({ status: 'pending' });
  expect(db.process(3 + 7 * 86_400_000)).toBeUndefined();
  expect(db.jobs()).toMatchObject([{ received_at: 3, status: 'rejected', checkpoint: null, replay: null }]);
  expect(db.store.finishes.receipt(playerId, runId)).toMatchObject({ reason: 'evidenceExpired' });
  expect(db.results()).toEqual([]);
});

it('gives no leaderboard credit for a valid nonterminal recording', ({ onTestFinished }) => {
  const db = database();
  onTestFinished(db.close);
  expect(db.submit(3, recording([]))).toMatchObject({ status: 'pending' });
  expect(db.process(4)).toBe(true);
  expect(db.store.finishes.receipt(playerId, runId)).toEqual({ runId, status: 'rejected', reason: 'missingInput' });
  expect(db.results()).toEqual([]);
});
