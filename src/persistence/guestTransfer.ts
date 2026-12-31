import { decodeAccountInventory } from '../domain/accountInventory';
import { hashJson } from '../domain/contentIdentity';
import { hasShape, isDenseArray } from '../domain/validation';
import { ACCOUNT_INVENTORY_KEYS as keys, GUEST_TRANSFER_KEY as marker } from './accountStorage';
import { readProfileReply, type InventoryRequest } from './profileAccountStorage';
import type { RunStorageAccess } from './runStorage';

type Transfer = { id: string; snapshot: string };
type Claim = {
  owner: string; id: string; primary: string; backup: string;
  phase: 'offered' | 'committed' | 'parked';
};
type Lock = (run: () => Promise<boolean>) => Promise<boolean>;

function readClaim(value: string | null): Claim | null {
  if (value === null) return null;
  const claim: unknown = JSON.parse(value);
  if (!hasShape(claim, ['owner','id','primary','backup','phase']) || typeof claim.owner !== 'string' ||
      typeof claim.id !== 'string' || typeof claim.primary !== 'string' || typeof claim.backup !== 'string' ||
      !['offered','committed','parked'].includes(String(claim.phase))) throw Error('Invalid transfer state');
  return claim as Claim;
}

/** The service accepts 32 transfers at once. Leave room for the guest inventory being offered with them. */
const PARKED_MAX = 31;

function parkedKey(owner: string) { return marker + ':guest:' + owner; }

function parked(storage: RunStorageAccess, owner: string): Transfer[] {
  const items: unknown = JSON.parse(storage.getItem(parkedKey(owner)) ?? '[]');
  if (!isDenseArray(items, PARKED_MAX) || !items.every(item => hasShape(item, ['id','snapshot']) &&
      typeof item.id === 'string' && typeof item.snapshot === 'string')) throw Error('Invalid guest archive');
  return items as Transfer[];
}

function set(storage: RunStorageAccess, key: string, value: string | null) {
  if (value === null) storage.removeItem(key);
  else storage.setItem(key, value);
  if (storage.getItem(key) !== value) throw Error('Unconfirmed transfer write');
}

function source(storage: RunStorageAccess, claim: Claim): string {
  const primary = storage.getItem(keys.primary), backup = storage.getItem(keys.backup);
  if (hashJson(primary) !== claim.primary || hashJson(backup) !== claim.backup || (primary ?? backup) === null)
    throw Error('Local inventory changed');
  return (primary ?? backup)!;
}

/** An interruption after either deletion can only finish the same cleanup.
 * It must never upload the older backup as a new guest generation. */
function finish(storage: RunStorageAccess, claim: Claim) {
  if (claim.phase === 'offered') throw Error('Unconfirmed merge');
  for (const slot of ['backup','primary'] as const) {
    const current = storage.getItem(keys[slot]);
    if (current !== null && hashJson(current) !== claim[slot]) throw Error('Inventory changed during cleanup');
    if (current !== null) set(storage, keys[slot], null);
  }
  set(storage, marker, null);
}

/** A failed network request must not prevent sign-out. Preserve only the
 * unconfirmed guest source under its original owner until that owner returns. */
function park(storage: RunStorageAccess, claim: Claim) {
  if (claim.phase !== 'offered') return finish(storage, claim);
  const previous = parked(storage, claim.owner);
  const snapshot = source(storage, claim);
  if (!decodeAccountInventory(snapshot).ok) throw Error('Repair the device inventory before transfer');
  const same = previous.find(item => item.id === claim.id);
  if (same && same.snapshot !== snapshot || !same && previous.length >= PARKED_MAX) throw Error('Guest archive conflict');
  if (!same) set(storage, parkedKey(claim.owner), JSON.stringify([...previous, { id: claim.id, snapshot }]));
  const saved = { ...claim, phase: 'parked' } as const;
  set(storage, marker, JSON.stringify(saved));
  finish(storage, saved);
}

export class GuestTransfer {
  private readonly access: () => RunStorageAccess;
  private readonly lock: Lock | null;
  private readonly namespace: string;

  constructor(namespace: string, access: () => RunStorageAccess = () => localStorage,
    lock: Lock | null = typeof navigator !== 'undefined' && navigator.locks ? run => navigator.locks.request(keys.primary, run) : null) {
    this.namespace = namespace;
    this.access = access;
    this.lock = lock;
  }

  private async run(owner: string, current: () => boolean, request?: InventoryRequest, refresh?: () => Promise<void>): Promise<boolean> {
    try {
      if (!this.lock) {
        // No lock is needed to establish that there is nothing to transfer.
        // Never attempt a guest write without exclusive access.
        const storage = this.access();
        return current() && [keys.primary, keys.backup, marker, parkedKey(this.namespace + ':' + owner)]
          .every(key => storage.getItem(key) === null);
      }
      return await this.lock(async () => {
        await refresh?.();
        if (!current()) return false;
        const storage = this.access();
        const identity = this.namespace + ':' + owner;
        let claim = readClaim(storage.getItem(marker));
        if (claim && (claim.phase !== 'offered' || claim.owner !== identity)) {
          park(storage, claim);
          claim = null;
        }
        if (!claim) {
          const primary = storage.getItem(keys.primary), backup = storage.getItem(keys.backup);
          if (primary !== null || backup !== null) {
            // Never reserve or archive a corrupt primary. The device recovery
            // view needs both original slots to offer its reviewed backup.
            if (!decodeAccountInventory((primary ?? backup)!).ok) return false;
            claim = { owner: identity, id: crypto.randomUUID(), primary: hashJson(primary), backup: hashJson(backup), phase: 'offered' };
            set(storage, marker, JSON.stringify(claim));
          }
        }
        if (!request) {
          if (claim) park(storage, claim);
          return true;
        }
        const transfers = parked(storage, identity);
        if (claim && !transfers.some(t => t.id === claim!.id)) transfers.push({ id: claim.id, snapshot: source(storage, claim) });
        if (!transfers.length) return true;
        if (!current() || transfers.some(item => !decodeAccountInventory(item.snapshot).ok)) return false;
        const response = await request(owner, transfers.length === 1 ? { type: 'merge', owner, ...transfers[0] }
          : { type: 'resume', owner, transfers });
        if (!readProfileReply(owner, response).ok) return false;
        if (claim) {
          source(storage, claim);
          if (storage.getItem(marker) !== JSON.stringify(claim)) return false;
          const committed = { ...claim, phase: 'committed' } as const;
          set(storage, marker, JSON.stringify(committed));
          finish(storage, committed);
        }
        set(storage, parkedKey(identity), null);
        return current();
      });
    } catch { return false; }
  }

  /** `refresh` rereads the session under the lock, because another tab may have changed players. */
  merge(owner: string, current: () => boolean, request: InventoryRequest, refresh?: () => Promise<void>) {
    return this.run(owner, current, request, refresh);
  }
  detach(owner: string, current: () => boolean, refresh?: () => Promise<void>) { return this.run(owner, current, undefined, refresh); }

  /** The session ended without a sign-out. Set an unfinished import aside for its
   * owner, or the device inventory would stay closed to guest play. */
  async release(signedOut: () => boolean): Promise<boolean> {
    if (!this.lock) return false;
    try {
      return await this.lock(async () => {
        if (!signedOut()) return false;
        const storage = this.access(), claim = readClaim(storage.getItem(marker));
        if (claim) park(storage, claim);
        return true;
      });
    } catch { return false; }
  }
}
