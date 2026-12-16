import { describe, expect, it } from 'vitest';
import { BIOMES, type Biome } from '../../src/map/biomes';
import { MATERIAL_CATALOG, type MaterialId } from '../../src/content/craftingMaterials';
import { emptyAccountInventory, grantMaterials } from '../../src/domain/accountInventory';
import { dungeonSeed } from '../../src/domain/dungeon';
import { MATERIAL_LOOT_DRAWS, MATERIAL_LOOT_TABLE_VERSION, materialLootSeed, materialLootTable, rollMaterialLoot } from '../../src/domain/materialLoot';

const origin = (id: MaterialId) => MATERIAL_CATALOG[id].origin;
const roll = (biome: Biome, seed = 42, depth = 1, rewardIndex = 0) => rollMaterialLoot({ seed, depth, rewardIndex, biome });
const many = (biome: Biome, n = 400) => Array.from({ length: n }, (_, i) => roll(biome, 1000 + i, 1 + i % 5, i % 3)).flat();

describe('material loot tables', () => {
  it('cover every biome with its own materials plus universal ones, weighted by catalog rarity', () => {
    for (const { id } of BIOMES) {
      const table = materialLootTable(id);
      expect(table.version).toBe(MATERIAL_LOOT_TABLE_VERSION);
      expect(new Set(table.entries.map(e => origin(e.materialId)))).toEqual(new Set([id, 'universal']));
      for (const entry of table.entries) {
        expect(entry.weight).toBe(MATERIAL_CATALOG[entry.materialId].rarityWeight);
        expect(entry.minQuantity).toBe(1);
        expect(entry.maxQuantity).toBeGreaterThanOrEqual(1); expect(entry.maxQuantity).toBeLessThanOrEqual(3);
      }
    }
    expect(() => materialLootTable('moon' as Biome)).toThrow(RangeError);
  });
});

describe('rollMaterialLoot', () => {
  it('is deterministic for identical seed/depth/rewardIndex/biome and varies with each input', () => {
    expect(roll('desert', 7, 3, 1)).toEqual(roll('desert', 7, 3, 1));
    const base = JSON.stringify(Array.from({ length: 20 }, (_, i) => roll('desert', i)));
    expect(JSON.stringify(Array.from({ length: 20 }, (_, i) => roll('desert', i, 2)))).not.toBe(base);
    expect(JSON.stringify(Array.from({ length: 20 }, (_, i) => roll('desert', i, 1, 1)))).not.toBe(base);
  });

  it('pins the v1 output so table or stream changes require a new version', () => {
    expect(roll('forest', 12345, 2, 1)).toMatchInlineSnapshot(`
      [
        {
          "materialId": "material:forest-oakheart-wood",
          "quantity": 2,
        },
        {
          "materialId": "material:forest-pine-resin",
          "quantity": 1,
        },
      ]
    `);
    expect(roll('ember-wastes', 1, 1, 0)).toMatchInlineSnapshot(`
      [
        {
          "materialId": "material:ember-wastes-cinder-ash",
          "quantity": 2,
        },
        {
          "materialId": "material:leather-scrap",
          "quantity": 2,
        },
      ]
    `);
  });

  it('desert and forest victories draw different biome materials and shared universal ones', () => {
    const desert = many('desert'), forest = many('forest');
    const own = (drops: typeof desert, biome: Biome) => new Set(drops.filter(d => origin(d.materialId) === biome).map(d => d.materialId));
    const universal = (drops: typeof desert) => new Set(drops.filter(d => origin(d.materialId) === 'universal').map(d => d.materialId));
    expect(desert.every(d => ['desert', 'universal'].includes(origin(d.materialId)))).toBe(true);
    expect(forest.every(d => ['forest', 'universal'].includes(origin(d.materialId)))).toBe(true);
    expect(own(desert, 'desert').size).toBe(3); expect(own(forest, 'forest').size).toBe(3);
    expect(universal(desert)).toEqual(universal(forest));
    expect(universal(desert).size).toBe(2);
  });

  it('returns combined, sorted, in-range bundles that rarer materials drop less often', () => {
    const counts = new Map<MaterialId, number>();
    for (let i = 0; i < 600; i++) {
      const drops = roll('quarry', i);
      expect(drops.map(d => d.materialId)).toEqual([...new Set(drops.map(d => d.materialId))].sort());
      const total = drops.reduce((sum, d) => sum + d.quantity, 0);
      expect(total).toBeGreaterThanOrEqual(MATERIAL_LOOT_DRAWS); expect(total).toBeLessThanOrEqual(MATERIAL_LOOT_DRAWS * 3);
      for (const d of drops) counts.set(d.materialId, (counts.get(d.materialId) ?? 0) + 1);
      expect(grantMaterials(emptyAccountInventory(), drops).ok).toBe(true);
    }
    expect(counts.get('material:quarry-rough-stone' as MaterialId)!).toBeGreaterThan(counts.get('material:quarry-veined-marble' as MaterialId)!);
    expect(counts.get('material:quarry-iron-ore' as MaterialId)!).toBeGreaterThan(counts.get('material:quarry-veined-marble' as MaterialId)!);
  });

  it('uses its own seed stream, never the item-reward seed', () => {
    for (let i = 0; i < 50; i++) expect(materialLootSeed({ seed: i, depth: 1, rewardIndex: 0, biome: 'forest' })).not.toBe(dungeonSeed(i, 1, 'reward', 0));
    for (const bad of [{ seed: -1, depth: 1 }, { seed: 2 ** 32, depth: 1 }, { seed: 1, depth: 0 }, { seed: 1, depth: 1, rewardIndex: 1.5 }])
      expect(() => materialLootSeed({ rewardIndex: 0, biome: 'forest', ...bad })).toThrow(RangeError);
  });
});
