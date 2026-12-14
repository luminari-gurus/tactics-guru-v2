import type { LocalDungeonFeatSnapshot } from '../domain/localDungeonFeatEnvelope';

export const LOCAL_DUNGEON_FEAT_TEST_MAX_DEPTH=6;

export function isLocalDungeonFeatTestDepth(world:LocalDungeonFeatSnapshot['world']) {
  return world.depth>=1 && world.depth<=LOCAL_DUNGEON_FEAT_TEST_MAX_DEPTH && world.depth===world.floors.length;
}
