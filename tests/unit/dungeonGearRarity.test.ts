import { assert, describe, expect, it } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { acceptDungeonBattle, currentFloor, DUNGEON_GATHERING, DUNGEON_GEAR_RARITY, DUNGEON_MATERIAL_LOOT,
  dungeonGatherNodes, floorMap, FOUND_GEAR_RARITY, freshDungeon, freshLocalDungeon, SURVIVOR_VICTORY_RECOVERY,
  readDungeon, startDungeonBattle, stepDungeon, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon, GATHERING_SAVE_FORMAT, MATERIAL_LOOT_SAVE_FORMAT } from '../../src/domain/dungeonSaveEnvelope';
import { hashJson } from '../../src/domain/contentIdentity';
import { neighbors, poiCell } from '../../src/domain/exploration';
import { encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { CLASS_FEAT_PROGRESSION_VERSION } from '../../src/domain/classFeatProgression';
import { OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY } from '../../src/domain/dungeonEncounters';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { format20Dungeon, atCell, ratedLocalDungeon } from '../helpers/dungeonFixtures';
import { decodeDungeonGearRarityTestOnly, encodeDungeonGearRarityTestOnly, GEAR_RARITY_SAVE_FORMAT } from '../helpers/dungeonGearRarityTestCodec';

const good = (result: DungeonResult) => { assert(result.ok, result.ok ? '' : result.reason); return result.state; };

const materialFixture = (state: DungeonState) => good(readDungeon({ ...state, materialLoot: DUNGEON_MATERIAL_LOOT }));
function gatheringFixture(state: DungeonState) {
  const material = materialFixture(state), floor = currentFloor(material);
  return good(readDungeon({ ...material, gathering: DUNGEON_GATHERING,
    floors: [{ ...floor, nodes: dungeonGatherNodes(material.id, material.seed, floor.descriptor) }] }));
}
const ratedFixture = (state: DungeonState) => good(readDungeon({ ...gatheringFixture(state), gearRarity: DUNGEON_GEAR_RARITY }));

/** A real local dungeon after winning slot 0 and stepping onto its pile, for the first seed whose drop matches. */
function collected(kind: 'equipment' | 'consumable') {
  for (let seed = 0; seed < 80; seed++) {
    const fresh = ratedLocalDungeon(`rarity-${seed}`, seed), floor = currentFloor(fresh), map = floorMap(floor.descriptor);
    const target = poiCell(floor.exploration.pois[0], map.width);
    const live = new Set(floor.exploration.pois.map(poi => poiCell(poi, map.width)));
    const approach = neighbors(target, map.width, map.height).find(cell => map.cells[cell] && !live.has(cell));
    if (approach === undefined) continue;
    const entered = startDungeonBattle(good(readDungeon(atCell(fresh, approach))), target);
    if (!entered.ok) continue;
    const battle = entered.state.activeBattle!;
    const won = good(acceptDungeonBattle(entered.state, { ...battle, outcome: 'playerWin',
      units: battle.units.map(unit => unit.side === 'enemy' ? { ...unit, hp: 0 } : unit) }));
    const pile = currentFloor(won).loot![0];
    if (dungeonContent.items[pile.itemId].kind !== kind) continue;
    const stepped = stepDungeon(won, { id: won.id, depth: won.depth, revision: won.revision, destination: pile.cell });
    if (!stepped.ok || currentFloor(stepped.state).loot![0].remaining !== 0) continue;
    return { state: stepped.state, pile };
  }
  throw Error(`No seed drops ${kind}`);
}
const withEquipment = (state: DungeonState, equipment: object[]) => ({ ...state, ownership: { ...state.ownership, equipment } });

describe('dungeon gear rarity', () => {
  it('keeps ordinary, ranked and feat readers and initialization outside rarity admission', () => {
    const ordinary = freshLocalDungeon('unrated', 3);
    const rankedWorld = freshDungeon('ranked-plain', 3, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, true);
    const feat = freshLocalDungeonFeatSnapshot('feat-run', 3);
    for (const state of [ordinary, rankedWorld, feat.world]) {
      expect(state).not.toHaveProperty('gearRarity');
      expect(state).not.toHaveProperty('gathering');
      expect(state).not.toHaveProperty('materialLoot');
    }
    const scoped = { mode: 'local-dungeon', policy: CLASS_FEAT_PROGRESSION_VERSION, runId: 'feat-run' } as const;
    expect(encodeLocalDungeonFeatSnapshot(feat, scoped)).not.toBeNull();
    const alternate = freshLocalDungeon('feat-run', 3, undefined, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY);
    const { party: _, ...ratedWorld } = ratedFixture({ ...alternate, victoryRecovery: SURVIVOR_VICTORY_RECOVERY });
    expect(encodeLocalDungeonFeatSnapshot({ ...feat, world: { ...ratedWorld, phase: 'ready' } }, scoped)).toBeNull();
    expect(encodeDungeon(ratedFixture(format20Dungeon('unrated', 3)))).toEqual({ ok: false, reason: 'incompatible' });
  });

  it('found equipment is Common; found consumables have no rarity', () => {
    const { state, pile } = collected('equipment');
    expect(FOUND_GEAR_RARITY).toBe('common');
    expect(state.ownership.equipment).toEqual([{ instanceId: pile.id, itemId: pile.itemId, rarity: 'common' }]);
    const draught = collected('consumable');
    expect(draught.state.ownership.consumables).toEqual([{ itemId: draught.pile.itemId, quantity: 1 }]);
    expect(JSON.stringify(draught.state.ownership.consumables)).not.toContain('rarity');
  });

  it.each(['equipment', 'consumable'] as const)('round-trips exact tagged F23 bytes after a real %s pickup', kind => {
    const { state } = collected(kind), saved = encodeDungeonGearRarityTestOnly(state); assert(saved.ok);
    expect(JSON.parse(saved.text).format).toBe(GEAR_RARITY_SAVE_FORMAT);
    const decoded = decodeDungeonGearRarityTestOnly(saved.text); assert(decoded.ok);
    expect(decoded.state).toEqual(state);
    expect(encodeDungeonGearRarityTestOnly(decoded.state)).toEqual(saved);
    expect(decodeDungeon(saved.text)).toEqual({ ok: false, reason: 'incompatible' });
    expect(decodeDungeonGearRarityTestOnly(saved.text + '\n')).toEqual({ ok: false, reason: 'invalidEnvelope' });
    expect(decodeDungeonGearRarityTestOnly(saved.text.replace('"format":23', '"format":23,"format":23')))
      .toEqual({ ok: false, reason: 'invalidEnvelope' });
  });

  it('keeps F20–22 exact and keeps the pre-F23 writer from replacing either F23 slot', () => {
    const fresh = format20Dungeon('shared-slot-format-test', 13);
    for (const [expected, state] of [[20, fresh], [MATERIAL_LOOT_SAVE_FORMAT, materialFixture(fresh)],
      [GATHERING_SAVE_FORMAT, gatheringFixture(fresh)]] as const) {
      const saved = encodeDungeon(state); assert(saved.ok);
      expect(JSON.parse(saved.text).format).toBe(expected);
      const checked = decodeDungeon(saved.text); assert(checked.ok);
      expect(encodeDungeon(checked.state)).toEqual(saved);
      expect(decodeDungeonGearRarityTestOnly(saved.text)).toEqual({ ok: false, reason: 'incompatible' });
      expect(encodeDungeonGearRarityTestOnly(state)).toEqual({ ok: false, reason: 'incompatible' });
    }

    const older = encodeDungeon(fresh); assert(older.ok);
    const primaryF23 = encodeDungeonGearRarityTestOnly(collected('equipment').state); assert(primaryF23.ok);
    const backupF23 = encodeDungeonGearRarityTestOnly(collected('consumable').state); assert(backupF23.ok);
    for (const [primary, backup] of [[primaryF23, older], [older, backupF23], [primaryF23, backupF23]]) {
      const bytes = new Map<string, string>([[DUNGEON_KEYS.primary, primary.text], [DUNGEON_KEYS.backup, backup.text]]);
      const before = new Map(bytes);
      const oldStorage = createDungeonStorage(() => ({ getItem: key => bytes.get(key) ?? null,
        setItem: (key, text) => { bytes.set(key, text); }, removeItem: key => { bytes.delete(key); } }));
      const inspected = oldStorage.inspect();
      expect(inspected.primary.status).toBe(primary === older ? 'valid' : 'invalid');
      expect(inspected.backup.status).toBe(backup === older ? 'valid' : 'invalid');
      expect(oldStorage.save(fresh)).toEqual({ ok: false, reason: 'recoveryRequired' });
      expect(bytes).toEqual(before);
    }
  });

  it('rejects missing, unknown or non-Common found gear, and rarity outside a rarity dungeon', () => {
    const { state, pile } = collected('equipment'), found = { instanceId: pile.id, itemId: pile.itemId };
    for (const rarity of [undefined, 'rare', 'legendary', 'uncommon', 'mythic', 'Common'])
      expect(readDungeon(withEquipment(state, [{ ...found, ...(rarity === undefined ? {} : { rarity }) }])).ok, String(rarity)).toBe(false);
    const { gearRarity: _, ...unrated } = state;
    expect(readDungeon(withEquipment(unrated, [found])).ok).toBe(true);
    expect(readDungeon(withEquipment(unrated, [{ ...found, rarity: 'common' }])).ok).toBe(false);
    expect(readDungeon({ ...state, gearRarity: 'gear-rarity-v2' }).ok).toBe(false);
    const { gathering: _g, ...noGathering } = state;
    expect(readDungeon({ ...noGathering, floors: noGathering.floors.map(({ nodes: _n, ...f }) => f) }).ok).toBe(false);
  });

  it('never passes rated state off as format 22, or unrated state as format 23', () => {
    const { state } = collected('equipment'), rated = encodeDungeonGearRarityTestOnly(state); assert(rated.ok);
    const { gearRarity: _, ...rest } = state;
    const unrated = encodeDungeon(withEquipment(rest, state.ownership.equipment.map(({ rarity: _r, ...e }) => e))); assert(unrated.ok);
    expect(JSON.parse(unrated.text).format).toBe(GATHERING_SAVE_FORMAT);
    expect(JSON.parse(rated.text).identity).toBe(hashJson({ dungeon: JSON.parse(unrated.text).identity, gearRarity: DUNGEON_GEAR_RARITY }));
    const swap = (text: string, from: string) => {
      const { digest: _d, ...body } = { ...JSON.parse(text), format: JSON.parse(from).format, identity: JSON.parse(from).identity };
      return JSON.stringify({ ...body, digest: hashJson(body) });
    };
    expect(decodeDungeon(swap(rated.text, unrated.text))).toEqual({ ok: false, reason: 'incompatible' });
    expect(decodeDungeonGearRarityTestOnly(swap(unrated.text, rated.text))).toEqual({ ok: false, reason: 'incompatible' });
  });
});
