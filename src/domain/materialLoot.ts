import type { Biome } from '../map/biomes.ts';
import type { MaterialId } from '../content/craftingMaterials.ts';
import { hashJson } from './contentIdentity.ts';
import { rollDie, seedRng, type RngState } from './rng.ts';
import type { MaterialAmount } from './accountInventory.ts';

/**
 * Versioned biome battle-loot table for crafting materials (#890). Pure: no state, storage or battle RNG.
 * Changing any rule below changes drops for an identical seed, so it requires a new table version.
 */
export const MATERIAL_LOOT_TABLE_V1 = 'material-loot-v1';
export const MATERIAL_LOOT_TABLE_VERSION = MATERIAL_LOOT_TABLE_V1;
/** Independent weighted draws per local-dungeon victory; duplicates of one material combine. */
export const MATERIAL_LOOT_DRAWS = 2;

export interface MaterialLootEntry {
  readonly materialId: MaterialId;
  readonly weight: number;
  readonly minQuantity: number;
  readonly maxQuantity: number;
}
export interface MaterialLootTable { readonly version: typeof MATERIAL_LOOT_TABLE_V1; readonly biome: Biome; readonly entries: readonly MaterialLootEntry[] }

// These are the authored v1 rule inputs, not a view of the current material catalog.
// Retain them for historical replays; catalog tuning/additions must not change v1.
type V1Weight = readonly [MaterialId, number];
const V1_UNIVERSAL_WEIGHTS: readonly V1Weight[] = [['material:leather-scrap', 50], ['material:arcane-dust', 15]];
const V1_BIOME_WEIGHTS: Readonly<Partial<Record<Biome, readonly V1Weight[]>>> = {
  'grassland': [['material:grassland-meadow-fiber', 60], ['material:grassland-sunpetal', 30], ['material:grassland-golden-clover', 10]],
  'forest': [['material:forest-pine-resin', 60], ['material:forest-oakheart-wood', 30], ['material:forest-spirit-moss', 10]],
  'desert': [['material:desert-glass-sand', 60], ['material:desert-scarab-chitin', 30], ['material:desert-mirage-pearl', 10]],
  'wetlands': [['material:wetlands-bog-reed', 60], ['material:wetlands-leech-oil', 30], ['material:wetlands-marsh-lotus', 10]],
  'underdeep-caverns': [['material:underdeep-caverns-cave-lichen', 60], ['material:underdeep-caverns-glowcap-spore', 30], ['material:underdeep-caverns-deep-crystal', 10]],
  'quarry': [['material:quarry-rough-stone', 60], ['material:quarry-iron-ore', 30], ['material:quarry-veined-marble', 10]],
  'graveyard': [['material:graveyard-grave-dust', 60], ['material:graveyard-bone-shard', 30], ['material:graveyard-wraith-silk', 10]],
  'ember-wastes': [['material:ember-wastes-cinder-ash', 60], ['material:ember-wastes-obsidian-flake', 30], ['material:ember-wastes-ember-core', 10]],
  'winter-tundra': [['material:winter-tundra-frost-lichen', 60], ['material:winter-tundra-mammoth-wool', 30], ['material:winter-tundra-rime-crystal', 10]],
  'storm-coast': [['material:storm-coast-driftwood', 60], ['material:storm-coast-sea-salt', 30], ['material:storm-coast-storm-pearl', 10]],
  'shattered-citadel': [['material:shattered-citadel-masonry-chip', 60], ['material:shattered-citadel-rusted-plate', 30], ['material:shattered-citadel-sigil-fragment', 10]],
};

/** Commoner v1 materials drop in larger bundles: weight >= 50 gives 1–3, >= 25 gives 1–2, rarer gives exactly 1. */
function bundle(weight: number): Pick<MaterialLootEntry, 'minQuantity' | 'maxQuantity'> {
  return { minQuantity: 1, maxQuantity: weight >= 50 ? 3 : weight >= 25 ? 2 : 1 };
}

/** The fixed v1 biome and universal entries in canonical id order. Each call owns its result. */
export function materialLootTableV1(biome: Biome): MaterialLootTable {
  const weights = Object.hasOwn(V1_BIOME_WEIGHTS, biome) ? V1_BIOME_WEIGHTS[biome] : undefined;
  if (!weights) throw new RangeError('Invalid v1 biome');
  return { version: MATERIAL_LOOT_TABLE_V1, biome,
    entries: [...V1_UNIVERSAL_WEIGHTS, ...weights].map(([materialId, weight]) => ({ materialId, weight, ...bundle(weight) }))
      .sort((a, b) => a.materialId < b.materialId ? -1 : a.materialId > b.materialId ? 1 : 0) };
}
export const materialLootTable = materialLootTableV1;

export interface MaterialLootRoll {
  readonly seed: number;
  readonly depth: number;
  /** The floor's victory ordinal, the same index the item loot record uses. */
  readonly rewardIndex: number;
  readonly biome: Biome;
}
const safeCount = (value: unknown, min = 0): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min;

/** A dedicated stream: never shares a seed with floor, battle or item-reward draws. */
export function materialLootSeed(roll: MaterialLootRoll): number {
  if (!safeCount(roll.seed) || roll.seed > 0xffffffff || !safeCount(roll.depth, 1) || !safeCount(roll.rewardIndex))
    throw new RangeError('Invalid material loot inputs');
  return Number.parseInt(hashJson({ seed: roll.seed, depth: roll.depth, rewardIndex: roll.rewardIndex, biome: roll.biome,
    policy: MATERIAL_LOOT_TABLE_VERSION }).slice(-8), 16);
}

function pick(table: MaterialLootTable, rng: RngState): { entry: MaterialLootEntry; rng: RngState } {
  const total = table.entries.reduce((sum, entry) => sum + entry.weight, 0);
  const roll = rollDie(rng, total);
  let remaining = roll.value;
  for (const entry of table.entries) {
    remaining -= entry.weight;
    if (remaining <= 0) return { entry, rng: roll.rng };
  }
  throw new RangeError('Unreachable material loot weight');
}

/** Identical seed/depth/rewardIndex/biome always yields the same drops, combined by id in canonical order. */
export function rollMaterialLoot(roll: MaterialLootRoll): readonly MaterialAmount[] {
  const table = materialLootTable(roll.biome);
  let rng = seedRng(materialLootSeed(roll));
  const totals = new Map<MaterialId, number>();
  for (let draw = 0; draw < MATERIAL_LOOT_DRAWS; draw++) {
    const picked = pick(table, rng);
    const span = picked.entry.maxQuantity - picked.entry.minQuantity + 1;
    const quantity = rollDie(picked.rng, span);
    rng = quantity.rng;
    totals.set(picked.entry.materialId, (totals.get(picked.entry.materialId) ?? 0) + picked.entry.minQuantity + quantity.value - 1);
  }
  return [...totals].map(([materialId, quantity]) => ({ materialId, quantity }))
    .sort((a, b) => a.materialId < b.materialId ? -1 : a.materialId > b.materialId ? 1 : 0);
}
