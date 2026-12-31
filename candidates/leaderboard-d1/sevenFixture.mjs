// Fictional SQLite source. Never read a configured store or a key file.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { playerFeatPins as pins } from '../../src/domain/rankedDungeonProductionFeats.ts';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';
import { submitProductionFeatFinish, verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish.ts';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';
import { combat, full, record, window } from '../../tests/helpers/rankedEarned.ts';
import { end } from '../../tests/helpers/partyFloorTwo.ts';

export function source(t, key, runId, received, beforeResume) {
  const dir = mkdtempSync(join(tmpdir(), 'seven-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'fictional.sqlite');
  const store = new LeaderboardStore(file);
  const sql = new DatabaseSync(file);
  t.after(() => { store.close(); sql.close(); });
  store.publishRuleset({ ...productionFeatBoard, opensAt: 0, closesAt: 6000, finishBy: received + 1 });
  sql.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES ('fixture', 'fixture', 'Runner', 0)").run();
  sql.prepare(`INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
    VALUES (?, 'fixture', ?, ?, ?, 'open', 1000, 'Runner')`).run(runId, runId, pins.id, window.seed);

  const replay = sevenReplay(runId);
  assert.deepEqual(submitProductionFeatFinish(store, 'fixture', runId, replay, received), { runId, status: 'pending' });
  const first = store.finishes.claimForWorker(received + 2);
  const prefix = verifyProductionFeatFinish(first, key);
  assert.equal(prefix.status, 'pending');
  assert.equal(store.finishes.complete(first, prefix, received + 3), true);
  const lease = store.finishes.claimForWorker(received + 4);
  const row = { ...sql.prepare('SELECT * FROM ranked_finish_jobs').get() };
  assert.equal(row.checkpoint, prefix.checkpoint);
  assert.equal(row.replay, replay);
  assert.equal(row.received_at, received);
  assert.equal(row.revision, 1);
  assert.equal(row.lease_id, lease.leaseId);
  assert.equal(row.status, 'pending');
  beforeResume?.(store, sql);
  const output = verifyProductionFeatFinish(lease, key);
  assert.equal(output.status, 'verified');
  assert.equal(store.finishes.complete(lease, output, received + 5), true);
  const result = sql.prepare('SELECT run_id, floors_cleared, battles_won, state_hash FROM ranked_results').get();
  return { lease, row, output, result: { ...result } };
}

export function sevenReplay(runId) {
  // Earn the picks, reload during combat and play to defeat on floor four.
  const recording = JSON.parse(record([...full,
    { type: 'walk', cells: [259, 260, 261, 293, 325, 357, 358, 359, 360, 361, 393, 425, 457, 489,
      490, 491, 492, 493, 494, 495, 496, 497, 498, 466, 434] },
    combat(Array.from({ length: 9 }, () => end(1))),
  ]));
  return JSON.stringify({ ...recording, rulesetId: pins.id, versions: { ...recording.versions,
    mechanics: pins.mechanicsVersion, progression: pins.progressionVersion } }).replaceAll(window.runId, runId);
}
