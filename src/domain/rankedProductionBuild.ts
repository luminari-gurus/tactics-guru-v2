import { CLASS_FEAT_CANDIDATE_VERSION, CLASS_FEAT_TIERS, classFeatCandidates } from '../content/classFeatCandidates';
import { HERO_IDS } from '../content/constants';
import { dungeonIdentity } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { selectedMechanicsVersion, CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID } from './classFeatL10PlaytestProjection';
import { L10_OFFER_CEILING, qualifiedL10Ids } from './classFeatL10Qualification';
import { CLASS_FEAT_MAX_XP, CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS } from './classFeatProgression';
import { RNG_VERSION, RULES_VERSION } from './constants';
import { hashJson } from './contentIdentity';
import { rankedDungeonProductionFeats as pins, playerFeatPins, rankedOfferIds, rangerL4Pins, rangerL4OfferIds,
  fighterL4Pins, fighterL4OfferIds, mageRayPins, mageRayOfferIds, magePairPins, magePairOfferIds, bashPins, bashOfferIds, cleavePins, cleaveOfferIds, manyshotPins, manyshotOfferIds, type Pins } from './rankedDungeonProductionFeats';

const progressionFor = (ids: readonly string[], ceiling: number) => hashJson({
  version: CLASS_FEAT_PROGRESSION_VERSION, thresholds: CLASS_FEAT_XP_THRESHOLDS, maxXp: CLASS_FEAT_MAX_XP,
  awards: HERO_PROGRESSION.awards, hpPerLevel: HERO_PROGRESSION.hpPerLevel, heroes: HERO_IDS,
  candidates: CLASS_FEAT_CANDIDATE_VERSION, ceiling,
  tiers: CLASS_FEAT_TIERS.filter(tier => tier <= ceiling),
  options: classFeatCandidates.filter(candidate => ids.includes(candidate.id))
    .map(({ id, heroId, tier }) => ({ id, heroId, tier })),
});

const progression = progressionFor(qualifiedL10Ids, L10_OFFER_CEILING);
const built = {
  rules: RULES_VERSION, rng: RNG_VERSION, content: hashJson({ dungeonIdentity, progression: HERO_PROGRESSION }),
  mechanics: CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID, progression,
};
export const productionFeatVersions = Object.freeze({
  rules: pins.rulesVersion, rng: pins.rngVersion, content: pins.contentVersion,
  mechanics: pins.mechanicsVersion, progression: pins.progressionVersion,
});

// A matching recording or checkpoint also needs a compatible running build.
export const productionBuildMatches = Object.entries(productionFeatVersions).every(
  ([key, pin]) => built[key as keyof typeof built] === pin,
);

const builds = [
  [playerFeatPins, rankedOfferIds],
  [rangerL4Pins, rangerL4OfferIds],
  [fighterL4Pins, fighterL4OfferIds],
  [mageRayPins, mageRayOfferIds],
  [magePairPins, magePairOfferIds],
  [bashPins, bashOfferIds],
  [cleavePins, cleaveOfferIds],
  [manyshotPins, manyshotOfferIds],
] as const;
const matching = builds.filter(([policy, ids]) =>
  policy.mechanicsVersion === selectedMechanicsVersion(ids) &&
  policy.progressionVersion === progressionFor(ids, policy.offerThrough) &&
  policy.rulesVersion === built.rules && policy.rngVersion === built.rng && policy.contentVersion === built.content);

export function matchesFeatBuild(policy: Pins) {
  return policy === pins ? productionBuildMatches : matching.some(([candidate]) => candidate === policy);
}
