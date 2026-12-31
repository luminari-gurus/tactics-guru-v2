import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { RankedDungeonScore } from '../../domain/rankedDungeon';
import type { RankedFinishRejection } from '../../domain/rankedDungeonFinish';
import {
  dungeonStandingsLimit, recentRankedFinishesLimit, type DungeonStanding, type DungeonStandings,
  type PersonalDungeonRecords, type RecentRankedFinish, type StandingRuleset,
} from '../../domain/rankedDungeonStandings.ts';
import { rankedDungeonV1, rankedShopRuleset } from '../../domain/rankedDungeonVersions.ts';

// Keep this ordering in sync with rankDungeonResults. Only score participates in
// the rank, while acceptance time and run ID deterministically order equal bests.
const scoreOrder = 'floors_cleared DESC, battles_won DESC';
const displayOrder = scoreOrder + ', accepted_at, run_id';
const ranked = `WITH eligible AS (
  SELECT result.run_id, result.player_id, result.floors_cleared, result.battles_won, result.accepted_at, attempt.run_alias AS alias,
    ROW_NUMBER() OVER (PARTITION BY result.player_id ORDER BY ${scoreOrder}, accepted_at, result.run_id) AS player_best
  FROM ranked_results result
  JOIN ranked_attempts attempt USING (run_id)
  JOIN player_profiles profile ON profile.id = result.player_id
  LEFT JOIN ranked_disqualifications disqualified USING (run_id)
  WHERE result.ruleset_id = ? AND attempt.run_alias IS NOT NULL AND profile.deleted_at IS NULL
    AND disqualified.run_id IS NULL
), ranked AS (
  SELECT *, RANK() OVER (ORDER BY ${scoreOrder}) AS rank FROM eligible WHERE player_best = 1
)`;
const publicFields = 'alias, rank, floors_cleared AS floorsCleared, battles_won AS battlesWon';
const publicRows = `${ranked} SELECT player_id AS playerId, ${publicFields} FROM ranked ORDER BY ${displayOrder} LIMIT ?`;
type PublicRow = DungeonStanding & { playerId: string };

type RecentRow = {
  runId: string;
  alias: string | null;
  rulesetId: string;
  receivedAt: number;
  status: RecentRankedFinish['status'];
  reason: RankedFinishRejection | null;
} & RankedDungeonScore;

export class RankedStandings {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Guest saves are importable but have no independent proof of acquisition.
   * Keep both profile boards in personal history only, even after a restart
   * with different API switches. They cannot displace a public season. */
  private publicRulesets(now: number): string[] {
    return this.db.prepare(`SELECT id FROM rulesets WHERE opens_at <= ? AND scoring_version = ?
      ORDER BY opens_at DESC, id`).all(now, rankedDungeonV1.scoringVersion)
      .map(row => row.id as string).filter(id => !rankedShopRuleset(id));
  }

  private currentRuleset(now: number): StandingRuleset | null {
    const [id] = this.publicRulesets(now);
    return id ? { id, scoringVersion: rankedDungeonV1.scoringVersion } : null;
  }

  hasOtherPublicAlias(key: string, playerId: string, now: number): boolean {
    const candidates = this.db.prepare(`SELECT DISTINCT board.id
      FROM ranked_attempts attempt
      JOIN ranked_results result USING (run_id)
      JOIN rulesets board ON board.id = result.ruleset_id
      JOIN player_profiles profile ON profile.id = result.player_id
      LEFT JOIN ranked_disqualifications disqualified USING (run_id)
      WHERE attempt.run_alias = ? COLLATE NOCASE AND result.player_id <> ?
        AND profile.deleted_at IS NULL AND disqualified.run_id IS NULL
        AND board.opens_at <= ? AND board.scoring_version = ?`)
      .all(key, playerId, now, rankedDungeonV1.scoringVersion);
    if (!candidates.length) return false;
    const occupied = this.db.prepare(`SELECT 1 FROM (${publicRows}) WHERE alias = ? COLLATE NOCASE AND playerId <> ?`);
    return candidates.some(board => !rankedShopRuleset(board.id) && occupied.get(board.id, dungeonStandingsLimit, key, playerId) !== undefined);
  }

  publicBoard(now = Date.now(), rulesetId?: string): DungeonStandings {
    const rulesets = this.publicRulesets(now);
    const id = rulesetId ?? rulesets[0];
    const ruleset = id && rulesets.includes(id) ? { id, scoringVersion: rankedDungeonV1.scoringVersion } : null;
    const rows = ruleset ? this.db.prepare(publicRows).all(ruleset.id, dungeonStandingsLimit) as unknown as PublicRow[] : [];
    const aliasCounts = new Map<string, number>();
    for (const { alias } of rows) {
      const key = alias.toLowerCase();
      aliasCounts.set(key, (aliasCounts.get(key) ?? 0) + 1);
    }
    // A historical row can return after the alias is reused, for example after
    // a disqualification. Keep both scores and distinguish the shared alias.
    const standings = rows.map(({ playerId, ...row }) => (aliasCounts.get(row.alias.toLowerCase()) ?? 0) > 1
      ? { ...row, aliasTag: createHash('sha256').update('leaderboard-alias:' + playerId).digest('hex').slice(0, 8) }
      : row);
    return { rulesets, ruleset, rows: standings };
  }

  personal(playerId: string, now = Date.now()): PersonalDungeonRecords {
    const ruleset = this.currentRuleset(now);
    const best = ruleset ? this.db.prepare(`${ranked} SELECT ${publicFields} FROM ranked WHERE player_id = ?`)
      .get(ruleset.id, playerId) as DungeonStanding | undefined : undefined;
    const rows = this.db.prepare(`SELECT a.run_id AS runId, a.ruleset_id AS rulesetId, a.run_alias AS alias, job.received_at AS receivedAt,
      CASE WHEN disqualified.run_id IS NULL THEN job.status ELSE 'disqualified' END AS status, job.reason,
      result.floors_cleared AS floorsCleared, result.battles_won AS battlesWon
      FROM ranked_attempts a JOIN ranked_finish_jobs job USING (run_id)
      LEFT JOIN ranked_results result USING (run_id)
      LEFT JOIN ranked_disqualifications disqualified USING (run_id)
      WHERE a.player_id = ? ORDER BY job.received_at DESC, a.run_id LIMIT ?`)
      .all(playerId, recentRankedFinishesLimit) as unknown as RecentRow[];
    const recent: RecentRankedFinish[] = rows.map(({ runId, rulesetId, receivedAt, alias, status, reason, ...score }) => {
      const identity = { runId, rulesetId, receivedAt, alias };
      if (status === 'pending') return { ...identity, status };
      if (status === 'rejected') return { ...identity, status, reason: reason! };
      return { ...identity, status, score };
    });
    return { ruleset, best: best ? { ...best } : null, recent };
  }
}
