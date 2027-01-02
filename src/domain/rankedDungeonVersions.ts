export const rankedDungeonV1 = {
  id: 'ranked-dungeon-v1',
  encounterPolicy: 'dungeon-encounters-v6',
  replayVersion: 1,
  rulesVersion: 6,
  rngVersion: 1,
  contentVersion: 'sha256:d47619aa3feb502d1470776cd34a9a04276aa281a1e69b02a6e23de6f14d65dc',
  scoringVersion: 'floors-then-battles-v1',
} as const;

export const rankedDungeonV2 = {
  ...rankedDungeonV1,
  id: 'ranked-dungeon-v2',
  encounterPolicy: 'dungeon-encounters-v7',
} as const;

// The production feat board has its own replay decoder. Keep it out of the v1 replay resolver.
export const dormantFeatBoard = Object.freeze({
  ...rankedDungeonV2, id: 'ranked-dungeon-production-feats-l10-v3', replayVersion: 3,
} as const);

// First player board: two Tier 2 options per class plus Point Blank Shot. Never reuse it for a different offer set.
export const productionFeatBoard = Object.freeze({
  ...rankedDungeonV2, id: 'ranked-dungeon-feats-seven-v1', replayVersion: 3,
} as const);

// Internal replay only. Deliberately absent from playableDungeonRuleset.
export const rangerL4Board = Object.freeze({
  ...productionFeatBoard, id: 'ranked-dungeon-feats-ranger-l4-v1',
} as const);

// Internal successor only. No level-four board accepts public enrollment.
export const fighterL4Board = Object.freeze({
  ...productionFeatBoard, id: 'ranked-dungeon-feats-fighter-l4-v1',
} as const);

export const mageRayBoard = Object.freeze({
  ...productionFeatBoard, id: 'ranked-dungeon-feats-mage-ray-v1',
} as const);

export const magePairBoard = Object.freeze({
  ...productionFeatBoard, id: 'ranked-dungeon-feats-mage-pair-v1',
} as const);

export const bashBoard = Object.freeze({
  ...productionFeatBoard, id: 'ranked-dungeon-feats-driving-bash-v1',
} as const);

export const cleaveBoard = Object.freeze({
  ...productionFeatBoard, id: 'ranked-dungeon-feats-cleave-v1',
} as const);

export const manyshotBoard = Object.freeze({
  ...productionFeatBoard, id: 'ranked-dungeon-feats-manyshot-v1',
} as const);

export function playableDungeonRuleset(id: unknown) {
  return id === productionFeatBoard.id ? productionFeatBoard : rankedDungeonRuleset(id);
}

export const issuedFeatFixtureId = 'ranked-dungeon-feats-l10-v1';

/** v2 plus crafting (#890): seeded material drops on victory piles and gathering nodes on every floor. */
export const rankedDungeonV3 = {
  ...rankedDungeonV2,
  id: 'ranked-dungeon-v3',
  materialLoot: 'material-loot-v1',
  gathering: 'gathering-v1',
} as const;

/** Replay-only until a profile issuer can bind the opening inventory. No public admission or publication. */
export const rankedDungeonV4 = Object.freeze({
  ...rankedDungeonV3, id: 'ranked-dungeon-v4', replayVersion: 4,
} as const);

/** The v3 material contract plus v4 trades and an immutable profile projection.
 * Existing v3/v4 attempts must keep their exact original readers. */
export const rankedDungeonV5 = Object.freeze({
  ...rankedDungeonV4, id: 'ranked-dungeon-v5', replayVersion: 5,
} as const);

/** Private profile board only. The board id pins workshop-v1 and craft-v1. */
export const rankedDungeonV6 = Object.freeze({
  ...rankedDungeonV5, id: 'ranked-dungeon-v6', replayVersion: 6,
} as const);

export function profileRuleset(id: unknown) {
  return id === rankedDungeonV6.id ? rankedDungeonV6 : id === rankedDungeonV5.id ? rankedDungeonV5 : undefined;
}

export function rankedShopRuleset(id: unknown) {
  return id === rankedDungeonV4.id ? rankedDungeonV4 : profileRuleset(id);
}

export type RankedDungeonRulesetPins = typeof rankedDungeonV1 | typeof rankedDungeonV2 | typeof rankedDungeonV3;

export function rankedDungeonRuleset(id: unknown): RankedDungeonRulesetPins | undefined {
  if (id === rankedDungeonV1.id) return rankedDungeonV1;
  if (id === rankedDungeonV2.id) return rankedDungeonV2;
  if (id === rankedDungeonV3.id) return rankedDungeonV3;
}
