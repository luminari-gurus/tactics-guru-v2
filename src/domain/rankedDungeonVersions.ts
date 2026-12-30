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

// Reserved for isolated fixture queues. Never resolve this as a live ruleset.
export const productionFeatFixtureId = 'ranked-dungeon-production-feats-l10-v3';
export const issuedFeatFixtureId = 'ranked-dungeon-feats-l10-v1';

/** v2 plus crafting (#890): seeded material drops on victory piles and gathering nodes on every floor. */
export const rankedDungeonV3 = {
  ...rankedDungeonV2,
  id: 'ranked-dungeon-v3',
  materialLoot: 'material-loot-v1',
  gathering: 'gathering-v1',
} as const;

export type RankedDungeonRulesetPins = typeof rankedDungeonV1 | typeof rankedDungeonV2 | typeof rankedDungeonV3;

export function rankedDungeonRuleset(id: unknown): RankedDungeonRulesetPins | undefined {
  if (id === rankedDungeonV1.id) return rankedDungeonV1;
  if (id === rankedDungeonV2.id) return rankedDungeonV2;
  if (id === rankedDungeonV3.id) return rankedDungeonV3;
}
