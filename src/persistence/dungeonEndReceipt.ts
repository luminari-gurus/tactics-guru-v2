import { readRunRecord, type RunRecord } from '../domain/runRecords';
import type { RunStorageAccess } from './runStorage';

const prefix = 'tactics-guru:dungeon:ended:v1:';
export const dungeonEndKey = (id: string) => prefix + id;
// Keep a compact tombstone even after history acknowledges the record: stale
// tabs can otherwise explicitly replace the primary with their old snapshots.
export const isDungeonEnded = (storage: RunStorageAccess, id: string) => storage.getItem(dungeonEndKey(id)) !== null;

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
