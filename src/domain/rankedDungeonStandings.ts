import type { RankedDungeonScore } from './rankedDungeon';
import { rankedDungeonV1 } from './rankedDungeonVersions.ts';
import { rankedIdPattern } from './rankedDungeonAdmission.ts';
import { rankedFinishRejections, type RankedFinishRejection } from './rankedDungeonFinish.ts';
import { isPlainRecord } from './validation.ts';

export interface StandingRuleset {
  readonly id: string;
  readonly scoringVersion: typeof rankedDungeonV1.scoringVersion;
}

export interface DungeonStanding extends RankedDungeonScore {
  readonly alias: string;
  readonly aliasTag?: string;
  readonly rank: number;
}

export interface DungeonStandings {
  readonly rulesets?: readonly string[];
  readonly ruleset: StandingRuleset | null;
  readonly rows: readonly DungeonStanding[];
}

interface FinishIdentity {
  readonly alias?: string | null;
  readonly runId: string;
  readonly rulesetId: string;
  readonly receivedAt: number;
}

export type RecentRankedFinish = FinishIdentity & (
  | { readonly status: 'pending' }
  | { readonly status: 'rejected'; readonly reason: RankedFinishRejection }
  | { readonly status: 'verified' | 'disqualified'; readonly score: RankedDungeonScore }
);

export interface PersonalDungeonRecords {
  readonly ruleset: StandingRuleset | null;
  readonly best: DungeonStanding | null;
  readonly recent: readonly RecentRankedFinish[];
}

export const dungeonStandingsLimit = 20;
export const recentRankedFinishesLimit = 10;

const nonnegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function isScore(value: unknown): value is RankedDungeonScore {
  return isPlainRecord(value) && nonnegativeInteger(value.floorsCleared) && nonnegativeInteger(value.battlesWon);
}

function isRuleset(value: unknown): value is StandingRuleset {
  return isPlainRecord(value) && typeof value.id === 'string' && value.id.length > 0
    && value.scoringVersion === rankedDungeonV1.scoringVersion;
}

function isStanding(value: unknown): value is DungeonStanding {
  return isPlainRecord(value) && typeof value.alias === 'string' && nonnegativeInteger(value.rank) && value.rank > 0
    && (value.aliasTag === undefined || (typeof value.aliasTag === 'string' && /^[a-f0-9]{8}$/.test(value.aliasTag)))
    && isScore(value);
}

function isRecentFinish(value: unknown): value is RecentRankedFinish {
  if (!isPlainRecord(value) || typeof value.runId !== 'string' || !rankedIdPattern.test(value.runId)
    || !(value.alias === undefined || value.alias === null || typeof value.alias === 'string')
    || typeof value.rulesetId !== 'string' || !nonnegativeInteger(value.receivedAt) || value.receivedAt > 8.64e15) return false;
  switch (value.status) {
    case 'pending': return true;
    case 'rejected': return rankedFinishRejections.some(reason => reason === value.reason);
    case 'verified':
    case 'disqualified': return isScore(value.score);
    default: return false;
  }
}

export function isDungeonStandings(value: unknown): value is DungeonStandings {
  return isPlainRecord(value) && Array.isArray(value.rows) && value.rows.length <= dungeonStandingsLimit
    && (isRuleset(value.ruleset) || (value.ruleset === null && value.rows.length === 0))
    && (value.rulesets === undefined || (Array.isArray(value.rulesets)
      && value.rulesets.every(id => typeof id === 'string' && id.length > 0)
      && (!isRuleset(value.ruleset) || value.rulesets.includes(value.ruleset.id))))
    && value.rows.every(isStanding);
}

export function isPersonalDungeonRecords(value: unknown): value is PersonalDungeonRecords {
  return isPlainRecord(value) && (value.ruleset === null || isRuleset(value.ruleset))
    && (value.best === null || (value.ruleset !== null && isStanding(value.best)))
    && Array.isArray(value.recent) && value.recent.length <= recentRankedFinishesLimit
    && value.recent.every(isRecentFinish);
}
