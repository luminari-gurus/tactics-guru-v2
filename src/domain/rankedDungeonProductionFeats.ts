import { productionFeatFixtureId } from './rankedDungeonVersions';
import type { HeroId } from '../content/types';
import type { qualifiedL10Ids } from './classFeatL10Qualification';
import type { RankedDungeonReplayInput } from './rankedDungeonReplay';
import { hasShape } from './validation';

// Dormant v2 successor. Never register this descriptor for issuance or verification
// until the entire run can be saved, resumed and replayed under these pins.
// Change identity for any semantic change, including behavior outside recipe data.
export const rankedDungeonProductionFeats = Object.freeze({
  id: productionFeatFixtureId,
  encounterPolicy: 'dungeon-encounters-v7',
  replayVersion: 3,
  rulesVersion: 6,
  rngVersion: 1,
  contentVersion: 'sha256:d47619aa3feb502d1470776cd34a9a04276aa281a1e69b02a6e23de6f14d65dc',
  scoringVersion: 'floors-then-battles-v1',
  mechanicsVersion: 'sha256:e885bbabcf8b99c3e2c284567b3cff5e4b852c65742aee7dd25afb48938ee060',
  progressionVersion: 'sha256:96e9ad0c1b844ce0ddf93b81bbf4ea152af6dc0845140a5545ffa94b24a09e01',
  offerThrough: 10,
} as const);

type Pins = typeof rankedDungeonProductionFeats;

/** Exact descriptor comparison only. No session, admission or replay authority. */
export function readRankedDungeonProductionFeats(value: unknown): Pins | null {
  const pins = rankedDungeonProductionFeats;
  return hasShape(value, Object.keys(pins)) && Object.entries(pins).every(([key, pin]) => value[key] === pin)
    ? pins : null;
}

// A choice spends the oldest pending tier for that hero. Earlier unchosen
// options remain available. Derive eligibility and XP from replayed victories.
// Levels continue through 20 but no further picks accrue after level 10.
export type RankedFeatDecision = {
  readonly type: 'feat';
  readonly heroId: HeroId;
  readonly earnedTier: 2 | 4 | 6 | 8 | 10;
  readonly candidateId: (typeof qualifiedL10Ids)[number];
};

/** Ordered v2 inputs plus between-battle decisions. Each choice consumes one
 * input under the existing replay limits. No client ledger, grants or totals. */
export interface RankedProductionFeatReplay {
  readonly version: Pins['replayVersion'];
  readonly rulesetId: Pins['id'];
  readonly encounterPolicy: Pins['encounterPolicy'];
  readonly versions: {
    readonly rules: Pins['rulesVersion'];
    readonly rng: Pins['rngVersion'];
    readonly content: Pins['contentVersion'];
    readonly mechanics: Pins['mechanicsVersion'];
    readonly progression: Pins['progressionVersion'];
  };
  readonly runId: string;
  readonly seed: number;
  readonly inputs: readonly (RankedDungeonReplayInput | RankedFeatDecision)[];
}
