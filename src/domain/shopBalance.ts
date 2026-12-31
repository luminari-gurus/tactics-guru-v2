import { hashJson } from './contentIdentity.ts';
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
  /** Only a browser capture may contain this reference. The issuer and worker require the full array. */
  readonly gearRef?: string;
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

/** The account can outgrow a whole replay. Keep small openings usable offline,
 * but never count a large stash against the 256 KiB action budget. */
export function capturedOpening(opening: ShopBalance | ProfileOpening): ShopBalance | ProfileOpening {
  if (!('gear' in opening) || opening.gear.length <= 64) return opening;
  return { ...opening, gear: [], gearRef: hashJson(opening.gear) };
}

export function readCapturedOpening(id: unknown, input: unknown): ShopBalance | ProfileOpening | null {
  if (!isPlainRecord(input) || !Object.hasOwn(input, 'gearRef')) return readIssuedOpening(id, input);
  const { gearRef, ...rest } = input;
  if (typeof gearRef !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(gearRef)) return null;
  const parsed = readIssuedOpening(id, rest);
  return parsed && 'gear' in parsed && !parsed.gear.length ? { ...parsed, gearRef } : null;
}

export function issuedGear(opening: ShopBalance | ProfileOpening | undefined, gear: unknown) {
  return !!opening && 'gear' in opening && isKeptGear(gear) && opening.gear.some(piece =>
    piece.instanceId === gear.instanceId && piece.itemId === gear.itemId && piece.rarity === gear.rarity);
}
