import { DUNGEON_VICTORY_RECOVERY, floorMap, freshDungeon, type DungeonState } from '../domain/dungeon';
import { DUNGEON_ENCOUNTER_POLICY } from '../domain/dungeonEncounters';
import { movableExploration, visit } from '../domain/exploration';
import { createDungeonStorage } from '../persistence/dungeonStorage';
import type { RunStorageAccess } from '../persistence/runStorage';

export const TUTORIAL_PREFIX = 'tactics-guru:tutorial:v1:';

/** Include checkpoints, end receipts and pending clocks in the isolation boundary. */
export function tutorialStorage(access: () => RunStorageAccess = () => window.localStorage) {
  return createDungeonStorage(() => ({
    getItem: key => access().getItem(TUTORIAL_PREFIX + key),
    setItem: (key, text) => access().setItem(TUTORIAL_PREFIX + key, text),
    removeItem: key => access().removeItem(TUTORIAL_PREFIX + key),
  }));
}

/**
 * The scouts secured the middle encounter before handing the party to the player.
 * This forest seed gives the two authored fights, a Healing Draught on the first
 * player victory and a walkable eastward approach to the stairs. No new save schema.
 */
export function freshDungeonTutorial(id: string): DungeonState {
  const state = freshDungeon(id, 648, DUNGEON_ENCOUNTER_POLICY, true);
  const floor = state.floors[0], { descriptor } = floor, map = floorMap(descriptor);
  const exit = descriptor.downstairs, position = exit - 4;
  const exploration = movableExploration(floor.exploration, descriptor.seed, 0, 'ready');
  const cells = [exit - 2, exit - 5, exit - 1];
  const pois = exploration.pois.map((poi, index) => ({
    ...poi, x: cells[index] % map.width, y: Math.floor(cells[index] / map.width),
  }));
  return {
    ...state, victoryRecovery: DUNGEON_VICTORY_RECOVERY,
    floors: [{
      descriptor, position, completed: 1,
      exploration: visit({ ...exploration, pois, cleared: [1], visited: [], revealed: [] }, position, map),
    }],
  };
}
