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
import { manhattanDistance } from '../../src/domain/targeting';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { checkedDungeon, walkWitness } from '../helpers/dungeonFixtures';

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

it('walks into a v10 hazard encounter, resumes an accepted action and replays it deterministically', () => {
  for (const [biome, profile, hazardCell] of hazardProfiles) {
    let seed = -1;
    // The first battle of a fresh dungeon is depth 1, slot 0, so the entry
    // biome is fixed by depth 1 alone.
    for (let candidate = 0; candidate < 256 && seed < 0; candidate++) {
      if (dungeonBiome(candidate, 1, HAZARD_ENCOUNTER_POLICY) === biome) seed = candidate;
    }
    assert(seed >= 0, `No ${biome} seed`);
    const entered = walkWitness(freshLocalDungeon(`hazard-${biome}`, seed));
    const battle = dungeonBattle(entered)!;
    expect(battle.battlefield).toMatchObject(generatedBattlefieldSources[profile]);
    const map = battle.catalog.maps[battle.state.mapId];
    expect(map.cells.some(cell => cell.terrainId === hazardCell)).toBe(true);
    const command = { type: 'endTurn', unitId: battle.state.initiative[battle.state.activeIndex] } as const;
    const acted = dispatch(battle.state, command, battle.catalog);
    assert(acted.ok);
    const checkpoint = checkedDungeon(acceptDungeonBattle(entered, acted.state));
    const encoded = encodeDungeon(checkpoint);
    assert(encoded.ok);
    const restored = checkedDungeon(decodeDungeon(encoded.text));
    const resumed = dungeonBattle(restored)!;
    expect(restored).toEqual(checkpoint);
    expect(resumed.battlefield).toEqual(battle.battlefield);
    expect(resumed.catalog.maps[battle.state.mapId]).toEqual(battle.catalog.maps[battle.state.mapId]);
    expect(replayCommandSequence(battle.state, [command], resumed.catalog)).toMatchObject({ ok: true, state: acted.state });
  }
}, 30_000);
