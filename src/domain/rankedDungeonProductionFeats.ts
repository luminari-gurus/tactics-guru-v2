import { dormantFeatBoard, productionFeatBoard, rangerL4Board, fighterL4Board, mageRayBoard, magePairBoard, bashBoard, cleaveBoard, manyshotBoard } from './rankedDungeonVersions.ts';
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

export const rangerL4OfferIds = Object.freeze([...rankedOfferIds, 'class-feat:ranger:rapid-shot'] as const);
export const rangerL4Pins = Object.freeze({
  ...rangerL4Board,
  mechanicsVersion: 'sha256:90f2b3a309ecaf82187725b24837443842658349bee7abf852a8d18eb58a62f7',
  progressionVersion: 'sha256:369f348a1ff43c281999628314571f9bf9c98a0d0ef783ac07d9d2285d47e240',
  offerThrough: 6,
} as const);

export const fighterL4OfferIds = Object.freeze([...rangerL4OfferIds,
  'class-feat:fighter:power-attack', 'class-feat:fighter:total-defense'] as const);
export const fighterL4Pins = Object.freeze({
  ...fighterL4Board,
  mechanicsVersion: 'sha256:3e005788bf67b2e7f49f58a433c5d17c6fe161764333e60a63230feb4930ef78',
  progressionVersion: 'sha256:71146f2f5e7793698e8c3f5fd3e7adb6c83eb37e4a0a1687948763feb0db07ba',
  offerThrough: 6,
} as const);

export const mageRayOfferIds = Object.freeze([...fighterL4OfferIds, 'class-feat:mage:scorching-ray'] as const);
export const mageRayPins = Object.freeze({
  ...mageRayBoard,
  mechanicsVersion: 'sha256:2026c04dfdd8cf0f88563b597b5a4fd10e334addf8c3000eea2742d108c24c89',
  progressionVersion: 'sha256:be20c6f2d5ca499a14c307fb433012138a2e4957023063170819341750eb7f34',
  offerThrough: 6,
} as const);

export const magePairOfferIds = Object.freeze([...mageRayOfferIds, 'class-feat:mage:false-life'] as const);
export const magePairPins = Object.freeze({
  ...magePairBoard,
  mechanicsVersion: 'sha256:e31312dec223b6c3f0e88d47fe0f874a4d5ea3db33d442d640ad0512025ba3d0',
  progressionVersion: 'sha256:0a94f39eb30b64ddc3926fc531c57218929e6b013240ac033c28510bc7277aa7',
  offerThrough: 6,
} as const);

export const bashOfferIds = Object.freeze([...magePairOfferIds, 'class-feat:fighter:driving-bash'] as const);
export const bashPins = Object.freeze({
  ...bashBoard,
  mechanicsVersion: 'sha256:9fdc6ddf1a76c3376703b9b47ddfdb59567cfcd332ba677bd9e297dc5e5ee886',
  progressionVersion: 'sha256:84cb52f4e268d2598b58602473ae006a440c4f5c5598c09898dcc75a336dc09b',
  offerThrough: 6,
} as const);

export const cleaveOfferIds = Object.freeze([...bashOfferIds, 'class-feat:fighter:cleave'] as const);
export const cleavePins = Object.freeze({
  ...cleaveBoard,
  mechanicsVersion: 'sha256:5964efb216b911b3d74363187330a6f4f1867fd3caab5bd92b4dea30867bcfc3',
  progressionVersion: 'sha256:43001f28783ec1ea4130d7ed2d86019055b27ae3bc7fd7c70436051f725906cf',
  offerThrough: 6,
} as const);

export const manyshotOfferIds = Object.freeze([...cleaveOfferIds, 'class-feat:ranger:manyshot'] as const);
export const manyshotPins = Object.freeze({
  ...manyshotBoard,
  mechanicsVersion: 'sha256:96f642413714dc3e3c7009e68de427e72edffb4759d38a08b49bf96ca293ed5d',
  progressionVersion: 'sha256:6d4e30a573cbb3d9f2750bcbc15692a4f1bb16663ea233af03d1e98b37511fbe',
  offerThrough: 6,
} as const);

export type OfferPins = typeof playerFeatPins | typeof rangerL4Pins | typeof fighterL4Pins | typeof mageRayPins | typeof magePairPins | typeof bashPins | typeof cleavePins | typeof manyshotPins;
export type Pins = typeof rankedDungeonProductionFeats | OfferPins;
export function featPins(id: string | undefined) {
  if (id === manyshotPins.id) return manyshotPins;
  if (id === cleavePins.id) return cleavePins;
  if (id === bashPins.id) return bashPins;
  if (id === magePairPins.id) return magePairPins;
  if (id === mageRayPins.id) return mageRayPins;
  if (id === fighterL4Pins.id) return fighterL4Pins;
  if (id === rangerL4Pins.id) return rangerL4Pins;
  return id === playerFeatPins.id ? playerFeatPins : rankedDungeonProductionFeats;
}
export function allowsPick(pins: Pins, id: string, tier: number) {
  if (pins === manyshotPins) return tier <= pins.offerThrough && manyshotOfferIds.some(option => option === id);
  if (pins === cleavePins) return tier <= pins.offerThrough && cleaveOfferIds.some(option => option === id);
  if (pins === bashPins) return tier <= pins.offerThrough && bashOfferIds.some(option => option === id);
  if (pins === magePairPins) return tier <= pins.offerThrough && magePairOfferIds.some(option => option === id);
  if (pins === mageRayPins) return tier <= pins.offerThrough && mageRayOfferIds.some(option => option === id);
  const options = pins === fighterL4Pins ? fighterL4OfferIds : pins === rangerL4Pins ? rangerL4OfferIds : rankedOfferIds;
  return tier <= pins.offerThrough && (pins.id === dormantFeatBoard.id || options.some(option => option === id));
}

/** Exact descriptor comparison only. No session, admission or replay authority. */
export function readRankedDungeonProductionFeats(value: unknown, pins: Pins = rankedDungeonProductionFeats): Pins | null {
  if (pins !== manyshotPins && pins !== cleavePins && pins !== bashPins && pins !== magePairPins && pins !== mageRayPins && pins !== fighterL4Pins && pins !== rangerL4Pins &&
      pins !== playerFeatPins && pins !== rankedDungeonProductionFeats) return null;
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
