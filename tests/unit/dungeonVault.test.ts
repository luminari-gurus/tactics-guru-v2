import { assert, expect, it } from 'vitest';
import { HERO_PROGRESSION } from '../../src/content/progression';
import {
  acceptDungeonBattle, currentFloor, dungeonStairStatus, floorDescriptor, floorMap, freshLocalDungeon,
  planDungeonContactVictory, readDungeon, stepDungeon, travelDungeon, type DungeonState,
} from '../../src/domain/dungeon';
import {
  ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, VAULT_DUNGEON_SLOT,
} from '../../src/domain/dungeonEncounters';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { neighbors, poiCell } from '../../src/domain/exploration';
import { dungeonRunRecord } from '../../src/domain/runRecords';
import { dungeonProgressStats } from '../../src/domain/runStats';
import { atCell, checkedDungeon } from '../helpers/dungeonFixtures';

const policy = OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY;
const seeds = [0, 1, 2, 3, 4, 5, 13, 14, 0xffffffff];

function reload(state: DungeonState) {
  const encoded = encodeDungeon(state);
  assert(encoded.ok, JSON.stringify(encoded));
  return checkedDungeon(decodeDungeon(encoded.text));
}

function step(state: DungeonState, destination: number) {
  const { id, depth, revision } = state;
  return checkedDungeon(stepDungeon(state, { id, depth, revision, destination }));
}

function approach(state: DungeonState, slot: number) {
  const floor = currentFloor(state), map = floorMap(floor.descriptor);
  const contact = poiCell(floor.exploration.pois[slot], map.width);
  const occupied = floor.exploration.pois.map(poi => poiCell(poi, map.width));
  const origin = neighbors(contact, map.width, map.height).find(cell => map.cells[cell] && !occupied.includes(cell));
  assert(origin !== undefined);
  return { state: atCell(state, origin), contact };
}

function win(state: DungeonState, slot: number) {
  const { state: adjacent, contact } = approach(state, slot);
  const battle = reload(step(adjacent, contact));
  expect(battle.encounterEntry?.slot).toBe(slot);
  assert(battle.activeBattle);
  const won = checkedDungeon(acceptDungeonBattle(battle, {
    ...battle.activeBattle, outcome: 'playerWin',
    units: battle.activeBattle.units.map(unit => unit.side === 'enemy' ? { ...unit, hp: 0 } : unit),
  }));
  const { id, seed, depth, floors, materialLoot } = adjacent;
  const world = { id, seed, depth, floors, ...(materialLoot ? { materialLoot } : {}) };
  const before = structuredClone(world);
  // An already accepted result projects the same effects without marking the source world active.
  const plan = planDungeonContactVictory(world, { contact, slot });
  expect(plan).toEqual({ floors: won.floors });
  expect(world).toEqual(before);
  const floor = plan.floors[depth - 1], prior = floors[depth - 1];
  expect(floor.position).toBe(prior.position);
  expect(floor.exploration).toEqual({
    ...prior.exploration, cleared: [...prior.exploration.cleared!, slot].sort((a, b) => a - b), active: null,
  });
  expect(floor.loot?.slice(0, -1)).toEqual(prior.loot ?? []);
  expect(floor.loot?.at(-1)).toMatchObject({ cell: contact, slot, rewardIndex: prior.completed, remaining: 1 });
  return won;
}

it('preserves the seeded vault frequency and guardian while adding an elite on each vault floor', () => {
  const counts = new Set<number>();
  for (const seed of seeds) for (const depth of [1, 2, 5, 8]) {
    const before = floorDescriptor(seed, depth, undefined, ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY);
    const after = floorDescriptor(seed, depth, undefined, policy);
    const hasVault = before.encounters[1].selection.kind === 'vault';
    counts.add(after.encounters.length);
    expect(after.encounters.map(plan => plan.selection.kind)).toEqual(hasVault
      ? ['normal', 'elite', 'boss', 'vault']
      : ['normal', 'elite', 'boss']);
    expect(after.encounters[2].battlefield).toEqual(before.encounters[2].battlefield);
    expect(after).toEqual(floorDescriptor(seed, depth, undefined, policy));
  }
  expect([...counts].sort()).toEqual([3, 4]);
}, 20_000);

it('keeps each available vault stationary across turns and admits only its seeded position on reload', () => {
  const starts = seeds.map(seed => freshLocalDungeon(`stationary-${seed}`, seed))
    .filter(state => currentFloor(state).descriptor.encounters.length === 4);
  expect(starts.length).toBeGreaterThan(1);
  for (const start of starts) {
    let state = start;
    const inputs = [];
    const vault = currentFloor(start).exploration.pois[VAULT_DUNGEON_SLOT];
    for (let turn = 0; turn < 10; turn++) {
      const floor = currentFloor(state), map = floorMap(floor.descriptor);
      const contacts = floor.exploration.pois.map(poi => poiCell(poi, map.width));
      const destination = neighbors(floor.position, map.width, map.height)
        .find(cell => map.cells[cell] && !contacts.includes(cell));
      assert(destination !== undefined);
      inputs.push(destination);
      state = step(state, destination);
      expect(state.phase).toBe('ready');
      expect(currentFloor(state).exploration.pois[VAULT_DUNGEON_SLOT]).toEqual(vault);
    }
    expect(reload(state)).toEqual(state);
    expect(inputs.reduce((replayed, destination) => step(reload(replayed), destination), start)).toEqual(state);
    const tampered = structuredClone(state);
    const floor = currentFloor(tampered), map = floorMap(floor.descriptor);
    const cell = floor.position;
    expect(readDungeon({ ...tampered, floors: [{ ...floor, exploration: { ...floor.exploration,
      pois: floor.exploration.pois.map(poi => poi === floor.exploration.pois[VAULT_DUNGEON_SLOT]
        ? { ...poi, x: cell % map.width, y: Math.floor(cell / map.width) } : poi),
    } }] })).toMatchObject({ ok: false, reason: 'invalidExploration' });
  }
});

it.each(['skip', 'clear first', 'clear last'])('can advance after all required fights and %s the vault', order => {
  const start = seeds.map(seed => freshLocalDungeon(`progress-${seed}`, seed))
    .find(state => currentFloor(state).descriptor.encounters.length === 4);
  assert(start);
  let state = start;
  if (order === 'clear first') {
    state = win(state, VAULT_DUNGEON_SLOT);
    expect(state.party[0].xp).toBe(HERO_PROGRESSION.awards.vault);
    expect(dungeonStairStatus(state, 'descend')).toBe('encounters');
  }
  for (const slot of [0, 1, 2]) {
    state = win(state, slot);
    if (slot !== 2) {
      expect(dungeonStairStatus(state, 'descend')).toBe('encounters');
      expect(dungeonProgressStats(state).floorsCleared).toBe(0);
    }
  }
  expect(dungeonStairStatus(state, 'descend')).toBe('available');
  if (order === 'clear last') {
    state = reload(win(state, VAULT_DUNGEON_SLOT));
    const loot = currentFloor(state).loot!.at(-1)!;
    expect(loot).toMatchObject({ slot: VAULT_DUNGEON_SLOT, rewardIndex: 3, remaining: 1 });
    state = reload(step(state, loot.cell));
    expect(currentFloor(state).loot!.at(-1)!.remaining).toBe(0);
    const inventory = state.ownership;
    const { state: adjacent, contact } = approach(state, VAULT_DUNGEON_SLOT);
    state = reload(step(adjacent, contact));
    expect(state.phase).toBe('ready');
    expect(state.ownership).toEqual(inventory);
  }
  const battlesWon = order === 'skip' ? 3 : 4;
  expect(dungeonRunRecord(state, 1, true)).toMatchObject({ battlesWon, floorsCleared: 1 });
  state = atCell(state, currentFloor(state).descriptor.downstairs);
  state = reload(checkedDungeon(travelDungeon(state, 'descend', state.revision)));
  expect(state.depth).toBe(2);
  expect(dungeonProgressStats(state)).toEqual({ battlesWon, floorsCleared: 1 });
  state = reload(checkedDungeon(travelDungeon(state, 'ascend', state.revision)));
  expect(currentFloor(state).loot).toHaveLength(battlesWon);
  expect(currentFloor(state).exploration.cleared?.includes(VAULT_DUNGEON_SLOT)).toBe(order !== 'skip');
});
