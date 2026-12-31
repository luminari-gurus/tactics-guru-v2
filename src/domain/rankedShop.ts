import { type MaterialTrade, tradeMaterial } from './materialTrade.ts';
import { atShop, type DungeonState } from './dungeon';
import { shopBalance, type ShopBalance } from './shopBalance.ts';
export { shopBalance, readShopBalance, type ShopBalance } from './shopBalance.ts';
export type RankedTrade = { readonly type: 'trade'; readonly quote: MaterialTrade };

/** Recompute from a verified world and the prior balance, including price, ownership and overflow checks. */
export function replayTrade(world: DungeonState, before: ShopBalance, quote: unknown): ShopBalance | null {
  if (!atShop(world)) return null;
  const next = tradeMaterial({ ...before, dungeons: [] }, quote);
  return next.ok ? shopBalance(next.inventory) : null;
}
