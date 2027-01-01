import { readKeptGear, stashGear } from '../domain/accountInventory';
import type { DungeonState } from '../domain/dungeon';
import { keptEquipment } from '../domain/items';
import { isKeptGear, isStashGear } from '../domain/keptGear';
import { readRunRecord, type RunRecord } from '../domain/runRecords';
import type { AccountStorage } from './accountStorage';
import type { RunStorageAccess } from './runStorage';

const prefix = 'tactics-guru:dungeon:ended:v1:';
export const dungeonEndKey = (id: string) => prefix + id;
// Keep a compact tombstone even after history acknowledges the record: stale
// tabs can otherwise explicitly replace the primary with their old snapshots.
export const isDungeonEnded = (storage: RunStorageAccess, id: string) => storage.getItem(dungeonEndKey(id)) !== null;
/** An ordinary replacement leaves no end receipt, so a stale tab can bring its dungeon back. Once this key exists, that
 * dungeon can never add to the account again, which makes its account ledger safe to forget. */
const closedPrefix = 'tactics-guru:account:dungeon-closed:v1:';
export const dungeonAccountClosedKey = (id: string) => closedPrefix + id;
export const isDungeonAccountClosed = (storage: RunStorageAccess, id: string) =>
  isDungeonEnded(storage, id) || storage.getItem(dungeonAccountClosedKey(id)) !== null;

export function pendingDungeonEndRecords(storage: Storage): RunRecord[] {
  const records: RunRecord[] = [];
  for (const key of Object.keys(storage)) {
    if (!key.startsWith(prefix)) continue;
    try {
      const text = storage.getItem(key);
      if (!text || text === '1') continue;
      const record = readRunRecord(JSON.parse(text));
      if (record?.mode === 'dungeon' && record.outcome === 'abandoned' && key === dungeonEndKey(record.id)) records.push(record);
    } catch { /* A damaged receipt must still prevent resumption. */ }
  }
  return records;
}

/** Gear in a closed key that the account has not confirmed. Null when there is none, or when it cannot be read. */
function waitingGear(text: string | null): ReturnType<typeof readKeptGear> {
  if (!text || text === '1') return null;
  try { return readKeptGear(JSON.parse(text)); } catch { return null; }
}

/**
 * Called just before the write that ends a dungeon (#892). The Rare or better gear made in it goes into the closed key,
 * where it waits until the account can store it. Borrowed gear never left the stash. False when the key cannot be
 * confirmed: the dungeon must then not end, or the gear would be lost.
 */
export function keepDungeonGear(storage: RunStorageAccess, dungeon: Pick<DungeonState, 'id' | 'ownership' | 'profileStash'>): boolean {
  // Verified crafts already reached their issuing profile, even after sign-out.
  if (dungeon.profileStash) return true;
  const gear = keptEquipment(dungeon.ownership).filter(piece => !isStashGear(dungeon.id, piece.instanceId) && isKeptGear(piece));
  if (!gear.length) return true;
  const key = dungeonAccountClosedKey(dungeon.id);
  try {
    // An ending that failed after this point left its gear here. Ending from an older save must not drop those pieces.
    const waiting = waitingGear(storage.getItem(key)) ?? [], held = new Set(waiting.map(piece => piece.instanceId));
    const text = JSON.stringify([...waiting, ...gear.filter(piece => !held.has(piece.instanceId))]);
    storage.setItem(key, text);
    return storage.getItem(key) === text;
  } catch { return false; }
}

/** Move gear from ended dungeons into the account. It stays in its key until the account confirms it, and a repeat adds nothing. */
export async function deliverDungeonGear(storage: Storage, account: AccountStorage): Promise<void> {
  for (const key of Object.keys(storage)) {
    if (!key.startsWith(closedPrefix)) continue;
    const text = storage.getItem(key), gear = waitingGear(text); // Leave what cannot be read where it is.
    if (gear && (await account.mutate(inventory => stashGear(inventory, gear))).ok && storage.getItem(key) === text) storage.setItem(key, '1');
  }
}
