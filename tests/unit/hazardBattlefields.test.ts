import { assert, expect, it } from 'vitest';
import { generatedBattlefieldSources } from '../../src/content/battlefieldTypes';
import { HERO_IDS } from '../../src/content/constants';
import { fullBiomeDungeonBattleCatalog, hazardEncounterCatalog } from '../../src/content/expandedDungeonEncounters';
import { berserkerBattleContent } from '../../src/content/quarryFamily';
import { skeletonArcherBattleContent } from '../../src/content/graveyardFamily';
import { regionalTerrainContent } from '../../src/content/regionalTerrain';
import type { EnemyId } from '../../src/content/types';
import { resolveBattlefield } from '../../src/domain/battlefield';
import { dungeonBiome, HAZARD_ENCOUNTER_POLICY } from '../../src/domain/dungeonEncounters';
import { acceptDungeonBattle, dungeonBattle, freshLocalDungeon } from '../../src/domain/dungeon';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import { planEnemyTurn, runEnemyTurn } from '../../src/domain/ai';
import { previewMove, previewMovement } from '../../src/domain/grid';
import { summarizeTerrainHazardHits } from '../../src/domain/terrainHazards';
import type { BattleEvent, Command } from '../../src/domain/types';
import { manhattanDistance } from '../../src/domain/targeting';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { checkedDungeon, walkWitness } from '../helpers/dungeonFixtures';
import { playerDecision } from '../helpers/playerPolicy';

const hazardProfiles = [
  ['quarry', 'quarry-v2', 'spikes', ['rubble', 'sand', 'spikes', 'stone']],
  ['ember-wastes', 'ember-wastes-v2', 'lava_flow', ['ash', 'lava_flow', 'rubble', 'stone']],
] as const;

const content = () => berserkerBattleContent(skeletonArcherBattleContent(fullBiomeDungeonBattleCatalog));

it.each(hazardProfiles)('generates deterministic %s hazard layouts with protected deployments', (biome, profile, hazardCell, expectedTerrain) => {
  const source = generatedBattlefieldSources[profile];
  const pools = hazardEncounterCatalog.pools.filter(pool => pool.biome === biome);
  expect(pools).toHaveLength(2);
  for (const choice of pools.flatMap(pool => pool.maps)) {
    expect(choice.source).toEqual(source);
    for (const id of choice.compositionIds) {
      const composition = hazardEncounterCatalog.compositions.find(entry => entry.id === id)!;
      const encounter = { id: `encounter:${choice.id}` as const, source, roster: composition.roster };
      const base = regionalTerrainContent(content(), source);
      const enemyId = composition.roster.find(spawn => spawn.side === 'enemies')!.unitId as EnemyId;
      const enemy = base.enemies[enemyId];
      // Jump-0 units still need a fully connected, hazard-aware arena.
      const catalog = { ...base, enemies: { ...base.enemies, [enemyId]: { ...enemy, stats: { ...enemy.stats, jump: 0 } } } };
      const resolve = (seed: number, rejectCandidate?: (attempt: number) => boolean) => {
        const result = resolveBattlefield(encounter, seed, catalog, { rejectCandidate });
        assert(result.ok, JSON.stringify({ biome, id, seed, result }));
        return result;
      };
      const hashes = new Set<string>();
      for (const seed of [...Array.from({ length: 10 }, (_, n) => n), 0xfffffffe, 0xffffffff]) {
        const selected = resolve(seed);
        expect(selected.diagnostics.fallback).toBe(false);
        expect(selected.map.spawns).toEqual(composition.roster);
        expect(selected.descriptor).toMatchObject(source);
        expect(selected.map.cells.every(cell => cell.elevation === 0)).toBe(true);
        // The hazard is always present and never touches a protected deployment cell.
        expect(selected.map.cells.some(cell => cell.terrainId === hazardCell)).toBe(true);
        for (const spawn of selected.map.spawns) for (const cell of selected.map.cells) {
          if (cell.terrainId === hazardCell) expect(manhattanDistance(spawn, cell)).toBeGreaterThan(1);
        }
        hashes.add(selected.descriptor.mapHash);
      }
      expect(hashes.size).toBeGreaterThan(2);
      const natural = resolve(17);
      expect(natural.descriptor).toEqual(resolve(17).descriptor);
      expect([...new Set(natural.map.cells.map(cell => cell.terrainId))].sort()).toEqual(expectedTerrain);
      for (let mask = 1; mask < 8; mask++) {
        const spawns = natural.map.spawns.filter(spawn => spawn.side === 'enemies' ||
          (mask & (1 << HERO_IDS.indexOf(spawn.unitId))));
        expect(createBattle(natural.map.id, 17, { ...catalog, maps: { [natural.map.id]: { ...natural.map, spawns } } }).ok).toBe(true);
      }
      const rejects: number[] = [];
      const fallback = resolve(17, attempt => { rejects.push(attempt); return true; });
      expect(rejects).toEqual([0, 1, 2, 3]);
      expect(fallback.diagnostics.fallback).toBe(true);
      expect(fallback.map).toEqual(resolve(0xffffffff, () => true).map);
    }
  }
}, 30_000);

it('evacuates an otherwise trapped enemy from lethal lava on a generated Ember Wastes battlefield', () => {
  const source = generatedBattlefieldSources['ember-wastes-v2'];
  const choice = hazardEncounterCatalog.pools.filter(pool => pool.biome === 'ember-wastes')
    .flatMap(pool => pool.maps).find(map => map.id === 'ember_wastes_patrol_1');
  assert(choice);
  const composition = hazardEncounterCatalog.compositions.find(c => choice.compositionIds.includes(c.id) &&
    c.roster.some(spawn => spawn.unitId === 'ash_crawler'));
  assert(composition);
  const base = regionalTerrainContent(content(), source);
  const selected = resolveBattlefield({ id: `encounter:${choice.id}`, source, roster: composition.roster }, 0, base);
  assert(selected.ok);
  const map = selected.map;
  const catalog = { ...base, maps: { [map.id]: map } };
  const created = createBattle(map.id, 0, catalog);
  assert(created.ok);
  const actor = created.state.units.find(unit => unit.defId === 'ash_crawler')!;
  const origin = { x: 0, y: 6 }, safe = { x: 0, y: 7 };
  expect(map.cells.find(cell => cell.x === origin.x && cell.y === origin.y)?.terrainId).toBe('lava_flow');
  expect(map.cells.find(cell => cell.x === safe.x && cell.y === safe.y)?.terrainId).toBe('ash');
  // The west edge has rubble north and lava east. Two allied enemies block
  // further progress from the one safe exit; all heroes are out of range.
  const state = { ...created.state, activeIndex: created.state.initiative.indexOf(actor.id),
    units: created.state.units.map((unit, i) => unit.id === actor.id ? { ...unit, cell: origin, hp: 3 } :
      unit.defId === 'ashen_duelist' ? { ...unit, cell: { x: 1, y: 7 } } :
      unit.defId === 'ash_hound' ? { ...unit, cell: { x: 0, y: 8 } } :
      unit.side === 'player' ? { ...unit, cell: { x: 10, y: i } } : unit) };
  const before = structuredClone(state);
  const commands = [{ type: 'move', unitId: actor.id, to: safe }, { type: 'endTurn', unitId: actor.id }] as const;
  expect(planEnemyTurn(state, actor.id, catalog)).toEqual({ ok: true, commands });
  expect(planEnemyTurn(state, actor.id, catalog)).toEqual({ ok: true, commands });
  expect(state).toEqual(before);
  const run = runEnemyTurn(state, actor.id, catalog);
  assert(run.ok);
  expect(run.commands).toEqual(commands);
  expect(run.state.units.find(unit => unit.id === actor.id)).toMatchObject({ hp: 3, cell: safe });
  expect(run.events.some(event => event.type === 'terrainHazardTriggered')).toBe(false);
  expect(replayCommandSequence(state, commands, catalog)).toEqual({ ok: true, state: run.state, events: run.events });
  // Closing the last exit must not invent a legal move or prevent real burn.
  const blocked = { ...state, units: state.units.map(unit => unit.defId === 'ash_hound' ? { ...unit, cell: safe } : unit) };
  const trapped = runEnemyTurn(blocked, actor.id, catalog);
  assert(trapped.ok);
  expect(trapped.commands).toEqual([{ type: 'endTurn', unitId: actor.id }]);
  expect(trapped.state.units.find(unit => unit.id === actor.id)?.hp).toBe(0);
  expect(trapped.events).toContainEqual({ type: 'terrainHazardTriggered', unitId: actor.id, cell: origin, trigger: 'endOfTurn', damage: 3 });
});

function hazardReplayWitness(biome: 'quarry' | 'ember-wastes', seed: number) {
  const entered = walkWitness(freshLocalDungeon(`hazard-${biome}`, seed));
  const battle = dungeonBattle(entered)!;
  // Start from the real seeded deployment, not a fabricated unit position.
  // Use legal turns until a hero can take a nonlethal hazardous walk.
  let state = battle.state;
  const commands: Command[] = [], events: BattleEvent[] = [];
  for (let step = 0; step < 200 && state.outcome === 'ongoing'; step++) {
    const actor = state.units.find(u => u.id === state.initiative[state.activeIndex])!;
    if (actor.side === 'enemy') {
      const run = runEnemyTurn(state, actor.id, battle.catalog);
      assert(run.ok);
      commands.push(...run.commands);
      events.push(...run.events);
      state = run.state;
      continue;
    }
    const reachable = previewMovement(state, actor.id, battle.catalog);
    const hazardousMove = reachable.ok && reachable.cells.map(({ cell }) =>
      previewMove(state, { type: 'move', unitId: actor.id, to: cell }, battle.catalog))
      .find(preview => preview.ok && preview.hazardHits?.length &&
        summarizeTerrainHazardHits(preview.hazardHits).total < actor.hp);
    const command = hazardousMove && hazardousMove.ok ? hazardousMove.command : playerDecision(state, battle.catalog);
    const acted = dispatch(state, command, battle.catalog);
    assert(acted.ok);
    commands.push(command);
    events.push(...acted.events);
    state = acted.state;
    if (hazardousMove) {
      expect(acted.events).toContainEqual(expect.objectContaining({ type: 'terrainHazardTriggered', unitId: actor.id }));
      expect(state.units.find(u => u.id === actor.id)!.hp).toBeLessThan(actor.hp);
      return { entered, battle, state, commands, events };
    }
  }
  return null;
}

it.each(hazardProfiles)('walks into %s, saves real hazard damage and replays the accepted battle history', (biome, profile, hazardCell) => {
  // As in the browser witness, not every generated encounter exposes a
  // reachable hazard before the battle ends. Search a bounded seed range.
  let witness: ReturnType<typeof hazardReplayWitness> = null;
  for (let seed = 0; seed < 256 && !witness; seed++) {
    if (dungeonBiome(seed, 1, HAZARD_ENCOUNTER_POLICY) === biome) witness = hazardReplayWitness(biome, seed);
  }
  assert(witness, `No legal hazard move witness for ${biome}`);
  const { entered, battle, state, commands, events } = witness;
  expect(battle.battlefield).toMatchObject(generatedBattlefieldSources[profile]);
  const map = battle.catalog.maps[battle.state.mapId];
  expect(map.cells.some(cell => cell.terrainId === hazardCell)).toBe(true);
  expect(state.outcome).toBe('ongoing');
  const checkpoint = checkedDungeon(acceptDungeonBattle(entered, state));
  const encoded = encodeDungeon(checkpoint);
  assert(encoded.ok);
  const restored = checkedDungeon(decodeDungeon(encoded.text));
  const resumed = dungeonBattle(restored)!;
  expect(restored).toEqual(checkpoint);
  expect(restored.activeBattle).toEqual(state);
  expect(resumed.battlefield).toEqual(battle.battlefield);
  expect(resumed.catalog.maps[battle.state.mapId]).toEqual(map);
  expect(replayCommandSequence(resumed.state, commands, resumed.catalog)).toEqual({ ok: true, state, events });
}, 30_000);
