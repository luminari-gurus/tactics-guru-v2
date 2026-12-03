import { encounterCandidates, type GeneratedMap } from '../map/generate';
import { hashJson } from './contentIdentity';
import { movableExploration, neighbors, visit, EXPLORATION_VERSION, type EncounterPoi, type Exploration } from './exploration';
import { nextUint32, seedRng } from './rng';

// A player step and an enemy wander step can remove two tiles of separation.
// Leave at least two tiles between them after both have moved.
export const DUNGEON_SPAWN_BUFFER = 3;
const GUARDIAN_SLOT = 2;

function pathDistances(map: GeneratedMap, spawn: number): Int32Array {
  const distance = new Int32Array(map.cells.length).fill(-1);
  distance[spawn] = 0;
  const queue = [spawn];
  for (let offset = 0; offset < queue.length; offset++) {
    const current = queue[offset];
    for (const next of neighbors(current, map.width, map.height)) {
      if (map.cells[next] !== 1 || distance[next] !== -1) continue;
      distance[next] = distance[current] + 1;
      queue.push(next);
    }
  }
  return distance;
}

export function freshSafeExploration(seed: number, spawn: number, map: GeneratedMap, encounterCount = 3): Exploration {
  const { width } = map;
  const sx = spawn % width, sy = Math.floor(spawn / width);
  const open = encounterCandidates(map);
  const distance = pathDistances(map, spawn);
  const candidates = open.filter(cell => distance[cell] >= 0 &&
    Math.abs(cell % width - sx) + Math.abs(Math.floor(cell / width) - sy) > DUNGEON_SPAWN_BUFFER);
  // Valid layouts have at least 60 connected tiles. Reserving a radius-three
  // diamond (at most 25) and two stair cells always leaves room for encounters.
  if (candidates.length < encounterCount) throw Error('Insufficient safe encounter cells');
  // Candidates are row-major. Equal path lengths keep the first tile.
  let guardian = candidates[0];
  for (const cell of candidates) if (distance[cell] > distance[guardian]) guardian = cell;
  const available = candidates.filter(cell => cell !== guardian);
  let rng = seedRng(Number.parseInt(hashJson({ seed, policy: 'dungeon-spawn-v1' }).slice(-8), 16));
  let drawn = 0;
  const pois = Array.from({ length: encounterCount }, (_, encounterSlot): EncounterPoi => {
    let cell = guardian;
    if (encounterSlot !== GUARDIAN_SLOT) {
      const draw = nextUint32(rng);
      rng = draw.rng;
      const chosen = drawn + draw.value % (available.length - drawn);
      [available[drawn], available[chosen]] = [available[chosen], available[drawn]];
      cell = available[drawn++];
    }
    return { id: `enemy-${encounterSlot + 1}` as EncounterPoi['id'], kind: 'enemy',
      x: cell % width, y: Math.floor(cell / width), encounterSlot };
  });
  return movableExploration(visit({ version: EXPLORATION_VERSION, pois, revealed: [], visited: [] }, spawn, map),
    seed, 0, 'ready');
}
