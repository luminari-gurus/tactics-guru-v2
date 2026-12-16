import { MATERIAL_BOUNDS, MATERIAL_CATALOG, isMaterialId, type MaterialCatalog, type MaterialId } from '../content/craftingMaterials.ts';
import { canonical, hashJson } from './contentIdentity.ts';
import { hasShape, isDenseArray } from './validation.ts';

/** Account-level crafting inventory (#889). Holds no run id and never touches dungeon/run `ItemOwnership`. */
export interface MaterialStack { readonly materialId: MaterialId; readonly quantity: number }
export interface AccountInventory { readonly materials: readonly MaterialStack[] }
export interface MaterialAmount { readonly materialId: MaterialId; readonly quantity: number }

export const emptyAccountInventory = (): AccountInventory => ({ materials: [] });
const byId = (a: { readonly materialId: string }, b: { readonly materialId: string }) =>
  a.materialId < b.materialId ? -1 : a.materialId > b.materialId ? 1 : 0;
const positive = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;
const stackMax = (catalog: MaterialCatalog, id: MaterialId) => catalog[id].stackMax;
/** Per-request ceiling: nothing legitimate asks for more than a full stack per material id. */
const REQUEST_MAX = MATERIAL_BOUNDS.stack.max * 4;

export function materialQuantity(inventory: AccountInventory, materialId: MaterialId): number {
  return inventory.materials.find(stack => stack.materialId === materialId)?.quantity ?? 0;
}

/** Strict reader: known ids, 1..stackMax per stack, no duplicates, canonical id order. Returns null otherwise. */
export function readAccountInventory(input: unknown, catalog: MaterialCatalog = MATERIAL_CATALOG): AccountInventory | null {
  if (!hasShape(input, ['materials']) || !isDenseArray(input.materials, Object.keys(catalog).length)) return null;
  const materials: MaterialStack[] = [];
  for (const entry of input.materials) {
    if (!hasShape(entry, ['materialId', 'quantity']) || !isMaterialId(entry.materialId) || !Object.hasOwn(catalog, entry.materialId) ||
      !positive(entry.quantity, stackMax(catalog, entry.materialId))) return null;
    const stack = { materialId: entry.materialId, quantity: entry.quantity };
    if (materials.length && byId(materials[materials.length - 1], stack) >= 0) return null;
    materials.push(stack);
  }
  return { materials };
}

/** Sum a request by id. Null if any id is unknown or any quantity is not a positive integer. */
function combine(amounts: readonly MaterialAmount[], catalog: MaterialCatalog): Map<MaterialId, number> | null {
  if (!isDenseArray(amounts as unknown, 256)) return null;
  const totals = new Map<MaterialId, number>();
  for (const amount of amounts) {
    if (!hasShape(amount, ['materialId', 'quantity']) || !isMaterialId(amount.materialId) || !Object.hasOwn(catalog, amount.materialId) ||
      !positive(amount.quantity, REQUEST_MAX)) return null;
    const total = (totals.get(amount.materialId) ?? 0) + amount.quantity;
    if (total > REQUEST_MAX) return null;
    totals.set(amount.materialId, total);
  }
  return totals;
}
const withStacks = (inventory: AccountInventory, totals: ReadonlyMap<MaterialId, number>): AccountInventory => {
  const merged = new Map(inventory.materials.map(stack => [stack.materialId, stack.quantity]));
  for (const [id, quantity] of totals) merged.set(id, quantity);
  return { materials: [...merged].filter(([, quantity]) => quantity > 0).map(([materialId, quantity]) => ({ materialId, quantity })).sort(byId) };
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
export const ACCOUNT_INVENTORY_FORMAT = 1;
export const ACCOUNT_INVENTORY_MAX_CODE_UNITS = 32_000;
export type AccountInventoryDecode = { readonly ok: true; readonly inventory: AccountInventory }
  | { readonly ok: false; readonly reason: 'corrupt' | 'unknownKind' | 'unknownFormat' | 'invalid' };

/** One explicit reader per format. A future format bump must add its own entry (and migrate older bodies) here. */
const READERS: Readonly<Record<number, (body: unknown, catalog: MaterialCatalog) => AccountInventory | null>> = {
  1: (body, catalog) => readAccountInventory(body, catalog),
};

export function encodeAccountInventory(inventory: AccountInventory, catalog: MaterialCatalog = MATERIAL_CATALOG): string | null {
  const checked = readAccountInventory(inventory, catalog);
  if (!checked) return null;
  const body = { kind: ACCOUNT_INVENTORY_SAVE_KIND, format: ACCOUNT_INVENTORY_FORMAT, inventory: checked };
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
