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
import { runEnemyTurn } from '../../src/domain/ai';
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
