import { HEALING_DRAUGHT_ID } from './items.ts';
import type { RecipeId } from './recipeIds.ts';

export const WORKSHOPS = 'workshop-v1';
export const starterRecipes = {
  'recipe:healing-draught': {
    itemId: HEALING_DRAUGHT_ID, chance: 70,
    costs: [{ materialId: 'material:leather-scrap', quantity: 2 }, { materialId: 'material:arcane-dust', quantity: 1 }],
    success: { quantity: 2, rarity: undefined }, fallback: { quantity: 1, rarity: undefined },
  },
  'recipe:warding-charm': {
    itemId: 'item:warding_charm', chance: 50,
    costs: [{ materialId: 'material:leather-scrap', quantity: 4 }, { materialId: 'material:arcane-dust', quantity: 2 }],
    success: { quantity: 1, rarity: 'rare' }, fallback: { quantity: 1, rarity: 'common' },
  },
} as const satisfies Partial<Record<RecipeId, unknown>>;
export type StarterRecipe = keyof typeof starterRecipes;
export const isStarterRecipe = (id: unknown): id is StarterRecipe =>
  typeof id === 'string' && Object.hasOwn(starterRecipes, id);
