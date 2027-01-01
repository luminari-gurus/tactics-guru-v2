import { isStarterRecipe, type StarterRecipe } from '../content/recipes.ts';
import { isRecipeId, recipeIds, type RecipeId } from '../content/recipeIds.ts';
import { MATERIAL_BOUNDS, MATERIAL_CATALOG, isMaterialId, type MaterialCatalog, type MaterialId } from '../content/craftingMaterials.ts';
import { canonical, hashJson } from './contentIdentity.ts';
import { isKeptGear, type KeptGear } from './keptGear.ts';
import { hasShape, isDenseArray, isPlainRecord } from './validation.ts';

/** Account-level crafting inventory (#889). Holds no run id and never touches dungeon/run `ItemOwnership`. */
export interface MaterialStack { readonly materialId: MaterialId; readonly quantity: number }
export interface MaterialAmount { readonly materialId: MaterialId; readonly quantity: number }
/** What one dungeon has already given the account: units per source, in that source's own material order (#890). */
export interface DungeonLedger { readonly id: string; readonly crafts?: readonly StarterRecipe[]; readonly taken: Readonly<Record<string, readonly number[]>> }
export interface AccountInventory { readonly materials: readonly MaterialStack[]; readonly dungeons: readonly DungeonLedger[];
  /** The stash of Rare or better gear (#892). Absent while it is empty. */
  readonly gear?: readonly KeptGear[];
  readonly progress?: { readonly xp: number; readonly recipes: readonly RecipeId[] };
  /** Written at the first exchange. Keep the revision even after spending the last silver. */
  readonly wallet?: { readonly silver: number; readonly revision: number } }

const DUNGEON_ID = /^[A-Za-z0-9-]{1,64}$/;
const SOURCE_KEY = /^floor:[1-9][0-9]*:(?:reward|node):[0-9]+(?::loot)?$/;
const SOURCE_MATERIALS_MAX = 8;

export const emptyAccountInventory = (): AccountInventory => ({ materials: [], dungeons: [] });
const byId = (a: { readonly materialId: string }, b: { readonly materialId: string }) =>
  a.materialId < b.materialId ? -1 : a.materialId > b.materialId ? 1 : 0;
const positive = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;
const stackMax = (catalog: MaterialCatalog, id: MaterialId) => catalog[id].stackMax;

export function materialQuantity(inventory: AccountInventory, materialId: MaterialId): number {
  return inventory.materials.find(stack => stack.materialId === materialId)?.quantity ?? 0;
}

/** Known ids, positive quantities within the stack cap, no duplicates, canonical id order. */
function readStacks(input: unknown, catalog: MaterialCatalog): MaterialStack[] | null {
  if (!isDenseArray(input, Object.keys(catalog).length)) return null;
  const stacks: MaterialStack[] = [];
  for (const entry of input) {
    if (!hasShape(entry, ['materialId', 'quantity']) || !isMaterialId(entry.materialId) || !Object.hasOwn(catalog, entry.materialId) ||
      !positive(entry.quantity, stackMax(catalog, entry.materialId))) return null;
    const stack = { materialId: entry.materialId, quantity: entry.quantity };
    if (stacks.length && byId(stacks[stacks.length - 1], stack) >= 0) return null;
    stacks.push(stack);
  }
  return stacks;
}

function readLedgers(input: unknown): DungeonLedger[] | null {
  if (!isDenseArray(input)) return null;
  const ledgers: DungeonLedger[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    const paid = isPlainRecord(entry) && Object.hasOwn(entry, 'crafts');
    if (!hasShape(entry, ['id', 'taken', ...(paid ? ['crafts'] : [])]) || typeof entry.id !== 'string' || !DUNGEON_ID.test(entry.id) ||
      !isPlainRecord(entry.taken) || seen.has(entry.id)) return null;
    const taken: Record<string, readonly number[]> = {};
    for (const [key, units] of Object.entries(entry.taken)) {
      if (!SOURCE_KEY.test(key) || !isDenseArray(units, SOURCE_MATERIALS_MAX) || !units.some(count => count !== 0) ||
        !units.every(count => count === 0 || positive(count, MATERIAL_BOUNDS.stack.max))) return null;
      taken[key] = units as number[];
    }
    const crafts = paid ? entry.crafts : [];
    if (!isDenseArray(crafts) || !crafts.every(isStarterRecipe) ||
        (paid ? !crafts.length : !Object.keys(taken).length)) return null;
    seen.add(entry.id);
    ledgers.push({ id: entry.id, taken, ...(paid && { crafts: [...crafts] }) });
  }
  return ledgers;
}

/** At least one piece, and each piece once. */
export function readKeptGear(input: unknown): readonly KeptGear[] | null {
  return isDenseArray(input) && input.length && input.every(isKeptGear) && new Set(input.map(piece => piece.instanceId)).size === input.length ? input : null;
}
/** Safe to repeat: a piece the stash already has is not added again. */
export function stashGear(inventory: AccountInventory, gear: readonly KeptGear[]): AccountInventory {
  const held = new Set(inventory.gear?.map(piece => piece.instanceId)), added = gear.filter(piece => !held.has(piece.instanceId));
  return added.length ? { ...inventory, gear: [...inventory.gear ?? [], ...added] } : inventory;
}

/** Format 1 body (materials only). */
function readAccountInventoryV1(input: unknown, catalog: MaterialCatalog): AccountInventory | null {
  return hasShape(input, ['materials']) ? readAccountInventory({ materials: input.materials, dungeons: [] }, catalog) : null;
}

/** Strict current reader. Returns null for anything but valid stacks, ledgers and gear. */
export function readAccountInventory(input: unknown, catalog: MaterialCatalog = MATERIAL_CATALOG): AccountInventory | null {
  const stashed = typeof input === 'object' && input !== null && Object.hasOwn(input, 'gear');
  const traded = typeof input === 'object' && input !== null && Object.hasOwn(input, 'wallet');
  const skilled = isPlainRecord(input) && Object.hasOwn(input, 'progress');
  if (!hasShape(input, ['materials', 'dungeons', ...(stashed ? ['gear'] : []), ...(traded ? ['wallet'] : []),
      ...(skilled ? ['progress'] : [])])) return null;
  let progress: AccountInventory['progress'];
  if (skilled) {
    const value = input.progress;
    if (!hasShape(value, ['xp','recipes']) || (value.xp !== 0 && !positive(value.xp, Number.MAX_SAFE_INTEGER)) ||
        !isDenseArray(value.recipes, recipeIds.length) || !value.recipes.every(isRecipeId)) return null;
    const recipes = value.recipes;
    if (recipes.some((id, index) => index > 0 && id <= recipes[index - 1])) return null;
    progress = { xp: value.xp, recipes: [...recipes] };
  }
  let wallet: AccountInventory['wallet'];
  if (traded) {
    const value = input.wallet;
    if (!hasShape(value, ['silver','revision']) || !positive(value.revision, Number.MAX_SAFE_INTEGER) ||
      value.silver !== 0 && !positive(value.silver, Number.MAX_SAFE_INTEGER)) return null;
    wallet = { silver: value.silver, revision: value.revision };
  }
  const materials = readStacks(input.materials, catalog), dungeons = readLedgers(input.dungeons), gear = stashed ? readKeptGear(input.gear) : undefined;
  return materials && dungeons && gear !== null ? { materials, dungeons, ...(gear && { gear }), ...(wallet && { wallet }), ...(progress && { progress }) } : null;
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

export interface MaterialSource {
  /** Within the dungeon, e.g. `floor:2:reward:0:loot`. */
  readonly key: string;
  readonly materials: readonly { readonly materialId: MaterialId; readonly quantity: number; readonly remaining: number }[];
}
export type MaterialPickupResult =
  | { readonly ok: true; readonly inventory: AccountInventory; readonly accepted: readonly MaterialAmount[];
      /** What must stay in the dungeon. Less than `remaining - accepted` when an earlier claim never reached its save. */
      readonly left: readonly MaterialAmount[] }
  | { readonly ok: false; readonly reason: 'invalidPickup' };

/**
 * Give the account whatever this source still owes it. The ledger entry is written with its grant, so a retry, a stale
 * tab or an older dungeon save repeats the same sum and gains nothing. Units already missing from the dungeon count as
 * given, so an older copy of the account cannot collect them again either.
 */
export function claimMaterialPickup(inventory: AccountInventory, dungeonId: string, source: MaterialSource,
  catalog: MaterialCatalog = MATERIAL_CATALOG): MaterialPickupResult {
  const { key, materials } = source, ledger = inventory.dungeons.find(entry => entry.id === dungeonId);
  const recorded = ledger?.taken[key] ?? [];
  const given = materials.map((pile, i) => Math.max(recorded[i] ?? 0, pile.quantity - pile.remaining));
  if (!DUNGEON_ID.test(dungeonId) || !SOURCE_KEY.test(key) || !materials.length || materials.length > SOURCE_MATERIALS_MAX ||
    new Set(materials.map(pile => pile.materialId)).size !== materials.length ||
    materials.some((pile, i) => pile.remaining < 0 || pile.remaining > pile.quantity || given[i] > pile.quantity)) return { ok: false, reason: 'invalidPickup' };
  const owed = materials.map((pile, i) => ({ materialId: pile.materialId, quantity: pile.quantity - given[i] })).filter(({ quantity }) => quantity > 0);
  const granted = grantMaterials(inventory, owed, catalog);
  if (!granted.ok) return { ok: false, reason: 'invalidPickup' };
  if (!granted.accepted.length) return { ok: true, inventory, accepted: [], left: granted.refused };
  const taken = { ...ledger?.taken, [key]: materials.map(({ materialId }, i) =>
    given[i] + (granted.accepted.find(amount => amount.materialId === materialId)?.quantity ?? 0)) };
  const next = { ...ledger, id: dungeonId, taken };
  return { ok: true, accepted: granted.accepted, left: granted.refused, inventory: { ...granted.inventory,
    dungeons: ledger ? inventory.dungeons.map(entry => entry === ledger ? next : entry) : [...inventory.dungeons, next] } };
}

/** Only safe for dungeons that can never collect again. */
export const forgetDungeons = (inventory: AccountInventory, ids: readonly string[]): AccountInventory =>
  ids.length ? { ...inventory, dungeons: inventory.dungeons.filter(ledger => !ids.includes(ledger.id)) } : inventory;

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
/** 7 records paid workshop orders. 6 adds account crafting progress. 5 adds the silver wallet only after a trade. 4 adds the gear stash (#892), and is written only once there is gear. 3 adds dungeon ledgers (#890).
 * Only development builds ever wrote format 2, so it is not read. */
export const ACCOUNT_INVENTORY_FORMAT = 7;
/** Fits a ledger for every floor a dungeon save can hold, and more than 2,000 pieces of gear. */
export const ACCOUNT_INVENTORY_MAX_CODE_UNITS = 400_000;
export type AccountInventoryDecode = { readonly ok: true; readonly inventory: AccountInventory }
  | { readonly ok: false; readonly reason: 'corrupt' | 'unknownKind' | 'unknownFormat' | 'invalid' };

/** One explicit reader per format. A future format bump must add its own entry (and migrate older bodies) here. */
const READERS: Readonly<Record<number, (body: unknown, catalog: MaterialCatalog) => AccountInventory | null>> = {
  1: readAccountInventoryV1,
  7: readAccountInventory,
  3: (body, catalog) => hasShape(body, ['materials', 'dungeons']) ? readAccountInventory(body, catalog) : null,
  5: (body, catalog) => isPlainRecord(body) && Object.hasOwn(body, 'wallet') && !Object.hasOwn(body, 'progress') ? readAccountInventory(body, catalog) : null,
  6: (body, catalog) => isPlainRecord(body) && Object.hasOwn(body, 'progress') ? readAccountInventory(body, catalog) : null,
  4: (body, catalog) => hasShape(body, ['materials', 'dungeons', 'gear']) ? readAccountInventory(body, catalog) : null,
};

export function encodeAccountInventory(inventory: AccountInventory, catalog: MaterialCatalog = MATERIAL_CATALOG): string | null {
  const checked = readAccountInventory(inventory, catalog);
  if (!checked) return null;
  const body = { kind: ACCOUNT_INVENTORY_SAVE_KIND, format: checked.dungeons.some(entry => entry.crafts) ? ACCOUNT_INVENTORY_FORMAT : checked.progress ? 6 : checked.wallet ? 5 : checked.gear ? 4 : 3, inventory: checked };
  const text = canonical({ ...body, digest: hashJson(body) });
  return text.length <= ACCOUNT_INVENTORY_MAX_CODE_UNITS ? text : null;
}

/** Whether text this version cannot read may still be another version's good save: its digest matches, or its format has
 * no reader here. Replacing such a save could lose progress, so size, fields and materials unknown here are not damage. */
export function mayBeOtherVersionSave(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    if (!isPlainRecord(value)) return false;
    const { digest, ...body } = value;
    return typeof body.format === 'number' && !Object.hasOwn(READERS, body.format) || digest === hashJson(body);
  } catch { return false; }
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
  if (inventory && inventory.dungeons.some(entry => entry.crafts) !== (body.format === 7)) return { ok: false, reason: 'invalid' };
  return inventory ? { ok: true, inventory } : { ok: false, reason: 'invalid' };
}
