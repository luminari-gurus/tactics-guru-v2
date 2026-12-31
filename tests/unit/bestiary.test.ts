import { afterEach, expect, it, vi } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { discoveredOpponents, practiceBattle, rememberOpponent } from '../../src/app/bestiary';
import { HEAL_GOBLIN_CAST_LIMIT } from '../../src/domain/constants';
import { standaloneBattleCatalog } from '../../src/content/standaloneCatalog';
import { bestiaryCompositions, CURRENT_DUNGEON_ENCOUNTER_POLICY, legacyDungeonEncounter, selectDungeonEncounter } from '../../src/domain/dungeonEncounters';
import { fullBiomeDungeonEncounterCatalog } from '../../src/content/expandedDungeonEncounters';
import { landscapeFor } from '../../src/phaser/skyBelow';
import { contentLoadPlan } from '../../src/phaser/contentLoading';

afterEach(() => vi.unstubAllGlobals());

function discoveries() {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { setItem: storage.set.bind(storage), getItem: storage.get.bind(storage) });
  return storage;
}

it('gives authored patrols, guardians and older scripted formations a setting', () => {
  for (const pool of fullBiomeDungeonEncounterCatalog.pools) {
    for (const {source} of pool.maps) {
      if (source.kind !== 'authored') continue;
      const expected = source.mapId === 'map:forest_ruins' ? 'valley'
        : source.mapId === 'map:ruined_approach' ? 'shattered-citadel' : pool.biome;
      expect(landscapeFor(source.mapId, source), source.mapId).toBe(expected);
    }
  }
});

it('starts every registered roster on a legal board with a full party and current healing caps', () => {
  const storage = discoveries();
  for (const { id, roster } of bestiaryCompositions) {
    const enemyIds = roster.filter(spawn => spawn.side === 'enemies').map(spawn => spawn.unitId);
    storage.set(`tactics-guru:bestiary:v1:${id}`, enemyIds.join(','));
    const arena = practiceBattle(id);
    expect(arena, id).not.toBeNull();
    expect(landscapeFor(arena!.mapId, arena!.battlefield), id).toBeDefined();
    const catalog = standaloneBattleCatalog(contentLoadPlan(arena!.catalog));
    const session = new BattleSession(catalog, arena!.practice.initial, 1, undefined, true);
    expect(session.state.units.map(u => u.defId).sort(), id).toEqual(roster.map(s => s.unitId).sort());
    expect(session.resumed).toBe(false);
    for (const unit of session.state.units) {
      if (unit.defId === 'goblin_shaman') expect(unit.healGoblinRemaining).toBe(HEAL_GOBLIN_CAST_LIMIT);
    }
  }
});

it('matches legacy contacts by deployment, not just another battle with the same enemy names', () => {
  discoveries();
  rememberOpponent(legacyDungeonEncounter(1, 2));
  expect(discoveredOpponents()?.map(c => c.id)).toEqual(['ruined_approach']);
});

it('rechecks contact and starts a fresh copy, never a stored map or session', () => {
  const storage = discoveries();
  const selection = selectDungeonEncounter(7, 1, 0, CURRENT_DUNGEON_ENCOUNTER_POLICY);
  const id = selection.compositionId;
  expect(practiceBattle(id)).toBeNull();
  rememberOpponent(selection);
  rememberOpponent(selection);
  expect(discoveredOpponents()?.map(c => c.id)).toEqual([id]);
  const first = practiceBattle(id)!;
  const replay = practiceBattle(id)!;
  expect(replay.practice.initial).toEqual(first.practice.initial);
  expect(replay.practice.initial).not.toBe(first.practice.initial);
  const session = new BattleSession(standaloneBattleCatalog(contentLoadPlan(first.catalog)), first.practice.initial, 1, undefined, true);
  expect(session.state.commandCount).toBe(0);
  expect(practiceBattle('__proto__')).toBeNull();
  const [key] = storage.keys();
  storage.set(key, JSON.stringify({ spawns: [{ id: 7, x: -1 }] }));
  expect(practiceBattle(id)).toBeNull();
  expect(storage.size).toBe(1);
  vi.stubGlobal('localStorage', { setItem() { throw Error('quota'); }, getItem() { throw Error('unavailable'); } });
  rememberOpponent(selection);
  expect(discoveredOpponents()).toBeNull();
  expect(practiceBattle(id)).toBeNull();
});
