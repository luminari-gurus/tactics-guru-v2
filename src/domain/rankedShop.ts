import { type AccountInventory, readAccountInventory } from './accountInventory.ts';
import { type MaterialTrade, tradeMaterial } from './materialTrade.ts';
import { atShop, type DungeonState } from './dungeon';
import { hasShape, isPlainRecord } from './validation.ts';

/** Freeze only the inputs relevant to trade. Never copy a player's gear, pickup history or identity into replay. */
export type ShopBalance = Pick<AccountInventory, 'materials' | 'wallet'>;
export type RankedTrade = { readonly type: 'trade'; readonly quote: MaterialTrade };

export function shopBalance({ materials, wallet }: AccountInventory): ShopBalance {
  return { materials, ...(wallet && { wallet }) };
}

export function readShopBalance(value: unknown): ShopBalance | null {
  if (!isPlainRecord(value) || !hasShape(value, Object.hasOwn(value, 'wallet') ? ['materials','wallet'] : ['materials'])) return null;
  const account = readAccountInventory({ ...value, dungeons: [] });
  return account && shopBalance(account);
}

/** Recompute from a verified world and the prior balance, including price, ownership and overflow checks. */
export function replayTrade(world: DungeonState, before: ShopBalance, quote: unknown): ShopBalance | null {
  if (!atShop(world)) return null;
  const next = tradeMaterial({ ...before, dungeons: [] }, quote);
  return next.ok ? shopBalance(next.inventory) : null;
}
