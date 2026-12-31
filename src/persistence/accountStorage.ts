import { canonical } from '../domain/contentIdentity';
import { decodeAccountInventory, emptyAccountInventory, encodeAccountInventory, mayBeOtherVersionSave, type AccountInventory } from '../domain/accountInventory';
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
  /** After `recoveryRequired`: what is stored, and what replacing it would leave. Null when nothing can be read. */
  review(): Promise<AccountReview | null>;
  /** Replace the main copy that was reviewed with the valid backup, or with an empty account when there is none. */
  recover(reviewed: AccountReview): Promise<AccountWrite>;
}
export interface AccountReview {
  readonly primary: string | null;
  readonly backup: string | null;
  /** `none` when another version of the game wrote a copy: it may be newer, so it must not be replaced. */
  readonly replacement: 'backup' | 'empty' | 'none';
}

export const ACCOUNT_INVENTORY_KEYS = {
  primary: 'tactics-guru:account:inventory:primary:v1',
  backup: 'tactics-guru:account:inventory:backup:v1',
} as const;
export const GUEST_TRANSFER_KEY = 'tactics-guru:account:inventory:transfer:v1';

type AccountResult = AccountWrite | AccountLoad | AccountReview | null;
export type AccountLock = (action: () => AccountResult) => Promise<AccountResult>;

type Slot = { readonly status: 'missing' | 'unavailable'; readonly text: null }
  | { readonly status: 'invalid'; readonly text: string; readonly foreign: boolean }
  | { readonly status: 'valid'; readonly text: string; readonly inventory: AccountInventory };

async function browserLock(action: () => AccountResult): Promise<AccountResult> {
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
      return decoded.ok ? { status: 'valid', text, inventory: decoded.inventory } : { status: 'invalid', text, foreign: mayBeOtherVersionSave(text) };
    } catch { return { status: 'unavailable', text: null }; }
  };
  const inspect = (storage: RunStorageAccess) =>
    ({ primary: read(storage,ACCOUNT_INVENTORY_KEYS.primary), backup: read(storage,ACCOUNT_INVENTORY_KEYS.backup) });
  type Review = ReturnType<typeof inspect>;
  const unavailable = (review: Review) => review.primary.status === 'unavailable' || review.backup.status === 'unavailable';
  /** Missing everywhere is an empty account; an unreadable or unknown main copy fails closed and is left in place.
   * Each copy holds its materials and dungeon ledgers from one moment, so the backup is safe to use on its own,
   * and a backup that cannot be read never holds anything the main copy lacks. */
  function select(review: Review): AccountLoad {
    if (unavailable(review)) return { ok: false, reason: 'unavailable' };
    if (review.primary.status === 'valid') return { ok: true, inventory: review.primary.inventory, from: 'primary' };
    if (review.primary.status === 'invalid' || review.backup.status === 'invalid') return { ok: false, reason: 'recoveryRequired' };
    if (review.backup.status === 'valid') return { ok: true, inventory: review.backup.inventory, from: 'backup' };
    return { ok: true, inventory: emptyAccountInventory(), from: 'empty' };
  }
  const exclusive = async <T extends AccountResult>(action: (storage: RunStorageAccess) => T): Promise<T> => {
    try {
      return await lock(() => {
        const storage = provider();
        if (source === 'local' && storage?.getItem(GUEST_TRANSFER_KEY) != null) return { ok: false, reason: 'unavailable' };
        return storage ? action(storage) : { ok:false, reason:'unavailable' };
      }) as T;
    } catch { return { ok: false, reason: 'unavailable' } as T; }
  };
  /** Nothing to recover unless the main copy cannot be used. */
  const reviewSlots = (review: Review): AccountReview | null => {
    const loaded = select(review), { primary, backup } = review;
    if (loaded.ok || loaded.reason !== 'recoveryRequired') return null;
    return { primary: primary.text, backup: backup.text, replacement: [primary, backup].some(slot => slot.status === 'invalid' && slot.foreign) ? 'none'
      : backup.status === 'valid' ? 'backup' : 'empty' };
  };
  return {
    source,
    load: () => exclusive(storage => select(inspect(storage))),
    review: () => exclusive(storage => reviewSlots(inspect(storage))).then(result => result && 'replacement' in result ? result : null),
    recover: reviewed => exclusive((storage): AccountWrite => {
      const current = reviewSlots(inspect(storage));
      if (canonical(current) !== canonical(reviewed)) return { ok: false, reason: 'changed' };
      const text = reviewed.replacement === 'backup' ? reviewed.backup : reviewed.replacement === 'empty' ? encodeAccountInventory(emptyAccountInventory()) : null;
      if (text === null) return { ok: false, reason: 'invalid' };
      try {
        storage.setItem(ACCOUNT_INVENTORY_KEYS.primary, text);
        return storage.getItem(ACCOUNT_INVENTORY_KEYS.primary) === text ? { ok: true } : { ok: false, reason: 'uncertain' };
      } catch { return { ok: false, reason: 'uncertain' }; }
    }),
    mutate: update => exclusive((storage): AccountWrite => {
      const review = inspect(storage), loaded = select(review);
      if (!loaded.ok) return loaded;
      const previous = canonical(loaded.inventory);
      let after: AccountInventory;
      try { after = update(loaded.inventory); } catch { return { ok: false, reason: 'invalid' }; }
      const text = encodeAccountInventory(after);
      if (text === null) return { ok: false, reason: 'invalid' };
      const current = inspect(storage);
      // Missing and unreadable slots both carry null text; only a successful read can confirm absence.
      if (unavailable(current)) return { ok: false, reason: 'unavailable' };
      if (current.primary.text !== review.primary.text || current.backup.text !== review.backup.text) return { ok: false, reason: 'changed' };
      // A validated no-op never creates, repairs or rotates anything.
      if (canonical(after) === previous) return { ok: true };
      // Preserve the previous inventory, including a missing save's logical empty inventory.
      // A failed first primary write must not make the new grant visible through the backup.
      const backup = review.primary.status === 'valid' ? review.primary.text : review.backup.status === 'valid' ? review.backup.text : encodeAccountInventory(emptyAccountInventory());
      if (backup === null) return { ok: false, reason: 'invalid' };
      try {
        storage.setItem(ACCOUNT_INVENTORY_KEYS.backup, backup);
        if (storage.getItem(ACCOUNT_INVENTORY_KEYS.backup) !== backup) return { ok: false, reason: 'uncertain' };
        storage.setItem(ACCOUNT_INVENTORY_KEYS.primary, text);
        if (storage.getItem(ACCOUNT_INVENTORY_KEYS.primary) !== text || storage.getItem(ACCOUNT_INVENTORY_KEYS.backup) !== backup)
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
  if (seed.materials.length || seed.dungeons.length || seed.gear || seed.wallet || seed.progress) bytes.set(ACCOUNT_INVENTORY_KEYS.primary, text);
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
