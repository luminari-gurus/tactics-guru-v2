import { assert, expect, onTestFinished } from 'vitest';
import { decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import type { rangerL4Pins, fighterL4Pins } from '../../src/domain/rankedDungeonProductionFeats';
import { window } from './rankedEarned';
import { isPlayableDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { rangerL4Board, fighterL4Board } from '../../src/domain/rankedDungeonVersions';
import { verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { rmSync } from 'node:fs';
import { temporaryLeaderboardDirectory } from './temporaryLeaderboardDirectory';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** A fictional seventh-encounter loss. Only explicit internal claims may see it. */
export function settleLevelFour(pins: typeof rangerL4Pins | typeof fighterL4Pins, runId: string, replay: string) {
  const board = pins.id === rangerL4Board.id ? rangerL4Board : fighterL4Board;
  const dir = temporaryLeaderboardDirectory('ranked-l4-');
  const file = join(dir, 'fixture.sqlite');
  const store = new LeaderboardStore(file);
  const sql = new DatabaseSync(file);
  onTestFinished(() => { sql.close(); store.close(); rmSync(dir, { recursive: true }); });
  const { opensAt, closesAt, finishBy, seed } = window;
  store.publishRuleset({ ...board, opensAt, closesAt, finishBy });
  const owner = 'aaabaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  sql.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fixture', 'robin', 0)").run(owner);
  sql.prepare(`INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
    VALUES (?, ?, 'start', ?, ?, 'open', 1, 'Robin')`).run(runId, owner, pins.id, seed);
  expect(isPlayableDungeonAdmission(store.getAttempt(owner, runId), owner)).toBe(false);

  const enqueue = (now: number) => store.finishes.enqueue(owner, runId, replay, undefined, now);
  expect(enqueue(3)).toEqual({ runId, status: 'pending' });
  const key = Buffer.alloc(32, 1);
  expect(store.finishes.claimForWorker(4)).toBeUndefined();
  expect(store.finishes.claim(4)).toBeUndefined();
  const start = store.finishes.claimRuleset(pins.id, 4)!;
  const pending = verifyProductionFeatFinish(start, key);
  assert(pending.status === 'pending');
  const body = JSON.parse(Buffer.from(pending.checkpoint.split('.')[0], 'base64url').toString());
  const restored = decodeProductionWorld(body.world, pins);
  assert(restored?.state.activeBattle);
  expect(store.finishes.complete(start, pending, 5)).toBe(true);
  const next = store.finishes.claimRuleset(pins.id, 6)!;
  const result = verifyProductionFeatFinish(next, key);
  expect(result).toMatchObject({ status: 'verified', score: { floorsCleared: 1, battlesWon: 6 } });
  expect(store.finishes.complete(next, result, 7)).toBe(true);
  expect(store.finishes.complete(next, result, 8)).toBe(false);
  expect(enqueue(9)).toEqual({ runId, status: 'verified' });
  expect(sql.prepare('SELECT run_id, ruleset_id FROM ranked_results').all()).toEqual([{ run_id: runId, ruleset_id: pins.id }]);
  return restored;
}
