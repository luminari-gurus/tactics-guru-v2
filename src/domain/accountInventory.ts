import { MATERIAL_BOUNDS, MATERIAL_CATALOG, isMaterialId, type MaterialCatalog, type MaterialId } from '../content/craftingMaterials.ts';
import { canonical, hashJson } from './contentIdentity.ts';
import { hasShape, isDenseArray } from './validation.ts';

/** Account-level crafting inventory (#889). Holds no run id and never touches dungeon/run `ItemOwnership`. */
export interface MaterialStack { readonly materialId: MaterialId; readonly quantity: number }
export interface MaterialAmount { readonly materialId: MaterialId; readonly quantity: number }
/**
 * Proof that one world pickup (a loot pile or gathering-node claim) already reached the account. It is written in
 * the same account write as its grant, so a retry after a crash between the account write and the world save
 * replays the receipt instead of granting twice (#890).
 */
export interface MaterialPickupReceipt { readonly key: string; readonly accepted: readonly MaterialAmount[] }
export interface AccountInventory { readonly materials: readonly MaterialStack[]; readonly pickups: readonly MaterialPickupReceipt[] }

/** Without a safe acknowledgement/GC protocol, every retained key can still
 * be replayed. At capacity callers must leave newly accepted piles untouched. */
export const PICKUP_RECEIPT_LIMIT = 32;
const RECEIPT_KEY = /^[A-Za-z0-9:_-]{1,160}$/;
const RECEIPT_AMOUNTS_MAX = 8;

export const emptyAccountInventory = (): AccountInventory => ({ materials: [], pickups: [] });
const byId = (a: { readonly materialId: string }, b: { readonly materialId: string }) =>
  a.materialId < b.materialId ? -1 : a.materialId > b.materialId ? 1 : 0;
const positive = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;
const stackMax = (catalog: MaterialCatalog, id: MaterialId) => catalog[id].stackMax;

export function materialQuantity(inventory: AccountInventory, materialId: MaterialId): number {
  return inventory.materials.find(stack => stack.materialId === materialId)?.quantity ?? 0;
}

/** Known ids, positive quantities (capped at stackMax when `capped`), no duplicates, canonical id order. */
function readStacks(input: unknown, max: number, catalog: MaterialCatalog, capped: boolean): MaterialStack[] | null {
  if (!isDenseArray(input, max)) return null;
  const stacks: MaterialStack[] = [];
  for (const entry of input) {
    if (!hasShape(entry, ['materialId', 'quantity']) || !isMaterialId(entry.materialId) || !Object.hasOwn(catalog, entry.materialId) ||
      !positive(entry.quantity, capped ? stackMax(catalog, entry.materialId) : MATERIAL_BOUNDS.stack.max)) return null;
    const stack = { materialId: entry.materialId, quantity: entry.quantity };
    if (stacks.length && byId(stacks[stacks.length - 1], stack) >= 0) return null;
    stacks.push(stack);
  }
  return stacks;
}

/** Format 1 body (materials only), read as an account with no pickup receipts. */
export function readAccountInventoryV1(input: unknown, catalog: MaterialCatalog = MATERIAL_CATALOG): AccountInventory | null {
  if (!hasShape(input, ['materials'])) return null;
  const materials = readStacks(input.materials, Object.keys(catalog).length, catalog, true);
  return materials ? { materials, pickups: [] } : null;
}

/** Strict current reader: valid stacks plus unique, bounded receipts in write order (oldest first). Returns null otherwise. */
export function readAccountInventory(input: unknown, catalog: MaterialCatalog = MATERIAL_CATALOG): AccountInventory | null {
  if (!hasShape(input, ['materials', 'pickups']) || !isDenseArray(input.pickups, PICKUP_RECEIPT_LIMIT)) return null;
  const materials = readStacks(input.materials, Object.keys(catalog).length, catalog, true);
  if (!materials) return null;
  const pickups: MaterialPickupReceipt[] = [];
  for (const entry of input.pickups) {
    if (!hasShape(entry, ['key', 'accepted']) || typeof entry.key !== 'string' || !RECEIPT_KEY.test(entry.key) ||
      pickups.some(receipt => receipt.key === entry.key)) return null;
    const accepted = readStacks(entry.accepted, RECEIPT_AMOUNTS_MAX, catalog, false);
    if (!accepted?.length) return null;
    pickups.push({ key: entry.key, accepted });
  }
  return { materials, pickups };
}

/** Sum a request by id, rejecting unknown ids, non-positive/unsafe quantities and unsafe per-id totals. */
function combine(amounts: readonly MaterialAmount[], catalog: MaterialCatalog): Map<MaterialId, number> | null {
  if (!isDenseArray(amounts as unknown, MATERIAL_BOUNDS.definitions.max)) return null;
  const totals = new Map<MaterialId, number>();
  for (const amount of amounts) {
    if (!hasShape(amount, ['materialId', 'quantity']) || !isMaterialId(amount.materialId) || !Object.hasOwn(catalog, amount.materialId) ||
      !positive(amount.quantity, Number.MAX_SAFE_INTEGER)) return null;
    const total = (totals.get(amount.materialId) ?? 0) + amount.quantity;
    if (!Number.isSafeInteger(total)) return null;
    totals.set(amount.materialId, total);
  }
  return totals;
}
const withStacks = (inventory: AccountInventory, totals: ReadonlyMap<MaterialId, number>): AccountInventory => {
  const merged = new Map(inventory.materials.map(stack => [stack.materialId, stack.quantity]));
  for (const [id, quantity] of totals) merged.set(id, quantity);
  return { ...inventory,
    materials: [...merged].filter(([, quantity]) => quantity > 0).map(([materialId, quantity]) => ({ materialId, quantity })).sort(byId) };
};

export type MaterialGrantResult =
  | { readonly ok: true; readonly inventory: AccountInventory; readonly accepted: readonly MaterialAmount[]; readonly refused: readonly MaterialAmount[] }
  | { readonly ok: false; readonly reason: 'invalidGrant' };

/** Adds what fits under each stack cap. Overflowing units are refused (reported, left with the caller's pile), never clamped away;
 * already-owned stacks are unchanged by a refusal. An invalid request changes nothing. */
export function grantMaterials(inventory: AccountInventory, grants: readonly MaterialAmount[], catalog: MaterialCatalog = MATERIAL_CATALOG): MaterialGrantResult {
  const totals = combine(grants, catalog);
  if (!totals) return { ok: false, reason: 'invalidGrant' };
  const next = new Map<MaterialId, number>(), accepted: MaterialAmount[] = [], refused: MaterialAmount[] = [];
  for (const [materialId, quantity] of totals) {
    const owned = materialQuantity(inventory, materialId), room = stackMax(catalog, materialId) - owned;
    const fits = Math.max(0, Math.min(room, quantity));
    if (fits) { accepted.push({ materialId, quantity: fits }); next.set(materialId, owned + fits); }
    if (quantity > fits) refused.push({ materialId, quantity: quantity - fits });
  }
  return { ok: true, inventory: withStacks(inventory, next), accepted: accepted.sort(byId), refused: refused.sort(byId) };
}

export type MaterialPickupResult =
  | { readonly ok: true; readonly inventory: AccountInventory; readonly accepted: readonly MaterialAmount[]; readonly refused: readonly MaterialAmount[];
      /** True when this key was already granted: the inventory is unchanged and `accepted` is the recorded grant. */
      readonly replayed: boolean }
  | { readonly ok: false; readonly reason: 'invalidPickup' | 'receiptCapacity' };

/** What remains of `offered` after `accepted` is taken out. */
function remainder(offered: ReadonlyMap<MaterialId, number>, accepted: readonly MaterialAmount[]): MaterialAmount[] {
  const left = new Map(offered);
  for (const amount of accepted) left.set(amount.materialId, (left.get(amount.materialId) ?? 0) - amount.quantity);
  return [...left].filter(([, quantity]) => quantity > 0).map(([materialId, quantity]) => ({ materialId, quantity })).sort(byId);
}

/**
 * Idempotent world pickup. `key` must identify this claim uniquely (for a pile: its loot id plus the units left on it
 * before the claim, which every accepting claim lowers). A first claim grants what fits and records a receipt in the
 * same inventory value; a repeated key replays that receipt. A claim that accepts nothing records nothing.
 */
export function claimMaterialPickup(inventory: AccountInventory, key: string, offered: readonly MaterialAmount[],
  catalog: MaterialCatalog = MATERIAL_CATALOG): MaterialPickupResult {
  const totals = combine(offered, catalog);
  if (typeof key !== 'string' || !RECEIPT_KEY.test(key) || !totals || totals.size > RECEIPT_AMOUNTS_MAX) return { ok: false, reason: 'invalidPickup' };
  const receipt = inventory.pickups.find(entry => entry.key === key);
  if (receipt) {
    if (receipt.accepted.some(amount => amount.quantity > (totals.get(amount.materialId) ?? 0))) return { ok: false, reason: 'invalidPickup' };
    return { ok: true, inventory, accepted: receipt.accepted, refused: remainder(totals, receipt.accepted), replayed: true };
  }
  const granted = grantMaterials(inventory, offered, catalog);
  if (!granted.ok) return { ok: false, reason: 'invalidPickup' };
  if (!granted.accepted.length) return { ok: true, inventory, accepted: [], refused: granted.refused, replayed: false };
  if (inventory.pickups.length >= PICKUP_RECEIPT_LIMIT) return { ok: false, reason: 'receiptCapacity' };
  const pickups = [...inventory.pickups, { key, accepted: granted.accepted }];
  return { ok: true, inventory: { ...granted.inventory, pickups }, accepted: granted.accepted, refused: granted.refused, replayed: false };
}

export type MaterialSpendResult = { readonly ok: true; readonly inventory: AccountInventory }
  | { readonly ok: false; readonly reason: 'invalidSpend' | 'insufficient' };

/** All-or-nothing: spends every requested unit or changes nothing. */
export function spendMaterials(inventory: AccountInventory, costs: readonly MaterialAmount[], catalog: MaterialCatalog = MATERIAL_CATALOG): MaterialSpendResult {
  const totals = combine(costs, catalog);
  if (!totals) return { ok: false, reason: 'invalidSpend' };
  const next = new Map<MaterialId, number>();
  for (const [materialId, quantity] of totals) {
    const owned = materialQuantity(inventory, materialId);
    if (owned < quantity) return { ok: false, reason: 'insufficient' };
    next.set(materialId, owned - quantity);
  }
  return { ok: true, inventory: withStacks(inventory, next) };
}

// ---- Versioned save envelope (pattern of runRecords/runRecordsStorage) ----

export const ACCOUNT_INVENTORY_SAVE_KIND = 'tactics-guru/account-inventory';
/** 2 adds pickup receipts (#890). Format 1 saves are still read, as accounts with no receipts. */
export const ACCOUNT_INVENTORY_FORMAT = 2;
export const ACCOUNT_INVENTORY_MAX_CODE_UNITS = 32_000;
export type AccountInventoryDecode = { readonly ok: true; readonly inventory: AccountInventory }
  | { readonly ok: false; readonly reason: 'corrupt' | 'unknownKind' | 'unknownFormat' | 'invalid' };

/** One explicit reader per format. A future format bump must add its own entry (and migrate older bodies) here. */
const READERS: Readonly<Record<number, (body: unknown, catalog: MaterialCatalog) => AccountInventory | null>> = {
  1: (body, catalog) => readAccountInventoryV1(body, catalog),
  2: (body, catalog) => readAccountInventory(body, catalog),
};

export function encodeAccountInventory(inventory: AccountInventory, catalog: MaterialCatalog = MATERIAL_CATALOG): string | null {
  const checked = readAccountInventory(inventory, catalog);
  if (!checked) return null;
  const body = checked.pickups.length
    ? { kind: ACCOUNT_INVENTORY_SAVE_KIND, format: ACCOUNT_INVENTORY_FORMAT, inventory: checked }
    : { kind: ACCOUNT_INVENTORY_SAVE_KIND, format: 1, inventory: { materials: checked.materials } };
  const text = canonical({ ...body, digest: hashJson(body) });
  return text.length <= ACCOUNT_INVENTORY_MAX_CODE_UNITS ? text : null;
}

/** Fails closed: oversize, unparsable, wrong digest, other kinds, unknown formats and invalid bodies are all rejected. */
export function decodeAccountInventory(text: string, catalog: MaterialCatalog = MATERIAL_CATALOG): AccountInventoryDecode {
  if (typeof text !== 'string' || text.length > ACCOUNT_INVENTORY_MAX_CODE_UNITS) return { ok: false, reason: 'corrupt' };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { ok: false, reason: 'corrupt' }; }
  if (!hasShape(value, ['kind', 'format', 'inventory', 'digest'])) return { ok: false, reason: 'corrupt' };
  const { digest, ...body } = value;
  let expected: string;
  try { expected = hashJson(body); } catch { return { ok: false, reason: 'corrupt' }; }
  if (typeof digest !== 'string' || digest !== expected) return { ok: false, reason: 'corrupt' };
  if (body.kind !== ACCOUNT_INVENTORY_SAVE_KIND) return { ok: false, reason: 'unknownKind' };
  const reader = typeof body.format === 'number' && Object.hasOwn(READERS, body.format) ? READERS[body.format] : undefined;
  if (!reader) return { ok: false, reason: 'unknownFormat' };
  const inventory = reader(body.inventory, catalog);
  return inventory ? { ok: true, inventory } : { ok: false, reason: 'invalid' };
}
