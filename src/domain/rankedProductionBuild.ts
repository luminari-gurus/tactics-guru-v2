import { CLASS_FEAT_CANDIDATE_VERSION, CLASS_FEAT_TIERS, classFeatCandidates } from '../content/classFeatCandidates';
import { HERO_IDS } from '../content/constants';
import { dungeonIdentity } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID } from './classFeatL10PlaytestProjection';
import { L10_OFFER_CEILING, qualifiedL10Ids } from './classFeatL10Qualification';
import { CLASS_FEAT_MAX_XP, CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS } from './classFeatProgression';
import { RNG_VERSION, RULES_VERSION } from './constants';
import { hashJson } from './contentIdentity';
import { rankedDungeonProductionFeats as pins } from './rankedDungeonProductionFeats';

const progression = hashJson({
  version: CLASS_FEAT_PROGRESSION_VERSION, thresholds: CLASS_FEAT_XP_THRESHOLDS, maxXp: CLASS_FEAT_MAX_XP,
  awards: HERO_PROGRESSION.awards, hpPerLevel: HERO_PROGRESSION.hpPerLevel, heroes: HERO_IDS,
  candidates: CLASS_FEAT_CANDIDATE_VERSION, ceiling: L10_OFFER_CEILING,
  tiers: CLASS_FEAT_TIERS.filter(tier => tier <= L10_OFFER_CEILING),
  options: classFeatCandidates.filter(candidate => qualifiedL10Ids.some(id => id === candidate.id))
    .map(({ id, heroId, tier }) => ({ id, heroId, tier })),
});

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
