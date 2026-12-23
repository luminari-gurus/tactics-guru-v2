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
export const issuedFeatFixtureId = 'ranked-dungeon-feats-l10-v1';

export function rankedDungeonRuleset(id: unknown) {
  if (id === rankedDungeonV1.id) return rankedDungeonV1;
  if (id === rankedDungeonV2.id) return rankedDungeonV2;
}
