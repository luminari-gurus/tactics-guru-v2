import { recentRankedFinishesLimit } from '../../src/domain/rankedDungeonStandings.ts';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions.ts';
import { current, personalBest } from './ranking.mjs';

const profile = 'SELECT id, alias FROM player_profiles WHERE id = ? AND deleted_at IS NULL';
const history = `SELECT run_id AS runId, ruleset_id AS rulesetId, run_alias AS alias,
    received_at AS receivedAt, reason, floors_cleared AS floorsCleared, battles_won AS battlesWon,
    CASE WHEN disqualified_at IS NULL THEN ranked_finish_jobs.status ELSE 'disqualified' END AS status
  FROM ranked_attempts
  JOIN ranked_finish_jobs USING (run_id)
  JOIN player_profiles ON player_profiles.id = player_id
  LEFT JOIN ranked_results USING (run_id)
  LEFT JOIN ranked_disqualifications USING (run_id)
  WHERE player_id = ? AND deleted_at IS NULL
  ORDER BY received_at DESC, run_id LIMIT ?`;

function finish({ runId, rulesetId, alias, receivedAt, status, reason, floorsCleared, battlesWon }) {
  const row = { runId, rulesetId, alias, receivedAt, status };
  if (status === 'pending') return row;
  if (status === 'rejected') return { ...row, reason };
  return { ...row, score: { floorsCleared, battlesWon } };
}

// Internal only. The caller must already have resolved and authorized the
// player. Neither function accepts a request or performs identity resolution.
export async function readProfile(db, { trustedPlayerId }) {
  return db.prepare(profile).bind(trustedPlayerId).first();
}

export async function readRecords(db, { trustedPlayerId }, now = Date.now()) {
  const { scoringVersion } = rankedDungeonV1;
  const [player, board, best, recent] = await db.batch([
    db.prepare(profile).bind(trustedPlayerId),
    db.prepare(current).bind(now, scoringVersion),
    db.prepare(personalBest).bind(now, scoringVersion, trustedPlayerId),
    db.prepare(history).bind(trustedPlayerId, recentRankedFinishesLimit),
  ]);
  if (!player.results.length) return null;
  const ruleset = board.results[0];
  return {
    ruleset: ruleset ? { id: ruleset.id, scoringVersion } : null,
    best: best.results[0] ?? null,
    recent: recent.results.map(finish),
  };
}
