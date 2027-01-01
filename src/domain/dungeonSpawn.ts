import { encounterCandidates, sizedFallbackCells, type GeneratedMap } from '../map/generate';
import { hashJson } from './contentIdentity';
import { VAULT_DUNGEON_SLOT } from './dungeonEncounters';
import { movableExploration, neighbors, visit, EXPLORATION_VERSION, type EncounterPoi, type Exploration } from './exploration';
import { WORKSHOPS } from '../content/recipes';
import { MATERIAL_SHOP } from './materialTrade';
import { nextUint32, seedRng } from './rng';

// A player step and an enemy wander step can remove two tiles of separation.
// Leave at least two tiles between them after both have moved.
export const DUNGEON_SPAWN_BUFFER = 3;
const GUARDIAN_SLOT = 2;
const fixedSpawns = new WeakMap<GeneratedMap, {
  seed: number; spawn: number; encounterCount: number; pois: readonly EncounterPoi[];
}>();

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

/** A vault may occupy a tile only if its removal leaves the rest of the floor connected. */
function articulationTiles(map: GeneratedMap, spawn: number): Uint8Array {
  const blockers = new Uint8Array(map.cells.length);
  const edgesSeen = new Uint8Array(map.cells.length);
  const entered = new Uint32Array(map.cells.length);
  const reachableAncestor = new Uint32Array(map.cells.length);
  const stack = [spawn];
  // encounterCandidates already checked the wall border, so these offsets cannot wrap.
  const offsets = [-map.width, 1, map.width, -1];
  let time = 1;
  entered[spawn] = reachableAncestor[spawn] = time;
  while (stack.length) {
    const cell = stack[stack.length - 1];
    const parent = stack[stack.length - 2];
    if (edgesSeen[cell] === offsets.length) {
      stack.pop();
      if (parent === undefined) break; // The root is reserved for arrival.
      if (reachableAncestor[cell] >= entered[parent]) blockers[parent] = 1;
      reachableAncestor[parent] = Math.min(reachableAncestor[parent], reachableAncestor[cell]);
      continue;
    }
    const next = cell + offsets[edgesSeen[cell]++];
    if (next === parent || map.cells[next] !== 1) continue;
    if (entered[next]) {
      reachableAncestor[cell] = Math.min(reachableAncestor[cell], entered[next]);
      continue;
    }
    entered[next] = reachableAncestor[next] = ++time;
    stack.push(next);
  }
  return blockers;
}

function trySafeEncounterPois(seed: number, spawn: number, map: GeneratedMap, encounterCount: number): readonly EncounterPoi[] | null {
  const cached = fixedSpawns.get(map);
  if (cached?.seed === seed && cached.spawn === spawn && cached.encounterCount === encounterCount) return cached.pois;
  const { width } = map;
  const sx = spawn % width, sy = Math.floor(spawn / width);
  const open = encounterCandidates(map);
  const distance = pathDistances(map, spawn);
  const candidates = open.filter(cell => distance[cell] >= 0 &&
    Math.abs(cell % width - sx) + Math.abs(Math.floor(cell / width) - sy) > DUNGEON_SPAWN_BUFFER);
  // Valid layouts have at least 60 connected tiles. Reserving a radius-three
  // diamond (at most 25) and two stair cells always leaves room for encounters.
  if (candidates.length < encounterCount) return null;
  // Candidates are row-major. Equal path lengths keep the first tile.
  let guardian = candidates[0];
  for (const cell of candidates) if (distance[cell] > distance[guardian]) guardian = cell;
  let available = candidates.filter(cell => cell !== guardian);
  let rng = seedRng(Number.parseInt(hashJson({ seed, policy: 'dungeon-spawn-v1' }).slice(-8), 16));
  let vault: number | undefined;
  if (encounterCount > VAULT_DUNGEON_SLOT) {
    const blockers = articulationTiles(map, spawn);
    const bypassable = available.filter(cell => !blockers[cell]);
    if (!bypassable.length) return null;
    const draw = nextUint32(rng);
    rng = draw.rng;
    vault = bypassable[draw.value % bypassable.length];
    available = available.filter(cell => cell !== vault);
  }
  let drawn = 0;
  const pois = Array.from({ length: encounterCount }, (_, encounterSlot): EncounterPoi => {
    let cell = guardian;
    if (encounterSlot === VAULT_DUNGEON_SLOT) {
      cell = vault!;
    } else if (encounterSlot !== GUARDIAN_SLOT) {
      const draw = nextUint32(rng);
      rng = draw.rng;
      const chosen = drawn + draw.value % (available.length - drawn);
      [available[drawn], available[chosen]] = [available[chosen], available[drawn]];
      cell = available[drawn++];
    }
    return Object.freeze({ id: `enemy-${encounterSlot + 1}` as EncounterPoi['id'], kind: 'enemy',
      x: cell % width, y: Math.floor(cell / width), encounterSlot });
  });
  if (Object.isFrozen(map) && Object.isFrozen(map.cells)) {
    fixedSpawns.set(map, { seed, spawn, encounterCount, pois: Object.freeze(pois) });
  }
  return pois;
}

/** Use the existing rectangular fallback when a stationary vault would cut off the floor. */
export function vaultFloorGeometry(map: GeneratedMap): GeneratedMap {
  if (trySafeEncounterPois(map.seed, map.cells.indexOf(1), map, VAULT_DUNGEON_SLOT + 1)) return map;
  const cells = Object.freeze(sizedFallbackCells(map.width, map.height, map.type === 'arena'));
  return Object.freeze({ ...map, cells, fallback: true });
}

/** Save validation can reuse placements on the same immutable floor geometry. */
export function safeEncounterPois(seed: number, spawn: number, map: GeneratedMap, encounterCount: number): readonly EncounterPoi[] {
  const pois = trySafeEncounterPois(seed, spawn, map, encounterCount);
  if (!pois) throw Error('Insufficient safe encounter cells');
  return pois;
}

export function freshSafeExploration(seed: number, spawn: number, map: GeneratedMap, encounterCount: number): Exploration {
  const pois = safeEncounterPois(seed, spawn, map, encounterCount).map(poi => ({ ...poi }));
  return movableExploration(visit({ version: EXPLORATION_VERSION, pois, revealed: [], visited: [] }, spawn, map),
    seed, 0, 'ready');
}

/** Stable after combat or harvesting. Only initial positions and fixed sites reserve cells. */
export function planShop(map: GeneratedMap, upstairs: number, reserved: ReadonlySet<number>): number | null {
  const seed = Number.parseInt(hashJson({ policy: MATERIAL_SHOP, seed: map.seed }).slice(-8), 16);
  return placeService(map, upstairs, reserved, nextUint32(seedRng(seed)).value);
}

export function planWorkshop(map: GeneratedMap, upstairs: number, reserved: ReadonlySet<number>): number | null {
  const seed = Number.parseInt(hashJson({ policy: WORKSHOPS, seed: map.seed }).slice(-8), 16);
  const presence = nextUint32(seedRng(seed));
  return presence.value < 2 ** 31 ? placeService(map, upstairs, reserved, nextUint32(presence.rng).value) : null;
}

function placeService(map: GeneratedMap, upstairs: number, reserved: ReadonlySet<number>, draw: number) {
  const distances = pathDistances(map, upstairs);
  const candidates: number[] = [];
  for (let cell = 0; cell < distances.length; cell++)
    if (distances[cell] > 0 && !reserved.has(cell)) candidates.push(cell);
  if (!candidates.length) return null;
  return candidates[Math.floor(draw * candidates.length / 2 ** 32)];
}
