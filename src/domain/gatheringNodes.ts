import type { Biome } from '../map/biomes.ts';
import type { MaterialId } from '../content/craftingMaterials.ts';
import { hashJson } from './contentIdentity.ts';
import { materialLootTableV1, type MaterialLootTable } from './materialLoot.ts';
import { rollDie, seedRng, type RngState } from './rng.ts';

/**
 * Versioned overworld gathering nodes (#890). Pure: placement and contents come only from the dungeon seed, depth,
 * biome and the floor's fixed geometry, on a dedicated stream that never shares a seed with floor, battle, item-reward
 * or material-loot draws. Changing any rule here changes nodes for an identical seed, so it requires a new version.
 */
export const GATHERING_VERSION = 'gathering-v1';
/** Rolled 0..max per floor: a floor can have no nodes. */
export const GATHERING_MAX_NODES = 2;

export interface GatheringNodePlan {
  readonly index: number;
  readonly cell: number;
  readonly materials: readonly { readonly materialId: MaterialId; readonly quantity: number }[];
}
export interface GatheringFloor {
  readonly seed: number;
  readonly depth: number;
  readonly biome: Biome;
  /** Walkability per cell index (truthy = open). */
  readonly cells: readonly number[];
  /** Cells a node must never occupy: both stairs and every initial encounter cell. */
  readonly reserved: ReadonlySet<number>;
}

const safeCount = (value: unknown, min = 0): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min;

export function gatheringSeed(seed: number, depth: number): number {
  if (!safeCount(seed) || seed > 0xffffffff || !safeCount(depth, 1)) throw new RangeError('Invalid gathering inputs');
  return Number.parseInt(hashJson({ seed, depth, policy: GATHERING_VERSION }).slice(-8), 16);
}

function draw(table: MaterialLootTable, rng: RngState) {
  const total = table.entries.reduce((sum, entry) => sum + entry.weight, 0);
  const roll = rollDie(rng, total);
  let remaining = roll.value;
  for (const entry of table.entries) {
    remaining -= entry.weight;
    if (remaining <= 0) {
      const quantity = rollDie(roll.rng, entry.maxQuantity - entry.minQuantity + 1);
      return { materialId: entry.materialId, quantity: entry.minQuantity + quantity.value - 1, rng: quantity.rng };
    }
  }
  throw new RangeError('Unreachable gathering weight');
}

/** Deterministic nodes for one floor, in ascending cell order. Each node holds one material bundle. */
export function planGatheringNodes(floor: GatheringFloor): readonly GatheringNodePlan[] {
  // Historical gathering saves always draw from the fixed material-loot-v1
  // entries, even if battle loot or the catalog gains a newer table.
  const table = materialLootTableV1(floor.biome);
  let rng = seedRng(gatheringSeed(floor.seed, floor.depth));
  const count = rollDie(rng, GATHERING_MAX_NODES + 1); rng = count.rng;
  const candidates = floor.cells.flatMap((open, cell) => open && !floor.reserved.has(cell) ? [cell] : []);
  const chosen: { cell: number; materialId: MaterialId; quantity: number }[] = [];
  for (let n = 0; n < count.value - 1 && candidates.length; n++) {
    const pick = rollDie(rng, candidates.length); rng = pick.rng;
    const [cell] = candidates.splice(pick.value - 1, 1);
    const bundle = draw(table, rng); rng = bundle.rng;
    chosen.push({ cell, materialId: bundle.materialId, quantity: bundle.quantity });
  }
  return chosen.sort((a, b) => a.cell - b.cell)
    .map(({ cell, materialId, quantity }, index) => ({ index, cell, materials: [{ materialId, quantity }] }));
}
