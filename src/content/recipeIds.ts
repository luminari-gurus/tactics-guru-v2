/** Persistent identifiers for the first item families. Discovery and workshop
 * rules can extend this list without changing the meaning of a saved ID. */
export const recipeIds = ['recipe:aiming-charm', 'recipe:healing-draught', 'recipe:revive-kit', 'recipe:warding-charm'] as const;
export type RecipeId = typeof recipeIds[number];

export function isRecipeId(id: unknown): id is RecipeId {
  return typeof id === 'string' && recipeIds.some(known => id === known);
}
