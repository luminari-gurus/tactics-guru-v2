import { type AccountInventory, readAccountInventory } from './accountInventory.ts';
import { hasShape, isPlainRecord } from './validation.ts';

/** Freeze only the inputs relevant to trade. Never copy a player's gear, pickup history or identity into replay. */
export type ShopBalance = Pick<AccountInventory, 'materials' | 'wallet'>;

export function shopBalance({ materials, wallet }: AccountInventory): ShopBalance {
  return { materials, ...(wallet && { wallet }) };
}

export function readShopBalance(value: unknown): ShopBalance | null {
  if (!isPlainRecord(value) || !hasShape(value, Object.hasOwn(value, 'wallet') ? ['materials','wallet'] : ['materials'])) return null;
  const account = readAccountInventory({ ...value, dungeons: [] });
  return account && shopBalance(account);
}
