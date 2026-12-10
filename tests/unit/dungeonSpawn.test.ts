import { assert, expect, it, vi } from 'vitest';
import {
  currentFloor, dungeonBattle, dungeonSeed, floorDescriptor, floorMap, FloorCache, freshDungeon, freshLocalDungeon, readDungeon, stepDungeon, travelDungeon, type DungeonState,
} from '../../src/domain/dungeon';
import { CURRENT_DUNGEON_ENCOUNTER_POLICY, ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY, hasOptionalVault, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY } from '../../src/domain/dungeonEncounters';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { DUNGEON_SPAWN_BUFFER, freshSafeExploration } from '../../src/domain/dungeonSpawn';
import { encounterPois, freshExploration, neighbors, poiCell } from '../../src/domain/exploration';
import { BIOMES } from '../../src/map/biomes';
import { generateMap, sizedLayoutOrFallback, type GeneratedMap, type MapCell } from '../../src/map/generate';
import * as mapGeneration from '../../src/map/generate';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions';
import { atCell, atDownstairs, clearedLocalFloorFixture } from '../helpers/dungeonFixtures';

const manhattan = (a: number, b: number, width: number) =>
  Math.abs(a % width - b % width) + Math.abs(Math.floor(a / width) - Math.floor(b / width));

function walkableDistances(map: GeneratedMap, spawn: number, blocked?: number): Map<number, number> {
  const path = new Map([[spawn, 0]]);
  for (const [tile, distance] of path) {
    for (const next of neighbors(tile, map.width, map.height)) {
      if (next !== blocked && map.cells[next] && !path.has(next)) path.set(next, distance + 1);
    }
  }
  return path;
}

function assertPlacement(map: GeneratedMap, seed = map.seed, encounterCount = 3) {
  const spawn = map.cells.indexOf(1), exit = map.cells.lastIndexOf(1);
  const exploration = freshSafeExploration(seed, spawn, map, encounterCount);
  expect(freshSafeExploration(seed, spawn, map, encounterCount)).toEqual(exploration);
  const positions = exploration.pois.map(poi => poiCell(poi, map.width));
  expect(new Set(positions).size).toBe(encounterCount);

  const path = walkableDistances(map, spawn);
  for (const position of positions) {
    expect(path.has(position)).toBe(true);
    expect(position).not.toBe(exit);
    expect(manhattan(position, spawn, map.width)).toBeGreaterThan(DUNGEON_SPAWN_BUFFER);
  }
  expect(path.has(exit)).toBe(true);
  const ranked = [...path].filter(([tile]) => tile !== exit &&
    manhattan(tile, spawn, map.width) > DUNGEON_SPAWN_BUFFER)
    .sort(([a, da], [b, db]) => db - da || a - b);
  expect(positions[2]).toBe(ranked[0][0]);
  if (encounterCount === 4) {
    expect(walkableDistances(map, spawn, positions[3]).size).toBe(path.size - 1);
  }
  return positions[2];
}

function restore(state: DungeonState): DungeonState {
  const encoded = encodeDungeon(state);
  assert(encoded.ok);
  const decoded = decodeDungeon(encoded.text);
  assert(decoded.ok);
  expect(decoded.state).toEqual(state);
  return decoded.state;
}

const step = (state: DungeonState, destination: number) =>
  stepDungeon(state, { id: state.id, depth: state.depth, revision: state.revision, destination });

function assertSafeFirstStep(state: DungeonState) {
  const floor = currentFloor(state), map = floorMap(floor.descriptor);
  expect(floor.exploration).toEqual(freshSafeExploration(floor.descriptor.seed, floor.position, map, floor.descriptor.encounters.length));
  const legal = neighbors(floor.position, map.width, map.height).filter(tile => map.cells[tile]);
  expect(legal.length).toBeGreaterThan(0);
  const reloaded = restore(state);
  for (const tile of legal) {
    const result = step(state, tile);
    assert(result.ok);
    expect(step(reloaded, tile)).toEqual(result);
    expect(result.state.phase).toBe('ready');
    const after = currentFloor(result.state);
    expect(after.position).toBe(tile);
    expect(after.exploration.movement!.step).toBe(1);
    expect(after.exploration.pois.slice(1)).toEqual(floor.exploration.pois.slice(1));
    for (const poi of after.exploration.pois) expect(manhattan(poiCell(poi, map.width), tile, map.width)).toBeGreaterThan(1);
    restore(result.state);
  }
}

it('maximizes traversable guardian distance with a deterministic row-major tie-break', () => {
  const cells = Array<MapCell>(400).fill(0);
  // Four long corridors connected at alternating ends. Geometrically distant
  // tiles on the first corridor are much closer than the far end of the route.
  for (const row of [1, 3, 5, 7]) cells.fill(1, row * 20 + 1, row * 20 + 19);
  for (const cell of [58, 81, 138]) cells[cell] = 1;
  const winding: GeneratedMap = { ...generateMap(0), cells };
  expect(assertPlacement(winding)).toBe(141);
  // A second connector creates a loop where the vault can sit off the critical route.
  cells[137] = 1;
  expect(assertPlacement(winding, 0, 4)).toBe(141);

  const candidate = Array<MapCell>(400).fill(0);
  const fallback = sizedLayoutOrFallback(candidate, 20, false);
  expect(fallback.fallback).toBe(true);
  const constrained: GeneratedMap = { ...generateMap(0, 'sector-graph'), ...fallback };
  expect(assertPlacement(constrained, 0, 4)).toBe(150);
});

it('places reachable encounters across every current biome and playable floor profile', () => {
  const biomes = new Set(), profiles = new Set();
  for (const seed of [0, 1, 19, 0xffffffff]) {
    for (const depth of [1, 2, 3, 4, 5, 9]) {
      const floor = floorDescriptor(seed, depth, undefined, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY);
      const map = floorMap(floor);
      biomes.add(floor.biome);
      profiles.add(floor.generator);
      assertPlacement(map, floor.seed, floor.encounters.length);
    }
  }
  expect(biomes).toEqual(new Set(BIOMES.map(biome => biome.version)));
  expect(profiles).toEqual(new Set(['rooms-v1', 'arena-v1', 'sector-graph-v1']));
});

it.each(['sector-graph-v1', 'arena-v1'] as const)('recreates a local %s start without changing encounter or battle seeds', generator => {
  const policy = OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY;
  const seeds = Array.from({ length: 32 }, (_, seed) => seed);
  for (const vault of [false, true]) {
    const seed = seeds.find(candidate => hasOptionalVault(candidate, 1, policy) === vault);
    assert(seed !== undefined);
    const defaultRun = freshLocalDungeon('layout-default', seed);
    expect(currentFloor(defaultRun).descriptor.generator).toBe('rooms-v1');
    const selected = freshLocalDungeon('layout-selected', seed, generator);
    const descriptor = currentFloor(selected).descriptor;
    const map = floorMap(descriptor);
    expect(descriptor.generator).toBe(generator);
    expect(descriptor.seed).toBe(currentFloor(defaultRun).descriptor.seed);
    expect(descriptor.mapHash).not.toBe(currentFloor(defaultRun).descriptor.mapHash);
    expect(descriptor.encounters).toEqual(currentFloor(defaultRun).descriptor.encounters);
    expect(descriptor.encounters).toHaveLength(vault ? 4 : 3);
    expect(dungeonBattle(selected)?.state).toEqual(dungeonBattle(defaultRun)?.state);
    expect(dungeonBattle(selected)).not.toBeNull();
    assertPlacement(map, descriptor.seed, descriptor.encounters.length);
    assertSafeFirstStep(selected);
    expect(floorMap(currentFloor(restore(selected)).descriptor, new FloorCache())).toEqual(map);
  }
});

it('uses deterministic fallback geometry when a vault cannot fit without blocking the floor', () => {
  const seed = Array.from({ length: 16 }, (_, index) => 10_000 + index)
    .find(candidate => hasOptionalVault(candidate, 1, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY));
  assert(seed !== undefined);
  const floorSeed = dungeonSeed(seed, 1, 'floor');
  const cells = Array<MapCell>(400).fill(0);
  for (const row of [1, 3, 5, 7, 9]) cells.fill(1, row * 20 + 1, row * 20 + 19);
  for (const connector of [58, 81, 138, 161]) cells[connector] = 1;
  const corridor = { ...generateMap(floorSeed), cells, fallback: false };
  expect(sizedLayoutOrFallback(cells, 20, false)).toEqual({ cells, fallback: false });
  assertPlacement(corridor);

  const generate = vi.spyOn(mapGeneration, 'generateFrozenMap').mockReturnValue(corridor);
  try {
    const state = freshLocalDungeon('vault-corridor-fallback', seed);
    const descriptor = currentFloor(state).descriptor;
    const cache = new FloorCache();
    const map = floorMap(descriptor, cache);
    expect(map.fallback).toBe(true);
    expect(floorMap(descriptor, new FloorCache())).toEqual(map);
    assertPlacement(map, floorSeed, 4);
    assertSafeFirstStep(state);

    const previous = floorDescriptor(seed, 1, cache, ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY);
    expect(floorMap(previous, cache)).toEqual(corridor);
  } finally {
    generate.mockRestore();
  }
});

it.each([0, 1, 19, 0xffffffff])('retains a safe first step on first and newly descended floors for seed %i', seed => {
  const state = freshLocalDungeon('safe-spawn', seed);
  expect(state.encounterPolicy).toBe(CURRENT_DUNGEON_ENCOUNTER_POLICY);
  assertSafeFirstStep(state);
  const floor = currentFloor(state);
  const cleared = atDownstairs({ ...state, floors: [{ ...floor, completed: 3,
    exploration: { ...floor.exploration, cleared: [0, 1, 2] } }] });
  const descended = travelDungeon(cleared, 'descend', cleared.revision);
  assert(descended.ok);
  expect(descended.state.depth).toBe(2);
  assertSafeFirstStep(descended.state);
});

it('resumes pursuit after the first step without resetting the grace on reload', () => {
  const state = freshLocalDungeon('first-pursuit', 19);
  const floor = currentFloor(state), map = floorMap(floor.descriptor);
  const spawn = floor.position;
  // Place the chaser in a straight four-step lane to exercise grace even
  // where its detection range already reaches the spawn tile.
  const aligned = [1, -1, map.width, -map.width].map(offset =>
    [1, 2, 3, 4].map(distance => spawn + offset * distance),
  ).find(lane => lane.every((tile, index) => map.cells[tile] &&
    manhattan(tile, spawn, map.width) === index + 1 &&
    !floor.exploration.pois.some(poi => poiCell(poi, map.width) === tile)));
  assert(aligned);
  const [firstTile, secondTile, thirdTile, chaserTile] = aligned;
  const pois = floor.exploration.pois.map(poi => poi.encounterSlot === 1
    ? { ...poi, x: chaserTile % map.width, y: Math.floor(chaserTile / map.width) } : poi);
  const staged = { ...state, floors: [{ ...floor, exploration: { ...floor.exploration, pois } }] };
  const first = step(staged, firstTile);
  assert(first.ok);
  expect(poiCell(currentFloor(first.state).exploration.pois[1], map.width)).toBe(chaserTile);
  const second = step(restore(first.state), spawn);
  assert(second.ok);
  expect(poiCell(currentFloor(second.state).exploration.pois[1], map.width)).toBe(thirdTile);
  const engaged = step(atCell(second.state, secondTile), thirdTile);
  assert(engaged.ok);
  expect(engaged.state.phase).toBe('battle');
});

it('keeps ranked v1 and existing compatible saves on the original placement and movement policy', () => {
  expect(rankedDungeonV1.encounterPolicy).toBe(ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY);
  const previous = freshDungeon('ranked-v1', 19, rankedDungeonV1.encounterPolicy, true);
  const floor = currentFloor(restore(previous)), map = floorMap(floor.descriptor);
  expect(floor.exploration.pois).toEqual(encounterPois(floor.descriptor.seed, map));
  const nearby = neighbors(floor.position, map.width, map.height).find(tile => map.cells[tile]);
  assert(nearby !== undefined);
  const before = atCell(previous, floor.position);
  expect(step(restore(before), nearby)).toEqual(step(before, nearby));
});

it('rejects an original fixed-placement exploration payload under the new policy', () => {
  const state = freshLocalDungeon('wrong-spawn-rules', 44);
  const floor = currentFloor(state), map = floorMap(floor.descriptor);
  expect(floor.descriptor.encounters).toHaveLength(3);
  const legacy = freshExploration(floor.descriptor.seed, floor.position, map);
  expect(readDungeon({ ...state, floors: [{ ...floor, exploration: legacy }] })).toEqual({ ok: false, reason: 'invalidExploration' });
});

it.each([0, 1, 13, 19])('stages a legal cleared local floor fixture under current policy for seed %i', seed => {
  const { state, first, second } = clearedLocalFloorFixture(seed);
  const floor = currentFloor(state), map = floorMap(floor.descriptor);
  expect(state.encounterPolicy).toBe(CURRENT_DUNGEON_ENCOUNTER_POLICY);
  expect(floor.position).toBe(first);
  expect(floor.completed).toBe(floor.descriptor.encounters.length);
  expect(floor.exploration.version).toBe('exploration-v2');
  expect(floor.exploration.cleared).toEqual(floor.descriptor.encounters.map((_, slot) => slot));
  expect(floor.exploration.active).toBeNull();
  expect(map.cells[first]).toBe(1);
  expect(map.cells[second]).toBe(1);
  expect([floor.descriptor.upstairs, floor.descriptor.downstairs]).not.toContain(first);
  expect([floor.descriptor.upstairs, floor.descriptor.downstairs]).not.toContain(second);
  expect(floor.exploration.pois.map(poi => poiCell(poi, map.width))).not.toContain(first);
  expect(floor.exploration.pois.map(poi => poiCell(poi, map.width))).not.toContain(second);
  expect(neighbors(first, map.width, map.height)).toContain(second);
  const encoded = encodeDungeon(state);
  assert(encoded.ok, JSON.stringify(encoded));
  expect(decodeDungeon(encoded.text)).toEqual({ ok: true, state });
  const moved = step(restore(state), second);
  assert(moved.ok);
  expect(moved.state.phase).toBe('ready');
  expect(currentFloor(moved.state).position).toBe(second);
  const returned = step(restore(moved.state), first);
  assert(returned.ok);
  expect(returned.state.phase).toBe('ready');
  expect(currentFloor(returned.state).position).toBe(first);
});
