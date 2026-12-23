import { assert, describe, expect, it } from 'vitest';
import { MATERIAL_CATALOG } from '../../src/content/craftingMaterials';
import { BIOMES } from '../../src/map/biomes';
import {
  acceptDungeonBattle, currentFloor, DUNGEON_MATERIAL_LOOT, DUNGEON_VICTORY_RECOVERY, dungeonMaterialLoot, freshDungeon, readDungeon, startDungeonBattle,
  stepDungeon, type DungeonState,
} from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon, MATERIAL_LOOT_SAVE_FORMAT } from '../../src/domain/dungeonSaveEnvelope';
import { rollMaterialLoot } from '../../src/domain/materialLoot';
import { LEGACY_ENCOUNTER_POLICY } from '../../src/domain/dungeonEncounters';
import { atCell, checkedDungeon, dungeonContactApproach } from '../helpers/dungeonFixtures';

const withMaterials = (state: DungeonState) =>
  checkedDungeon(readDungeon({ ...state, victoryRecovery: DUNGEON_VICTORY_RECOVERY, materialLoot: DUNGEON_MATERIAL_LOOT }));
function battle(seed: number, materials = true) {
  const fixture = dungeonContactApproach(0, seed), origin = atCell(fixture.state, fixture.approach);
  const base = materials ? withMaterials(origin) : origin;
  return { fixture, entered: checkedDungeon(startDungeonBattle(base, fixture.target)) };
}
function finish(state: DungeonState, outcome: 'playerWin' | 'playerLoss') {
  const active = state.activeBattle!;
  return checkedDungeon(acceptDungeonBattle(state, { ...active, outcome,
    units: active.units.map(unit => (unit.side === 'enemy') === (outcome === 'playerWin') ? { ...unit, hp: 0 } : unit) }));
}
const reencode = (state: DungeonState) => { const text = encodeDungeon(state); assert(text.ok); return text.text; };

describe('dungeon material loot records', () => {
  it('a won contact drops the seeded biome materials on the item pile without touching run ownership', () => {
    for (let seed = 0; seed < 8; seed++) {
      const { fixture, entered } = battle(seed), won = finish(entered, 'playerWin'), floor = currentFloor(won), [record] = floor.loot!;
      const biome = BIOMES.find(entry => entry.version === floor.descriptor.biome)!.id;
      expect(record.cell).toBe(fixture.target);
      expect(record.materials).toEqual(rollMaterialLoot({ seed: won.seed, depth: 1, rewardIndex: 0, biome })
        .map(drop => ({ ...drop, remaining: drop.quantity })));
      expect(record.materials!.every(pile => [biome, 'universal'].includes(MATERIAL_CATALOG[pile.materialId].origin))).toBe(true);
      expect(JSON.stringify(won.ownership)).not.toContain('material:');
    }
  });

  it('is deterministic per seed/depth/slot/biome and absent from dungeons without the flag', () => {
    const a = finish(battle(5).entered, 'playerWin'), b = finish(battle(5).entered, 'playerWin');
    expect(currentFloor(a).loot).toEqual(currentFloor(b).loot);
    const plain = finish(battle(5, false).entered, 'playerWin');
    expect(currentFloor(plain).loot![0]).not.toHaveProperty('materials');
    expect(currentFloor(plain).loot![0].itemId).toBe(currentFloor(a).loot![0].itemId);
  });

  it('desert and forest floors roll different biome materials for the same seed and victory', () => {
    const desert = dungeonMaterialLoot({ seed: 9, depth: 2 }, { biome: 'desert-v1' }, 0);
    const forest = dungeonMaterialLoot({ seed: 9, depth: 2 }, { biome: 'forest-v1' }, 0);
    expect(desert.every(p => ['desert', 'universal'].includes(MATERIAL_CATALOG[p.materialId].origin))).toBe(true);
    expect(forest.every(p => ['forest', 'universal'].includes(MATERIAL_CATALOG[p.materialId].origin))).toBe(true);
    expect(() => dungeonMaterialLoot({ seed: 9, depth: 2 }, { biome: 'moon-v1' as never }, 0)).toThrow(RangeError);
  });

  it('defeat creates no materials', () => {
    for (let seed = 0; seed < 4; seed++) {
      const lost = finish(battle(seed).entered, 'playerLoss');
      expect(lost.phase).toBe('defeat');
      expect(currentFloor(lost).loot ?? []).toEqual([]);
    }
  });

  it('reload keeps rolled piles and partial remaining counts, and rejects rerolled or inflated piles', () => {
    const won = finish(battle(3).entered, 'playerWin'), floor = currentFloor(won), [record] = floor.loot!;
    const withPiles = (materials: unknown) => ({ ...won, floors: won.floors.map((f, i) => i === won.depth - 1
      ? { ...f, loot: [{ ...record, materials }] } : f) });
    const partial = record.materials!.map((pile, i) => i === 0 ? { ...pile, remaining: pile.quantity - 1 } : pile);
    const read = readDungeon(withPiles(partial)); assert(read.ok);
    expect(currentFloor(read.state).loot![0].materials).toEqual(partial);
    const bad = [
      record.materials!.map((p, i) => i === 0 ? { ...p, remaining: p.quantity + 1 } : p),
      record.materials!.map((p, i) => i === 0 ? { ...p, quantity: p.quantity + 1, remaining: p.quantity + 1 } : p),
      record.materials!.map((p, i) => i === 0 ? { ...p, materialId: 'material:storm-coast-storm-pearl' } : p),
      record.materials!.slice(1), [...record.materials!, record.materials![0]],
      record.materials!.map((p, i) => i === 0 ? { ...p, remaining: -1 } : p),
    ];
    for (const materials of bad) expect(readDungeon(withPiles(materials)), JSON.stringify(materials)).toEqual({ ok: false, reason: 'invalidLoot' });
    const { materials: _, ...bare } = record;
    expect(readDungeon({ ...won, floors: won.floors.map((f, i) => i === won.depth - 1 ? { ...f, loot: [bare] } : f) }).ok).toBe(false);
    const { materialLoot: __, ...unflagged } = won;
    expect(readDungeon(unflagged).ok).toBe(false);
  });

  it('requires a seeded encounter policy and the known table version, with or without victory recovery', () => {
    const { fixture } = battle(1), origin = atCell(fixture.state, fixture.approach);
    expect(readDungeon({ ...origin, materialLoot: DUNGEON_MATERIAL_LOOT }).ok).toBe(true); // Ranked v3 has no recovery.
    expect(readDungeon({ ...origin, victoryRecovery: DUNGEON_VICTORY_RECOVERY, materialLoot: 'material-loot-v2' }).ok).toBe(false);
    const legacy = freshDungeon('legacy-materials', 1, LEGACY_ENCOUNTER_POLICY);
    expect(readDungeon({ ...legacy, materialLoot: DUNGEON_MATERIAL_LOOT }).ok).toBe(false);
  });

  it('requires every cleared material contact to retain its unique ordered reward row', async () => {
    const { hashJson } = await import('../../src/domain/contentIdentity');
    const seed = 4, first = finish(battle(seed).entered, 'playerWin');
    const second = dungeonContactApproach(1, seed);
    const entered = checkedDungeon(startDungeonBattle(atCell(first, second.approach), second.target));
    const won = finish(entered, 'playerWin'), floor = currentFloor(won);
    const [earlier, later] = floor.loot!;
    expect(floor.completed).toBe(2);
    expect(floor.loot!.map(row => [row.slot, row.rewardIndex])).toEqual([[0, 0], [1, 1]]);
    const { loot: _, ...withoutLoot } = floor;
    const replace = (next: unknown) => ({ ...won, floors: [next] });
    const depleted = floor.loot!.map(row => ({ ...row, remaining: 0,
      materials: row.materials!.map(pile => ({ ...pile, remaining: 0 })) }));
    const fullyCollected = readDungeon(replace({ ...floor, loot: depleted })); assert(fullyCollected.ok);
    expect(currentFloor(fullyCollected.state).loot).toEqual(depleted);

    const { digest: __, ...envelope } = JSON.parse(reencode(won));
    for (const bad of [withoutLoot, ...[[], [earlier], [later], [earlier, earlier], [later, earlier],
      [earlier, { ...later, rewardIndex: 0 }]].map(loot => ({ ...floor, loot }))]) {
      const payload = replace(bad);
      expect(readDungeon(payload)).toEqual({ ok: false, reason: 'invalidLoot' });
      const body = { ...envelope, payload };
      expect(decodeDungeon(JSON.stringify({ ...body, digest: hashJson(body) })).ok).toBe(false);
    }
  });

  it('reserves material encounter entry for an actual ground-loot contact', () => {
    const fixture = dungeonContactApproach(0, 4), occupied = atCell(fixture.state, fixture.target);
    const legacyEntry = checkedDungeon(startDungeonBattle(occupied));
    expect(startDungeonBattle(withMaterials(occupied))).toEqual({ ok: false, reason: 'remoteEncounter' });
    expect(readDungeon({ ...legacyEntry, victoryRecovery: DUNGEON_VICTORY_RECOVERY,
      materialLoot: DUNGEON_MATERIAL_LOOT })).toEqual({ ok: false, reason: 'invalidPhase' });
  });

  it('moving onto the pile still claims only the item, leaving materials for the account pickup increment', () => {
    const { fixture, entered } = battle(2), won = finish(entered, 'playerWin');
    const moved = stepDungeon(won, { id: won.id, depth: won.depth, revision: won.revision, destination: fixture.target });
    assert(moved.ok, JSON.stringify(moved));
    const record = currentFloor(moved.state).loot![0];
    expect(currentFloor(moved.state).position).toBe(fixture.target);
    expect(record.remaining).toBe(0);
    expect(record.materials).toEqual(currentFloor(won).loot![0].materials);
  });
});

describe('dungeon save format 21', () => {
  it('round-trips material dungeons as format 21 and keeps format 20 for older dungeons', () => {
    const won = finish(battle(4).entered, 'playerWin'), text = reencode(won);
    expect(JSON.parse(text).format).toBe(MATERIAL_LOOT_SAVE_FORMAT);
    const decoded = decodeDungeon(text); assert(decoded.ok);
    expect(decoded.state).toEqual(won);
    expect(reencode(decoded.state)).toBe(text);
    const plain = finish(checkedDungeon(readDungeon({ ...battle(4, false).entered,
      victoryRecovery: DUNGEON_VICTORY_RECOVERY })), 'playerWin');
    expect(JSON.parse(reencode(plain)).format).toBe(20);
    for (const state of [plain, { ...plain, floors: plain.floors.map(({ loot: _, ...floor }) => floor) }]) {
      const bytes = reencode(state), read = decodeDungeon(bytes); assert(read.ok);
      expect(read.state).toEqual(state);
      expect(read.state).not.toHaveProperty('materialLoot');
      expect(reencode(read.state)).toBe(bytes);
    }
  });

  it('never passes material state off as format 20 or vice versa', async () => {
    const { hashJson } = await import('../../src/domain/contentIdentity');
    const won = finish(battle(6).entered, 'playerWin'), envelope = JSON.parse(reencode(won));
    const resign = (patch: Record<string, unknown>) => {
      const { digest: _, ...body } = { ...envelope, ...patch };
      return JSON.stringify({ ...body, digest: hashJson(body) });
    };
    expect(decodeDungeon(resign({ format: 20 }))).toEqual({ ok: false, reason: 'incompatible' });
    const { materialLoot: _m, ...legacyPayload } = won;
    const stripped = { ...legacyPayload, floors: won.floors.map(f => ({ ...f, ...(f.loot ? { loot: f.loot.map(({ materials: _x, ...l }) => l) } : {}) })) };
    expect(decodeDungeon(resign({ payload: stripped })).ok).toBe(false);
  });
});
