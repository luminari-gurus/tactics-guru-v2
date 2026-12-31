import { MATERIAL_CATALOG, isMaterialId, type MaterialId } from '../content/craftingMaterials.ts';
import { grantMaterials, materialQuantity, spendMaterials, type AccountInventory } from './accountInventory.ts';
import { hasShape } from './validation.ts';

export const MATERIAL_SHOP = 'silver-market-v1';
export interface MaterialTrade {
  readonly side: 'sell' | 'buy';
  readonly materialId: MaterialId;
  /** A quote can be used once, and only while the quoted stack is unchanged. */
  readonly revision: number;
  readonly owned: number;
}

export function materialPrice(id: MaterialId, side: MaterialTrade['side']) {
  const { rarityWeight } = MATERIAL_CATALOG[id];
  const price = rarityWeight >= 50 ? 1 : rarityWeight >= 20 ? 2 : 4;
  return side === 'buy' ? price * 2 : price;
}

export function quoteTrade(inventory: AccountInventory, materialId: MaterialId, side: MaterialTrade['side']): MaterialTrade {
  return { materialId, side, revision: inventory.wallet?.revision ?? 0, owned: materialQuantity(inventory, materialId) };
}

export type TradeResult =
  | { readonly ok: true; readonly inventory: AccountInventory }
  | { readonly ok: false; readonly reason: 'invalid' | 'changed' | 'insufficientSilver' | 'full' | 'empty' | 'limit' };

/** One fixed-price unit. The caller supplies the authorized inventory, never a client balance or price. */
export function tradeMaterial(inventory: AccountInventory, input: unknown): TradeResult {
  if (!hasShape(input, ['materialId', 'side', 'revision', 'owned']) || !isMaterialId(input.materialId) ||
    !Object.hasOwn(MATERIAL_CATALOG, input.materialId) || (input.side !== 'buy' && input.side !== 'sell'))
    return { ok: false, reason: 'invalid' };
  const { materialId, side } = input;
  const { silver, revision } = inventory.wallet ?? { silver: 0, revision: 0 };
  if (input.revision !== revision || input.owned !== materialQuantity(inventory, materialId))
    return { ok: false, reason: 'changed' };
  const price = materialPrice(materialId, side);
  const next = silver + (side === 'sell' ? price : -price);
  if (next < 0) return { ok: false, reason: 'insufficientSilver' };
  if (!Number.isSafeInteger(next) || !Number.isSafeInteger(revision + 1)) return { ok: false, reason: 'limit' };
  const amount = [{ materialId, quantity: 1 }];
  let exchanged: AccountInventory;
  if (side === 'sell') {
    const spent = spendMaterials(inventory, amount);
    if (!spent.ok) return { ok: false, reason: 'empty' };
    exchanged = spent.inventory;
  } else {
    const granted = grantMaterials(inventory, amount);
    if (!granted.ok || granted.refused.length) return { ok: false, reason: 'full' };
    exchanged = granted.inventory;
  }
  return { ok: true, inventory: { ...exchanged, wallet: { silver: next, revision: revision + 1 } } };
}
