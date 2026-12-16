import { canonical } from '../domain/contentIdentity';
import { decodeAccountInventory, emptyAccountInventory, encodeAccountInventory, hasGearState, type AccountInventory } from '../domain/accountInventory';
import type { AppEntry } from '../app/routes';
import type { RunStorageAccess, RunStorageProvider } from './runStorage';

/**
 * Account-level crafting storage (#889). Callers only see this interface, so the signed-in
 * leaderboard-profile provider (#899) can be added without changing them. Async because that
 * provider is network-backed.
 */
export type AccountStorageSource = 'local' | 'isolated' | 'profile';
export type AccountLoad = { readonly ok: true; readonly inventory: AccountInventory; readonly from: 'primary' | 'backup' | 'empty' | 'profile' }
  | { readonly ok: false; readonly reason: 'unavailable' | 'recoveryRequired' };
export type AccountWrite = { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unavailable' | 'recoveryRequired' | 'invalid' | 'changed' | 'uncertain' };
export interface AccountStorage {
  readonly source: AccountStorageSource;
  load(): Promise<AccountLoad>;
  /** Read-modify-write under the provider's lock. `update` must be pure; returning the same value writes nothing.
   * An uncertain result may have committed: reload and reconcile before retrying a non-idempotent update. */
  mutate(update: (inventory: AccountInventory) => AccountInventory): Promise<AccountWrite>;
}

export const ACCOUNT_INVENTORY_KEYS = {
  primary: 'tactics-guru:account:inventory:primary:v1',
  backup: 'tactics-guru:account:inventory:backup:v1',
  receiptFence: 'tactics-guru:account:inventory:receipt-fence:v1',
} as const;
const RECEIPT_FENCE = 'pickup-receipts-required:v1';
/**
 * Accounts holding pickup receipts or any stash state (#892) need the fence: a missing or older primary must then
 * fail closed instead of silently reviving an earlier inventory without that gear or those receipts.
 */
const fenced = (inventory: AccountInventory) => inventory.pickups.length > 0 || hasGearState(inventory);
export type AccountLock = (action: () => AccountWrite | AccountLoad) => Promise<AccountWrite | AccountLoad>;

type Slot = { readonly status: 'missing' | 'unavailable'; readonly text: null }
  | { readonly status: 'invalid'; readonly text: string }
  | { readonly status: 'valid'; readonly text: string; readonly inventory: AccountInventory; readonly format: number };

async function browserLock(action: () => AccountWrite | AccountLoad): Promise<AccountWrite | AccountLoad> {
  try {
    if (typeof navigator === 'undefined' || !navigator.locks) return { ok: false, reason: 'unavailable' };
    return await navigator.locks.request(ACCOUNT_INVENTORY_KEYS.primary, action);
  } catch { return { ok: false, reason: 'unavailable' }; }
}
/** In-process serialization for storage that only this module instance can reach. */
function queueLock(): AccountLock {
  let tail: Promise<unknown> = Promise.resolve();
  return action => { const run = tail.then(action, action); tail = run.catch(() => undefined); return run; };
}

function createAccountStorage(source: Exclude<AccountStorageSource, 'profile'>, provider: RunStorageProvider, lock: AccountLock): AccountStorage {
  const read = (storage: RunStorageAccess, key: string): Slot => {
    try {
      const text = storage.getItem(key); if (text === null) return { status: 'missing', text };
      const decoded = decodeAccountInventory(text);
      return decoded.ok ? { status: 'valid', text, inventory: decoded.inventory, format: JSON.parse(text).format }
        : { status: 'invalid', text };
    } catch { return { status: 'unavailable', text: null }; }
  };
  const inspect = (storage: RunStorageAccess) => {
    let fence: string | null | undefined;
    try { fence = storage.getItem(ACCOUNT_INVENTORY_KEYS.receiptFence); } catch { /* Unavailable. */ }
    return { primary: read(storage,ACCOUNT_INVENTORY_KEYS.primary), backup: read(storage,ACCOUNT_INVENTORY_KEYS.backup), fence };
  };
  type Review = ReturnType<typeof inspect>;
  const unavailable = (review: Review) => review.fence===undefined ||
    review.primary.status === 'unavailable' || review.backup.status === 'unavailable';
  /** Missing everywhere is an empty account; any unreadable or unknown bytes fail closed and are left in place. */
  function select(review: Review): AccountLoad {
    if (unavailable(review)) return { ok: false, reason: 'unavailable' };
    if (review.primary.status === 'invalid' || review.backup.status === 'invalid') return { ok: false, reason: 'recoveryRequired' };
    if (review.fence!==null && (review.fence!==RECEIPT_FENCE ||
        review.primary.status!=='valid' || !fenced(review.primary.inventory)))
      return { ok: false, reason: 'recoveryRequired' };
    if (review.primary.status === 'valid') {
      const receipts = review.primary.inventory.pickups;
      if (fenced(review.primary.inventory) && review.fence !== RECEIPT_FENCE) return { ok: false, reason: 'recoveryRequired' };
      if (review.backup.status === 'valid') {
        const previous = review.backup.inventory.pickups;
        // A backup can predate the first grant. Any receipts it does contain
        // must be an exact ordered prefix of the current primary.
        if (previous.length > receipts.length || canonical(previous) !== canonical(receipts.slice(0, previous.length)))
          return { ok:false, reason:'recoveryRequired' };
      }
      return { ok: true, inventory: review.primary.inventory, from: 'primary' };
    }
    if (review.backup.status === 'valid') return review.backup.format===1
      ? { ok: true, inventory: review.backup.inventory, from: 'backup' }
      : { ok: false, reason: 'recoveryRequired' };
    return { ok: true, inventory: emptyAccountInventory(), from: 'empty' };
  }
  const exclusive = async <T extends AccountWrite | AccountLoad>(action: (storage: RunStorageAccess) => T): Promise<T> => {
    try {
      return await lock(() => {
        const storage = provider();
        return storage ? action(storage) : { ok:false, reason:'unavailable' };
      }) as T;
    } catch { return { ok: false, reason: 'unavailable' } as T; }
  };
  return {
    source,
    load: () => exclusive(storage => select(inspect(storage))),
    mutate: update => exclusive((storage): AccountWrite => {
      const review = inspect(storage), loaded = select(review);
      if (!loaded.ok) return loaded;
      const previous = canonical(loaded.inventory), receiptCount = loaded.inventory.pickups.length;
      const previousReceipts = canonical(loaded.inventory.pickups);
      let after: AccountInventory;
      try { after = update(loaded.inventory); } catch { return { ok: false, reason: 'invalid' }; }
      const text = encodeAccountInventory(after);
      if (text === null) return { ok: false, reason: 'invalid' };
      // Generic account mutations must not erase or rewrite possible retry identities.
      // Stash ids are never reused, so the next id never goes back.
      if (after.pickups.length < receiptCount || canonical(after.pickups.slice(0, receiptCount)) !== previousReceipts ||
          after.nextStashId < loaded.inventory.nextStashId)
        return { ok: false, reason: 'invalid' };
      const current = inspect(storage);
      // Missing and unreadable slots both carry null text; only a successful read can confirm absence.
      if (unavailable(current)) return { ok: false, reason: 'unavailable' };
      if (current.primary.text !== review.primary.text || current.backup.text !== review.backup.text ||
          current.fence!==review.fence) return { ok: false, reason: 'changed' };
      // A validated no-op never creates, repairs or rotates anything.
      if (canonical(after) === previous) return { ok: true };
      // Preserve the previous inventory, including a missing save's logical empty inventory.
      // A failed first primary write must not make the new grant visible through the backup.
      const backup = review.primary.status === 'valid' ? review.primary.text : review.backup.status === 'valid' ? review.backup.text : encodeAccountInventory(emptyAccountInventory());
      if (backup === null) return { ok: false, reason: 'invalid' };
      try {
        // Write and verify the sticky fence before a receipt can commit. The
        // existing backup may be format 1 even after that first grant succeeds.
        if (fenced(after) && review.fence!==RECEIPT_FENCE) {
          storage.setItem(ACCOUNT_INVENTORY_KEYS.receiptFence,RECEIPT_FENCE);
          if (storage.getItem(ACCOUNT_INVENTORY_KEYS.receiptFence)!==RECEIPT_FENCE)
            return { ok: false, reason: 'uncertain' };
        }
        storage.setItem(ACCOUNT_INVENTORY_KEYS.backup, backup);
        if (storage.getItem(ACCOUNT_INVENTORY_KEYS.backup) !== backup) return { ok: false, reason: 'uncertain' };
        storage.setItem(ACCOUNT_INVENTORY_KEYS.primary, text);
        if (storage.getItem(ACCOUNT_INVENTORY_KEYS.primary) !== text || storage.getItem(ACCOUNT_INVENTORY_KEYS.backup) !== backup ||
            fenced(after) && storage.getItem(ACCOUNT_INVENTORY_KEYS.receiptFence)!==RECEIPT_FENCE)
          return { ok: false, reason: 'uncertain' };
        return { ok: true };
      } catch { return { ok: false, reason: 'uncertain' }; }
    }),
  };
}

/** Signed-out players: this browser's `localStorage`. */
export function createLocalAccountStorage(provider: RunStorageProvider = () => window.localStorage, lock: AccountLock = browserLock): AccountStorage {
  return createAccountStorage('local', provider, lock);
}

/** Debug/test seeding: an in-memory map only. Never reaches browser storage or the leaderboard profile. */
export function createIsolatedAccountStorage(seed: AccountInventory = emptyAccountInventory()) {
  const bytes = new Map<string, string>();
  const access: RunStorageAccess = Object.freeze({
    getItem: (key: string) => bytes.get(key) ?? null,
    setItem: (key: string, text: string) => { bytes.set(key, text); },
    removeItem: (key: string) => { bytes.delete(key); },
  });
  const text = encodeAccountInventory(seed);
  if (text === null) throw new RangeError('Invalid account inventory seed');
  if (canonical(seed) !== canonical(emptyAccountInventory())) bytes.set(ACCOUNT_INVENTORY_KEYS.primary, text);
  if (fenced(seed)) bytes.set(ACCOUNT_INVENTORY_KEYS.receiptFence, RECEIPT_FENCE);
  return { storage: createAccountStorage('isolated', () => access, queueLock()), inspectBytes: () => new Map(bytes) };
}

export interface AccountStorageFactories {
  readonly local: () => AccountStorage;
  /** Leaderboard-profile provider (#899). Until it exists, signed-in sessions get no account storage. */
  readonly profile?: () => AccountStorage;
}
/**
 * Non-persistent entries (`/map`, `/battle`, `/run`, `/dungeon`, the menu) never construct either provider.
 * Signed-in sessions never fall back to `localStorage`.
 */
export function accountStorageForEntry(entry: AppEntry, session: { readonly signedIn: boolean }, factories: AccountStorageFactories): AccountStorage | null {
  if (!entry.persistent) return null;
  if (session.signedIn) return factories.profile?.() ?? null;
  return factories.local();
}
