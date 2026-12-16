import { BIOMES, type Biome } from '../map/biomes.ts';
import { MATERIAL_CATALOG, materialsForBiome, type MaterialCatalog, type MaterialDef, type MaterialId } from '../content/craftingMaterials.ts';
import { hashJson } from './contentIdentity.ts';
import { rollDie, seedRng, type RngState } from './rng.ts';
import type { MaterialAmount } from './accountInventory.ts';

/**
 * Versioned biome battle-loot table for crafting materials (#890). Pure: no state, storage or battle RNG.
 * Changing any rule below changes drops for an identical seed, so it requires a new table version.
 */
export const MATERIAL_LOOT_TABLE_VERSION = 'material-loot-v1';
/** Independent weighted draws per local-dungeon victory; duplicates of one material combine. */
export const MATERIAL_LOOT_DRAWS = 2;

export interface MaterialLootEntry {
  readonly materialId: MaterialId;
  readonly weight: number;
  readonly minQuantity: number;
  readonly maxQuantity: number;
}
export interface MaterialLootTable { readonly version: typeof MATERIAL_LOOT_TABLE_VERSION; readonly biome: Biome; readonly entries: readonly MaterialLootEntry[] }

/** Commoner materials drop in larger bundles: weight >= 50 gives 1–3, >= 25 gives 1–2, rarer gives exactly 1. */
function bundle(material: MaterialDef): Pick<MaterialLootEntry, 'minQuantity' | 'maxQuantity'> {
  return { minQuantity: 1, maxQuantity: material.rarityWeight >= 50 ? 3 : material.rarityWeight >= 25 ? 2 : 1 };
}

/** The biome's own materials plus universal ones, weighted by catalog rarity, in canonical id order. */
export function materialLootTable(biome: Biome, catalog: MaterialCatalog = MATERIAL_CATALOG): MaterialLootTable {
  if (!BIOMES.some(entry => entry.id === biome)) throw new RangeError('Invalid biome');
  return { version: MATERIAL_LOOT_TABLE_VERSION, biome,
    entries: materialsForBiome(biome, catalog).map(material => ({ materialId: material.id, weight: material.rarityWeight, ...bundle(material) })) };
}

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
export function rollMaterialLoot(roll: MaterialLootRoll, catalog: MaterialCatalog = MATERIAL_CATALOG): readonly MaterialAmount[] {
  const table = materialLootTable(roll.biome, catalog);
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
