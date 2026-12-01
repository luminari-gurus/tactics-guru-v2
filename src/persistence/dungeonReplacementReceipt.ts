import type { RunStorageAccess } from './runStorage';

export const dungeonReplacementReceiptPrefix = 'tactics-guru:dungeon:replacement:v1:';

export interface DungeonReplacementReceipt {
  readonly journalKey: string;
  readonly published: boolean;
}

export function readDungeonReplacement(storage: RunStorageAccess, key: string): DungeonReplacementReceipt | undefined {
  const raw = storage.getItem(key);
  if (!raw) return;
  try {
    const receipt = JSON.parse(raw);
    if (typeof receipt?.journalKey === 'string' && typeof receipt.published === 'boolean') return receipt;
  } catch { /* An unreadable receipt cannot prove a replacement. */ }
}

export function stageDungeonReplacement(storage: RunStorageAccess, successorId: string, journalKey: string) {
  const key = dungeonReplacementReceiptPrefix + successorId;
  const existing = readDungeonReplacement(storage, key);
  if (existing) return existing.journalKey === journalKey;
  storage.setItem(key, JSON.stringify({ journalKey, published: false }));
  return true;
}

/** Preserve proof before changing the primary, even when a different account owns the next save. */
export function preserveDungeonReplacement(storage: RunStorageAccess, primaryId: string) {
  const key = dungeonReplacementReceiptPrefix + primaryId;
  const receipt = readDungeonReplacement(storage, key);
  if (receipt && !receipt.published) storage.setItem(key, JSON.stringify({ ...receipt, published: true }));
}
