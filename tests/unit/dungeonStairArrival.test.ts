import { assert, expect, it } from 'vitest';
import { currentFloor, dungeonGatherNodes, dungeonSeed, floorDescriptor, floorMap, freshDungeon, freshLocalDungeon,
  planDungeonStairArrival, readDungeon, travelDungeon, type DungeonState } from '../../src/domain/dungeon';
import { LEGACY_ENCOUNTER_POLICY } from '../../src/domain/dungeonEncounters';
import { freshSafeExploration } from '../../src/domain/dungeonSpawn';
import { freshArrivalExploration, movableExploration } from '../../src/domain/exploration';
import { atDownstairs, checkedDungeon, dungeonGroundPileFixture } from '../helpers/dungeonFixtures';

const worldOnly = ({ id, gathering, seed, depth, encounterPolicy, phase, revision, floors }: DungeonState): Parameters<typeof planDungeonStairArrival>[0] =>
  ({ ...(gathering ? { id, gathering } : {}), seed, depth, encounterPolicy, phase, revision, floors });

function stairReady(base: DungeonState) {
  const floor = currentFloor(base), completed = floor.descriptor.encounters.length;
  const exploration = movableExploration(floor.exploration, floor.descriptor.seed, completed, 'ready');
  return checkedDungeon(readDungeon(atDownstairs({ ...base, floors: [{ ...floor, completed,
    exploration: { ...exploration, cleared: floor.descriptor.encounters.map((_, slot) => slot) } }] })));
}

it.each(['legacy', 'current'] as const)('plans first %s descent with the existing seeded arrival, without advancing the revision', policy => {
  const legacy = policy === 'legacy';
  const base = legacy ? freshDungeon('legacy-stair-arrival', 73, LEGACY_ENCOUNTER_POLICY)
    : freshLocalDungeon('current-stair-arrival', 73);
  const state = stairReady(base), world = worldOnly(state), before = structuredClone(world);
  const arrival = planDungeonStairArrival(world, 'descend', state.revision);
  assert(arrival.ok);
  const descriptor = floorDescriptor(state.seed, 2, undefined, state.encounterPolicy);
  const explore = legacy ? freshArrivalExploration : freshSafeExploration;
  expect(descriptor.seed).toBe(dungeonSeed(state.seed, 2, 'floor'));
  expect(arrival.patch).toEqual({ depth: 2, floors: [currentFloor(state), {
    descriptor, position: descriptor.upstairs, completed: 0,
    exploration: explore(descriptor.seed, descriptor.upstairs, floorMap(descriptor), descriptor.encounters.length),
    ...(legacy ? {} : { nodes: dungeonGatherNodes(state.id!, state.seed, descriptor) }),
  }] });
  expect(world).toEqual(before);
  expect(planDungeonStairArrival(world, 'descend', state.revision)).toEqual(arrival);
  expect(travelDungeon(state, 'descend', state.revision)).toEqual({
    ok: true, state: { ...state, ...arrival.patch, revision: state.revision + 1 },
  });
});

it('keeps existing floor positions, markers and unclaimed loot on ascent and re-descent', () => {
  const source = atDownstairs(dungeonGroundPileFixture(13));
  const downstairs = checkedDungeon(travelDungeon(source, 'descend', source.revision));
  const back = planDungeonStairArrival(worldOnly(downstairs), 'ascend', downstairs.revision);
  assert(back.ok);
  expect(back.patch).toEqual({ depth: 1, floors: downstairs.floors });
  const upstairs = checkedDungeon(travelDungeon(downstairs, 'ascend', downstairs.revision));
  expect(upstairs).toEqual({ ...downstairs, ...back.patch, revision: downstairs.revision + 1 });
  expect(currentFloor(upstairs).position).toBe(currentFloor(source).descriptor.downstairs);
  expect(currentFloor(upstairs).loot).toEqual(currentFloor(source).loot);
  expect(currentFloor(upstairs).loot?.map(loot => loot.remaining)).toEqual([1, 1, 1]);

  const returnTrip = planDungeonStairArrival(worldOnly(upstairs), 'descend', upstairs.revision);
  assert(returnTrip.ok);
  expect(returnTrip.patch).toEqual({ depth: 2, floors: downstairs.floors });
  expect(checkedDungeon(travelDungeon(upstairs, 'descend', upstairs.revision))).toEqual({
    ...downstairs, revision: upstairs.revision + 1,
  });
});

it('preserves stair-failure order and leaves revision and save admission to the wrapper', () => {
  const locked = freshLocalDungeon('stair-arrival-guards', 73);
  const onStair = stairReady(locked);
  const floor = currentFloor(onStair);
  const remote = { ...onStair, floors: [{ ...floor, position: floor.descriptor.upstairs }] };
  for (const [state, direction, revision, reason] of [
    [locked, 'sideways' as 'ascend', -1, 'invalidCommand'],
    [locked, 'descend', -1, 'staleBoundary'],
    [locked, 'descend', locked.revision, 'lockedStairs'],
    [onStair, 'ascend', onStair.revision, 'lockedStairs'],
    [remote, 'descend', remote.revision, 'remoteStairs'],
  ] as const) {
    const rejected = { ok: false, reason };
    expect(planDungeonStairArrival(worldOnly(state), direction, revision)).toEqual(rejected);
    expect(travelDungeon(state, direction, revision)).toEqual(rejected);
  }
  const exhausted = { ...onStair, revision: Number.MAX_SAFE_INTEGER };
  expect(planDungeonStairArrival(worldOnly(exhausted), 'descend', exhausted.revision)).toMatchObject({ ok: true });
  expect(travelDungeon(exhausted, 'descend', exhausted.revision)).toEqual({ ok: false, reason: 'resourceLimit' });
});
