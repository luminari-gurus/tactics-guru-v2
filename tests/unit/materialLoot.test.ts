import { describe, expect, it } from 'vitest';
import { BIOMES, type Biome } from '../../src/map/biomes';
import { MATERIAL_CATALOG, MATERIAL_DEFINITIONS, validateMaterialCatalog, type MaterialId } from '../../src/content/craftingMaterials';
import { emptyAccountInventory, grantMaterials } from '../../src/domain/accountInventory';
import { dungeonSeed } from '../../src/domain/dungeon';
import { MATERIAL_LOOT_DRAWS, MATERIAL_LOOT_TABLE_VERSION, materialLootSeed, materialLootTable, rollMaterialLoot } from '../../src/domain/materialLoot';

const origin = (id: MaterialId) => MATERIAL_CATALOG[id].origin;
const roll = (biome: Biome, seed = 42, depth = 1, rewardIndex = 0) => rollMaterialLoot({ seed, depth, rewardIndex, biome });
const many = (biome: Biome, n = 400) => Array.from({ length: n }, (_, i) => roll(biome, 1000 + i, 1 + i % 5, i % 3)).flat();

describe('material loot tables', () => {
  it('cover every biome with its own materials plus universal ones and grantable material ids', () => {
    for (const { id } of BIOMES) {
      const table = materialLootTable(id);
      expect(table.version).toBe(MATERIAL_LOOT_TABLE_VERSION);
      expect(new Set(table.entries.map(e => origin(e.materialId)))).toEqual(new Set([id, 'universal']));
      for (const entry of table.entries) {
        expect(entry.weight).toBeGreaterThan(0);
        expect(entry.minQuantity).toBe(1);
        expect(entry.maxQuantity).toBeGreaterThanOrEqual(1); expect(entry.maxQuantity).toBeLessThanOrEqual(3);
      }
    }
    expect(() => materialLootTable('moon' as Biome)).toThrow(RangeError);
  });

  it('pins every v1 entry, weight, quantity range and canonical order independently of the catalog', () => {
    expect(MATERIAL_LOOT_TABLE_VERSION).toBe('material-loot-v1');
    expect(MATERIAL_LOOT_DRAWS).toBe(2);
    const tables = Object.fromEntries(BIOMES.map(({ id }) => [
      id, materialLootTable(id).entries.map(e => `${e.materialId} ${e.weight} ${e.minQuantity}-${e.maxQuantity}`),
    ]));
    expect(tables).toEqual({
      'grassland': [
        'material:arcane-dust 15 1-1',
        'material:grassland-golden-clover 10 1-1',
        'material:grassland-meadow-fiber 60 1-3',
        'material:grassland-sunpetal 30 1-2',
        'material:leather-scrap 50 1-3',
      ],
      'forest': [
        'material:arcane-dust 15 1-1',
        'material:forest-oakheart-wood 30 1-2',
        'material:forest-pine-resin 60 1-3',
        'material:forest-spirit-moss 10 1-1',
        'material:leather-scrap 50 1-3',
      ],
      'desert': [
        'material:arcane-dust 15 1-1',
        'material:desert-glass-sand 60 1-3',
        'material:desert-mirage-pearl 10 1-1',
        'material:desert-scarab-chitin 30 1-2',
        'material:leather-scrap 50 1-3',
      ],
      'wetlands': [
        'material:arcane-dust 15 1-1',
        'material:leather-scrap 50 1-3',
        'material:wetlands-bog-reed 60 1-3',
        'material:wetlands-leech-oil 30 1-2',
        'material:wetlands-marsh-lotus 10 1-1',
      ],
      'underdeep-caverns': [
        'material:arcane-dust 15 1-1',
        'material:leather-scrap 50 1-3',
        'material:underdeep-caverns-cave-lichen 60 1-3',
        'material:underdeep-caverns-deep-crystal 10 1-1',
        'material:underdeep-caverns-glowcap-spore 30 1-2',
      ],
      'quarry': [
        'material:arcane-dust 15 1-1',
        'material:leather-scrap 50 1-3',
        'material:quarry-iron-ore 30 1-2',
        'material:quarry-rough-stone 60 1-3',
        'material:quarry-veined-marble 10 1-1',
      ],
      'graveyard': [
        'material:arcane-dust 15 1-1',
        'material:graveyard-bone-shard 30 1-2',
        'material:graveyard-grave-dust 60 1-3',
        'material:graveyard-wraith-silk 10 1-1',
        'material:leather-scrap 50 1-3',
      ],
      'ember-wastes': [
        'material:arcane-dust 15 1-1',
        'material:ember-wastes-cinder-ash 60 1-3',
        'material:ember-wastes-ember-core 10 1-1',
        'material:ember-wastes-obsidian-flake 30 1-2',
        'material:leather-scrap 50 1-3',
      ],
      'winter-tundra': [
        'material:arcane-dust 15 1-1',
        'material:leather-scrap 50 1-3',
        'material:winter-tundra-frost-lichen 60 1-3',
        'material:winter-tundra-mammoth-wool 30 1-2',
        'material:winter-tundra-rime-crystal 10 1-1',
      ],
      'storm-coast': [
        'material:arcane-dust 15 1-1',
        'material:leather-scrap 50 1-3',
        'material:storm-coast-driftwood 60 1-3',
        'material:storm-coast-sea-salt 30 1-2',
        'material:storm-coast-storm-pearl 10 1-1',
      ],
      'shattered-citadel': [
        'material:arcane-dust 15 1-1',
        'material:leather-scrap 50 1-3',
        'material:shattered-citadel-masonry-chip 60 1-3',
        'material:shattered-citadel-rusted-plate 30 1-2',
        'material:shattered-citadel-sigil-fragment 10 1-1',
      ],
    });
  });

  it('cannot be rerolled by supplying a differently weighted valid catalog at runtime', () => {
    const changed = validateMaterialCatalog(MATERIAL_DEFINITIONS.map(def =>
      def.id === 'material:desert-mirage-pearl' ? { ...def, rarityWeight: 50 } : def));
    expect(changed.ok).toBe(true);
    if (!changed.ok) throw new Error('Expected a valid changed catalog');
    const input = { seed: 0, depth: 1, rewardIndex: 0, biome: 'desert' } as const;
    const expected = [
      { materialId: 'material:arcane-dust', quantity: 1 },
      { materialId: 'material:desert-glass-sand', quantity: 2 },
    ];
    expect(rollMaterialLoot(input)).toEqual(expected);
    // JavaScript callers can still pass extra arguments; they must not affect the fixed v1 policy.
    expect(Reflect.apply(materialLootTable, undefined, ['desert', changed.catalog])).toEqual(materialLootTable('desert'));
    expect(Reflect.apply(rollMaterialLoot, undefined, [input, changed.catalog])).toEqual(expected);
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
