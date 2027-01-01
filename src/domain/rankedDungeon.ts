import { WORKSHOPS } from '../content/recipes.ts';
import { profileRuleset, rankedDungeonV6 } from './rankedDungeonVersions.ts';
import { GEAR_RARITY_VERSION } from '../content/gearRarity.ts';
import type { ShopBalance, ProfileOpening } from './shopBalance';
import type { DungeonState } from './dungeon';
import type { DungeonEncounterPolicy } from './dungeonEncounters';
import { dungeonProgressStats } from './runStats.ts';

export type RankedDungeonScore = ReturnType<typeof dungeonProgressStats>;

export interface RankedDungeonStart {
  readonly playerId: string | null;
  readonly optedIn: boolean;
  readonly entry: 'production-full-dungeon' | 'other';
  readonly origin: 'new' | 'existing-save';
}

/** Apply at attempt issuance. The caller supplies the authenticated account and entry point. */
export function canAdmitRankedDungeon(start: RankedDungeonStart): boolean {
  return !!start.playerId && start.optedIn && start.entry === 'production-full-dungeon' && start.origin === 'new';
}

export interface RankedDungeonRuleset {
  readonly id: string;
  readonly encounterPolicy: DungeonEncounterPolicy;
  /** Crafting pins (ranked v3+). Absent pins mean the run has no material drops or gathering nodes. */
  readonly materialLoot?: string | null;
  readonly gathering?: string | null;
}

/** The dungeon's rule flags are exactly those its ranked ruleset pins. */
export function matchesRankedRuleset(state: Pick<DungeonState, 'encounterPolicy' | 'materialLoot' | 'gathering' | 'victoryRecovery' | 'gearRarity' | 'profileStash' | 'workshops'>,
  ruleset: Omit<RankedDungeonRuleset, 'id'> & { id?: string }): boolean {
  const profile = profileRuleset(ruleset.id);
  return state.victoryRecovery === undefined && state.gearRarity === (profile ? GEAR_RARITY_VERSION : undefined) &&
    state.profileStash === profile?.id && state.workshops === (profile === rankedDungeonV6 ? WORKSHOPS : undefined) &&
    state.encounterPolicy === ruleset.encounterPolicy && state.materialLoot === (ruleset.materialLoot ?? undefined) &&
    state.gathering === (ruleset.gathering ?? undefined);
}

/** An issued attempt binds a fresh dungeon identity for its whole lifetime. */
export interface RankedDungeonAttempt {
  /** Immutable from the issuing profile. Present only on the material shop board. */
  readonly shopOpening?: ShopBalance | ProfileOpening;
  readonly playerId: string;
  readonly runId: string;
  readonly seed: number;
  readonly rulesetId: string;
  readonly status: 'open' | 'abandoned' | 'replaced' | 'finished';
}

/** Use only a trusted attempt and the terminal state produced by verification. */
export function scoreRankedDungeon(
  state: DungeonState, attempt: RankedDungeonAttempt | null, playerId: string | null, ruleset: RankedDungeonRuleset,
): RankedDungeonScore | null {
  if (state.phase !== 'defeat' || !attempt || attempt.status !== 'open' || !playerId ||
    attempt.playerId !== playerId || attempt.rulesetId !== ruleset.id || attempt.runId !== state.id ||
    attempt.seed !== state.seed || !matchesRankedRuleset(state, ruleset)) return null;
  return dungeonProgressStats(state);
}

/** Compare progress only so presentation tie-breaks do not split shared ranks. */
export function compareRankedDungeonScores(a: RankedDungeonScore, b: RankedDungeonScore): number {
  return b.floorsCleared - a.floorsCleared || b.battlesWon - a.battlesWon;
}

export interface AcceptedRankedDungeonResult extends RankedDungeonScore {
  readonly playerId: string;
  readonly runId: string;
  readonly rulesetId: string;
  /** Server acceptance order when acceptance timestamps differ. */
  readonly acceptedAt: number;
}

function compareAcceptedResults(a: AcceptedRankedDungeonResult, b: AcceptedRankedDungeonResult): number {
  return compareRankedDungeonScores(a, b) || a.acceptedAt - b.acceptedAt ||
    (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0);
}

/** Project one board from immutable verified results. */
export function rankDungeonResults(results: readonly AcceptedRankedDungeonResult[], rulesetId: string):
  readonly (AcceptedRankedDungeonResult & { readonly rank: number })[] {
  const bests = new Map<string, AcceptedRankedDungeonResult>();
  for (const result of results) {
    if (result.rulesetId !== rulesetId) continue;
    const best = bests.get(result.playerId);
    if (!best || compareAcceptedResults(result, best) < 0) bests.set(result.playerId, result);
  }
  let rank = 0;
  return [...bests.values()].sort(compareAcceptedResults).map((result, index, sorted) => {
    if (index === 0 || compareRankedDungeonScores(result, sorted[index - 1]) !== 0) rank = index + 1;
    return { ...result, rank };
  });
}
