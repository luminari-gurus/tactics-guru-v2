import { craftInstanceId } from './crafting';
import { starterRecipes, type StarterRecipe } from '../content/recipes';
import { isKeptGear } from './keptGear';
import { spendMaterials, grantMaterials, type MaterialAmount } from './accountInventory';
import { canonical } from './contentIdentity';
import { dungeonMaterialSourcesHere, settleDungeonMaterialPickup, type DungeonMaterialClaim } from './dungeon';
import { type MaterialTrade, tradeMaterial } from './materialTrade.ts';
import { craftDungeon, atShop, type DungeonState } from './dungeon';
import { shopBalance, type ShopBalance } from './shopBalance.ts';
export { shopBalance, readShopBalance, type ShopBalance } from './shopBalance.ts';
export type RankedTrade = { readonly type: 'trade'; readonly quote: MaterialTrade };

/** Recompute from a verified world and the prior balance, including price, ownership and overflow checks. */
export function replayTrade(world: DungeonState, before: ShopBalance, quote: unknown): ShopBalance | null {
  if (!atShop(world)) return null;
  const next = tradeMaterial({ ...before, dungeons: [] }, quote);
  return next.ok ? shopBalance(next.inventory) : null;
}

export type RankedPickup = { readonly type: 'gather'; readonly claims: readonly DungeonMaterialClaim[] };
export type RankedCraft = { readonly type: 'craft'; readonly recipeId: StarterRecipe };
export type RankedAccountAction = RankedTrade | RankedPickup | RankedCraft;

export function isAccountAction(input?: {type: string}): input is RankedAccountAction {
  return input?.type === 'trade' || input?.type === 'gather' || input?.type === 'craft';
}

export function replayCraft(world: DungeonState, balance: ShopBalance, input: RankedCraft) {
  if (!world.profileStash) return null;
  const next = craftDungeon(world, input.recipeId);
  if (!next.ok) return null;
  const costs = starterRecipes[input.recipeId].costs;
  const spent = spendMaterials({ ...balance, dungeons: [] }, costs);
  if (!spent.ok) return null;
  const id = craftInstanceId(world.id, world.crafts?.length ?? 0);
  const piece = next.state.ownership.equipment.find(item => item.instanceId === id);
  return { world: next.state, balance: shopBalance(spent.inventory), costs, deposit: isKeptGear(piece) ? [piece] : [] };
}

/** Select only actual piles under the party. The browser previews this operation
 * and the verifier independently repeats it from the issued world and balance. */
export function planRankedPickup(world: DungeonState, balance: ShopBalance) {
  if (!world.profileStash) return null;
  const claims: DungeonMaterialClaim[] = [], accepted: MaterialAmount[] = [], refused: MaterialAmount[] = [];
  let current = balance;
  for (const source of dungeonMaterialSourcesHere(world)) {
    const offered = source.materials!;
    const amounts = offered.filter(pile => pile.remaining > 0).map(pile =>
      ({ materialId: pile.materialId, quantity: pile.remaining }));
    const grant = grantMaterials({ ...current, dungeons: [] }, amounts);
    if (!grant.ok) return null;
    refused.push(...grant.refused);
    if (!grant.accepted.length) continue;
    accepted.push(...grant.accepted);
    claims.push({ lootId: source.id, before: offered, refused: grant.refused });
    current = shopBalance(grant.inventory);
  }
  const action: RankedPickup = { type: 'gather', claims };
  return { action, accepted, refused, after: current };
}

export function replayPickup(world: DungeonState, balance: ShopBalance, input: RankedPickup) {
  const plan = planRankedPickup(world, balance);
  if (!plan?.accepted.length || canonical(plan.action) !== canonical(input)) return null;
  const result = settleDungeonMaterialPickup(world, plan.action.claims);
  return result.ok ? { world: result.state, balance: plan.after } : null;
}
