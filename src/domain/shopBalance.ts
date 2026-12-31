import { isKeptGear } from './keptGear.ts';
import { type AccountInventory, readAccountInventory } from './accountInventory.ts';
import { rankedDungeonV4, rankedDungeonV5 } from './rankedDungeonVersions.ts';
import { hasShape, isDenseArray, isPlainRecord } from './validation.ts';

/** Freeze only the inputs relevant to trade. Never copy a player's gear, pickup history or identity into replay. */
export type ShopBalance = Pick<AccountInventory, 'materials' | 'wallet'>;

export function shopBalance({ materials, wallet }: AccountInventory | ShopBalance): ShopBalance {
  return { materials, ...(wallet && { wallet }) };
}

export function readShopBalance(value: unknown): ShopBalance | null {
  if (!isPlainRecord(value) || !hasShape(value, Object.hasOwn(value, 'wallet') ? ['materials','wallet'] : ['materials'])) return null;
  const account = readAccountInventory({ ...value, dungeons: [] });
  return account && shopBalance(account);
}

export interface ProfileOpening extends ShopBalance {
  readonly progress: NonNullable<AccountInventory['progress']>;
  readonly gear: NonNullable<AccountInventory['gear']>;
}

/** Never send a dungeon pickup ledger, login, or inventory import receipt to replay. */
export function profileOpening(inventory: AccountInventory): ProfileOpening {
  return { ...shopBalance(inventory), progress: inventory.progress ?? { xp: 0, recipes: [] }, gear: inventory.gear ?? [] };
}

export function readIssuedOpening(id: unknown, input: unknown): ShopBalance | ProfileOpening | null {
  if (id === rankedDungeonV4.id) return readShopBalance(input);
  if (id !== rankedDungeonV5.id || !isPlainRecord(input) || !hasShape(input, ['materials','progress','gear',
      ...(Object.hasOwn(input, 'wallet') ? ['wallet'] : [])]) || !isDenseArray(input.gear)) return null;
  const { gear, ...rest } = input;
  const account = readAccountInventory({ ...rest, dungeons: [], ...(gear.length && { gear }) });
  return account && profileOpening(account);
}

export function issuedGear(opening: ShopBalance | ProfileOpening | undefined, gear: unknown) {
  return !!opening && 'gear' in opening && isKeptGear(gear) && opening.gear.some(piece =>
    piece.instanceId === gear.instanceId && piece.itemId === gear.itemId && piece.rarity === gear.rarity);
}
