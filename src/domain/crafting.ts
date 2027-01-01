import { classGearCatalog } from '../content/items';
import { starterRecipes, type StarterRecipe } from '../content/recipes';
import { hashJson } from './contentIdentity';
import type { DungeonState } from './dungeon';
import { spendMaterials, type AccountInventory } from './accountInventory';
import { grantOwnedItem } from './items';
import { nextUint32, seedRng } from './rng';

export function craftResult(seed: number, recipeId: StarterRecipe, index: number) {
  const recipe = starterRecipes[recipeId];
  const stream = Number.parseInt(hashJson({ policy: 'craft-v1', seed, recipeId, index }).slice(-8), 16);
  const success = nextUint32(seedRng(stream)).value / 2 ** 32 < recipe.chance / 100;
  const output = success ? recipe.success : recipe.fallback;
  return { itemId: recipe.itemId, success, quantity: output.quantity, rarity: output.rarity };
}

export const craftInstanceId = (runId: string, index: number) => runId + ':craft:' + index;

/** A new order must fit either outcome. A paid order only needs room for its actual result. */
export function grantCraft(state: DungeonState, recipeId: StarterRecipe, paid: boolean) {
  const index = state.crafts?.length ?? 0;
  const result = craftResult(state.seed, recipeId, index);
  const def = classGearCatalog[result.itemId];
  const id = craftInstanceId(state.id, index);
  let ownership = state.ownership;
  for (let i = 1; i <= (paid ? result.quantity : starterRecipes[recipeId].success.quantity); i++) {
    const next = grantOwnedItem(ownership, def, id, result.rarity);
    if (!next) return null;
    if (i <= result.quantity) ownership = next;
  }
  return ownership;
}


/** A manual account restore can put the paid list behind the dungeon. A
 * restored dungeon can be behind the account. A divergent prefix is unsafe. */
export function pendingOrder(state: DungeonState, inventory: AccountInventory) {
  const paid = inventory.dungeons.find(entry => entry.id === state.id)?.crafts ?? [];
  const received = state.crafts ?? [];
  if (received.some((id, i) => i < paid.length && paid[i] !== id)) return 'conflict';
  return paid[received.length] ?? null;
}

export function payForCraft(state: DungeonState, inventory: AccountInventory, recipe: StarterRecipe): AccountInventory | null {
  if (pendingOrder(state, inventory)) return null;
  const spent = spendMaterials(inventory, starterRecipes[recipe].costs);
  if (!spent.ok) return null;
  const prior = inventory.dungeons.find(entry => entry.id === state.id);
  const order = { id: state.id, taken: prior?.taken ?? {}, crafts: [...state.crafts ?? [], recipe] };
  return { ...spent.inventory, dungeons: prior
    ? inventory.dungeons.map(entry => entry === prior ? order : entry)
    : [...inventory.dungeons, order] };
}
