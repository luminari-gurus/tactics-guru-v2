import { classGearCatalog } from '../content/items';
import { starterRecipes, type StarterRecipe } from '../content/recipes';
import { hashJson } from './contentIdentity';
import type { DungeonState } from './dungeon';
import { grantOwnedItem } from './items';
import { nextUint32, seedRng } from './rng';

export function craftResult(seed: number, recipeId: StarterRecipe, index: number) {
  const recipe = starterRecipes[recipeId];
  const stream = Number.parseInt(hashJson({ policy: 'craft-v1', seed, recipeId, index }).slice(-8), 16);
  const success = nextUint32(seedRng(stream)).value / 2 ** 32 < recipe.chance / 100;
  const output = success ? recipe.success : recipe.fallback;
  return { itemId: recipe.itemId, success, quantity: output.quantity, rarity: output.rarity };
}

/** A new order must fit either outcome. A paid order only needs room for its actual result. */
export function grantCraft(state: DungeonState, recipeId: StarterRecipe, paid: boolean) {
  const index = state.crafts?.length ?? 0;
  const result = craftResult(state.seed, recipeId, index);
  const def = classGearCatalog[result.itemId];
  const id = state.id + ':craft:' + index;
  let ownership = state.ownership;
  for (let i = 1; i <= (paid ? result.quantity : starterRecipes[recipeId].success.quantity); i++) {
    const next = grantOwnedItem(ownership, def, id, result.rarity);
    if (!next) return null;
    if (i <= result.quantity) ownership = next;
  }
  return ownership;
}
