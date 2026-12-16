import type { GearRarity } from '../../src/content/gearRarity';
import { isGearRarity, keepsAcrossRuns } from '../../src/content/gearRarity';
import { itemCatalog } from '../../src/content/items';
import { ITEM_BOUNDS, type ItemId } from '../../src/content/itemTypes';
import { ACCOUNT_INVENTORY_SAVE_KIND, emptyAccountInventory, readAccountInventory,
  type AccountInventory } from '../../src/domain/accountInventory';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { hasShape, isDenseArray } from '../../src/domain/validation';

export interface KeptGearIn { readonly itemId: ItemId; readonly rarity: GearRarity; readonly stashId?: string }
interface StashedGear { readonly id: string; readonly itemId: ItemId; readonly rarity: GearRarity }
interface Deposit { readonly runId: string; readonly gear: readonly StashedGear[] }
export interface StashFixtureState {
  readonly account: AccountInventory;
  readonly stash: readonly StashedGear[];
  readonly nextStashId: number;
  readonly deposits: readonly Deposit[];
}
export const STASH_FIXTURE_FORMAT = 3;
/** Disposable serialization budget only; unrelated to the shipping codec or game rules. */
export const STASH_FIXTURE_CODE_UNITS = 400_000;
const RUN_ID = /^[A-Za-z0-9-]{1,64}$/;
const isRunId = (id: unknown): id is string => typeof id === 'string' && RUN_ID.test(id);
const emptyStash = (account: AccountInventory): StashFixtureState => ({ account, stash: [], nextStashId: 1, deposits: [] });
const gearType = (entry: { itemId: unknown; rarity: unknown }) => {
  const { itemId, rarity } = entry;
  return typeof itemId === 'string' && Object.hasOwn(itemCatalog, itemId) && itemCatalog[itemId as ItemId].kind === 'equipment' &&
    isGearRarity(rarity) && keepsAcrossRuns(rarity) ? { itemId: itemId as ItemId, rarity } : null;
};

function readStash(input: unknown): StashFixtureState | null {
  if (!hasShape(input, ['account', 'stash', 'nextStashId', 'deposits']) ||
      !isDenseArray(input.stash) || !isDenseArray(input.deposits)) return null;
  const account = readAccountInventory(input.account);
  if (!account) return null;
  const stash: StashedGear[] = [], deposits: Deposit[] = [], runs = new Set<string>();
  let next = 1;
  for (const row of input.deposits) {
    if (!hasShape(row, ['runId', 'gear']) || !isRunId(row.runId) || runs.has(row.runId) ||
        !isDenseArray(row.gear, ITEM_BOUNDS.equipmentInstances.max) || !row.gear.length) return null;
    runs.add(row.runId);
    const gear: StashedGear[] = [];
    for (const offered of row.gear) {
      if (!hasShape(offered, ['id', 'itemId', 'rarity']) || offered.id !== `g${next++}`) return null;
      const checked = gearType({ itemId: offered.itemId, rarity: offered.rarity });
      if (!checked) return null;
      gear.push({ ...checked, id: offered.id });
    }
    stash.push(...gear);
    deposits.push({ runId: row.runId, gear });
  }
  // There is no checkout or retirement here; every issued ID remains tied to its
  // original receipt. Missing, duplicated, orphaned or altered entries fail closed.
  if (input.nextStashId !== next || input.stash.length !== stash.length ||
      input.stash.some((entry, index) => !hasShape(entry, ['id', 'itemId', 'rarity']) ||
        entry.id !== stash[index].id || entry.itemId !== stash[index].itemId || entry.rarity !== stash[index].rarity)) return null;
  return { account, stash, nextStashId: next, deposits };
}
const signed = (inventory: StashFixtureState) => {
  const body = { kind: ACCOUNT_INVENTORY_SAVE_KIND, format: STASH_FIXTURE_FORMAT, inventory };
  return canonical({ ...body, digest: hashJson(body) });
};

export function encodeAccountGearStashTestOnly(input: unknown): string | null {
  try {
    const checked = readStash(input);
    if (!checked) return null;
    const text = signed(checked);
    return text.length <= STASH_FIXTURE_CODE_UNITS ? text : null;
  } catch { return null; }
}

export function decodeAccountGearStashTestOnly(text: string): StashFixtureState | null {
  if (typeof text !== 'string' || text.length > STASH_FIXTURE_CODE_UNITS) return null;
  try {
    const data: unknown = JSON.parse(text);
    if (!hasShape(data, ['kind', 'format', 'inventory', 'digest']) ||
        data.kind !== ACCOUNT_INVENTORY_SAVE_KIND || data.format !== STASH_FIXTURE_FORMAT) return null;
    const checked = readStash(data.inventory);
    return checked && signed(checked) === text ? checked : null;
  } catch { return null; }
}

type DepositResult = { readonly ok: true; readonly stashIds: readonly string[]; readonly replayed: boolean } |
  { readonly ok: false; readonly reason: 'invalidDeposit' | 'serialization' };

/** In-memory fixture only. No application provider, account owner admission, or run-end writer. */
export function createAccountGearStashFixture(initial: AccountInventory = emptyAccountInventory(), codeUnitBudget = STASH_FIXTURE_CODE_UNITS) {
  const bytes = encodeAccountGearStashTestOnly(emptyStash(initial));
  if (!Number.isSafeInteger(codeUnitBudget) || codeUnitBudget > STASH_FIXTURE_CODE_UNITS || bytes === null || bytes.length > codeUnitBudget)
    throw Error('Invalid stash fixture seed or serialization budget');
  let committed = bytes;
  const read = () => {
    const state = decodeAccountGearStashTestOnly(committed);
    if (!state) throw Error('Invalid fixture publication');
    return state;
  };
  const publish = (state: StashFixtureState, expected: string) => {
    const text = encodeAccountGearStashTestOnly(state);
    if (text === null || text.length > codeUnitBudget || committed !== expected) return false;
    committed = text;
    return true;
  };
  return {
    inspectBytes: () => committed,
    load: read,
    deposit(runId: string, input: readonly KeptGearIn[]): DepositResult {
      const invalid = { ok: false, reason: 'invalidDeposit' } as const;
      if (!isRunId(runId) || !isDenseArray(input, ITEM_BOUNDS.equipmentInstances.max)) return invalid;
      const offered = [];
      for (const entry of input) {
        // No durable checkout witness exists. Any caller-supplied ID is unsupported;
        // even a known empty/issued ID is not authority to return an item.
        if (!hasShape(entry, ['itemId', 'rarity'])) return invalid;
        const checked = gearType({ itemId: entry.itemId, rarity: entry.rarity });
        if (!checked) return invalid;
        offered.push(checked);
      }
      const expected = committed, current = read(), recorded = current.deposits.find(entry => entry.runId === runId);
      if (recorded) {
        const original = recorded.gear.map(({ itemId, rarity }) => ({ itemId, rarity }));
        return canonical(original) === canonical(offered)
          ? { ok: true, stashIds: recorded.gear.map(entry => entry.id), replayed: true } : invalid;
      }
      if (!offered.length) return { ok: true, stashIds: [], replayed: false };
      const gear = offered.map((entry, index) => ({ ...entry, id: `g${current.nextStashId + index}` }));
      const state = { ...current, stash: [...current.stash, ...gear],
        nextStashId: current.nextStashId + gear.length, deposits: [...current.deposits, { runId, gear }] };
      return publish(state, expected)
        ? { ok: true, stashIds: gear.map(entry => entry.id), replayed: false }
        : { ok: false, reason: 'serialization' };
    },
    /** Ordinary account updates are scoped to F1/F2 fields, never stash or its proof. */
    mutateAccount(update: (account: AccountInventory) => AccountInventory): boolean {
      const expected = committed, current = read(), pickups = current.account.pickups;
      try {
        const account = readAccountInventory(update(structuredClone(current.account)));
        return account !== null && canonical(account.pickups.slice(0, pickups.length)) === canonical(pickups) &&
          publish({ ...current, account }, expected);
      } catch { return false; }
    },
  };
}
