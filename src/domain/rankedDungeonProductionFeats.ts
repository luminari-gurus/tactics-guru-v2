import { dormantFeatBoard, productionFeatBoard } from './rankedDungeonVersions.ts';
import type { HeroId } from '../content/types';
import type { qualifiedL10Ids } from './classFeatL10Qualification';
import type { RankedDungeonReplayInput } from './rankedDungeonReplay';
import { hasShape } from './validation.ts';

// The immutable board ID binds the additional mechanics and progression pins.
// Change identity for any semantic change, including behavior outside recipe data.
export const rankedDungeonProductionFeats = Object.freeze({
  ...dormantFeatBoard,
  mechanicsVersion: 'sha256:e885bbabcf8b99c3e2c284567b3cff5e4b852c65742aee7dd25afb48938ee060',
  progressionVersion: 'sha256:96e9ad0c1b844ce0ddf93b81bbf4ea152af6dc0845140a5545ffa94b24a09e01',
  offerThrough: 10,
} as const);

export const rankedOfferIds = Object.freeze([
  'class-feat:fighter:second-wind', 'class-feat:fighter:taunt',
  'class-feat:ranger:mark-target', 'class-feat:ranger:pinning-shot', 'class-feat:ranger:point-blank-shot',
  'class-feat:mage:frost-snare', 'class-feat:mage:shield',
] as const satisfies readonly (typeof qualifiedL10Ids)[number][]);

// Deferred picks can spend earlier options. Ranger can spend a third entitlement at level 6.
export const playerFeatPins = Object.freeze({
  ...productionFeatBoard,
  mechanicsVersion: 'sha256:81e4358a5dcbbad43ce0ef91e351b77c18dc11a1877483360dfa7451d00dfc32',
  progressionVersion: 'sha256:551cea814f0a943e8b24125735d29310ce22f1a2b1fd467e46d83d5977a6eab3',
  offerThrough: 6,
} as const);
export type Pins = typeof rankedDungeonProductionFeats | typeof playerFeatPins;
export function featPins(id: Pins['id']) {
  return id === playerFeatPins.id ? playerFeatPins : rankedDungeonProductionFeats;
}
export function allowsPick(pins: Pins, id: string, tier: number) {
  return tier <= pins.offerThrough && (pins.id === dormantFeatBoard.id || rankedOfferIds.some(option => option === id));
}

/** Exact descriptor comparison only. No session, admission or replay authority. */
export function readRankedDungeonProductionFeats(value: unknown, pins: Pins = rankedDungeonProductionFeats): Pins | null {
  if (pins !== playerFeatPins && pins !== rankedDungeonProductionFeats) return null;
  return hasShape(value, Object.keys(pins)) && Object.entries(pins).every(([key, pin]) => value[key] === pin)
    ? pins : null;
}

// A choice spends the oldest pending tier for that hero. Earlier unchosen
// options remain available. Derive eligibility and XP from replayed victories.
// Levels continue through 20. Each board limits its own choices.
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
