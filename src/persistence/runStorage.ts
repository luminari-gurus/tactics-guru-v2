import { hashJson } from '../domain/contentIdentity';
import type { SaveFailure } from '../domain/saveEnvelope';
import { decodeRunSave, encodeRunSave, type RunSnapshot, type RunSaveContext } from '../domain/runSaveEnvelope';

export const RUN_STORAGE_KEYS = Object.freeze({
  primary: 'tactics-guru:phaser:run:primary:v1',
  backup: 'tactics-guru:phaser:run:backup:v1',
});
export type RunStorageSlot = keyof typeof RUN_STORAGE_KEYS;
export type RunStorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type RunStorageProvider = () => RunStorageAccess | null | undefined;
type EncodedRunRevision<T> = { readonly id: string; readonly seed: number; readonly revision: number; readonly state: T };
type RevisionCodec<T> = (text: string) => EncodedRunRevision<T> | null;
type EncodedRunWrite = 'committed' | 'stale' | 'failed' | 'uncertain';

export interface StorageFailure {
  readonly ok: false;
  readonly reason: 'storage';
  readonly operation: 'acquire' | 'read' | 'write' | 'remove';
  readonly slot?: RunStorageSlot;
  readonly kind: 'quota' | 'security' | 'unavailable' | 'other';
}
export type SlotInspection =
  | { readonly status: 'missing'; readonly text: null }
  | { readonly status: 'valid'; readonly text: string; readonly state: RunSnapshot }
  | { readonly status: 'invalid'; readonly text: string; readonly reason: SaveFailure['reason'] }
  | { readonly status: 'unavailable'; readonly error: StorageFailure };
export type RunStorageInspection = Readonly<Record<RunStorageSlot, SlotInspection>>;
export type RunLoadResult = StorageFailure | {
  readonly ok: true;
  readonly inspection: RunStorageInspection;
  readonly selected: { readonly slot: RunStorageSlot; readonly state: RunSnapshot } | null;
};
export type RunWriteResult = { readonly ok: true } | SaveFailure | StorageFailure
  | { readonly ok: false; readonly reason: 'changed' }
  | { readonly ok: false; readonly reason: 'recoveryRequired'; readonly inspection: RunStorageInspection };
export type RunRemoveResult = { readonly ok: true }
  | { readonly ok: false; readonly reason: 'invalidSlot' }
  | (StorageFailure & { readonly expectedText: string | null })
  | { readonly ok: false; readonly reason: 'changed'; readonly slot: RunStorageSlot;
      readonly expectedText: string | null; readonly text: string | null };

// Resolving the property can itself throw (for example, a denied/opaque origin).
const browserStorage: RunStorageProvider = () => typeof window === 'undefined' ? null : window.localStorage;

function failureKind(error: unknown): StorageFailure['kind'] {
  // Even a foreign thrown value with a throwing name accessor remains nonfatal.
  try {
    const name = (error as { name?: unknown } | null)?.name;
    if (name === 'QuotaExceededError') return 'quota';
    if (name === 'SecurityError') return 'security';
  } catch { /* Unknown exception shape. */ }
  return 'other';
}

function attempt<T>(operation: StorageFailure['operation'], slot: RunStorageSlot | undefined,
  action: () => T): { ok: true; value: T } | StorageFailure {
  try { return { ok: true, value: action() }; }
  catch (error) { return { ok: false, reason: 'storage', operation, slot, kind: failureKind(error) }; }
}

/** Storage effects only: no session hydration, autosave, or automatic repair. */
export function createRunStorage(context: RunSaveContext, provider: RunStorageProvider = browserStorage) {
  let lastSavedText: string | undefined;
  let encodedWriteUncertain = false;
  function acquire() {
    const result = attempt('acquire', undefined, provider);
    if (!result.ok) return result;
    return result.value ? { ok: true as const, value: result.value }
      : { ok: false as const, reason: 'storage' as const, operation: 'acquire' as const, kind: 'unavailable' as const };
  }

  function inspectSlot(storage: RunStorageAccess, slot: RunStorageSlot): SlotInspection {
    const read = attempt('read', slot, () => storage.getItem(RUN_STORAGE_KEYS[slot]));
    if (!read.ok) return { status: 'unavailable', error: read };
    if (read.value === null) return { status: 'missing', text: null };
    const decoded = decodeRunSave(read.value, context);
    return decoded.ok ? { status: 'valid', text: read.value, state: decoded.state }
      : { status: 'invalid', text: read.value, reason: decoded.reason };
  }

  function inspect(storage: RunStorageAccess): RunStorageInspection {
    return { primary: inspectSlot(storage, 'primary'), backup: inspectSlot(storage, 'backup') };
  }

  function load(): RunLoadResult {
    const storage = acquire();
    if (!storage.ok) return storage;
    const inspection = inspect(storage.value);
    const selected = inspection.primary.status === 'valid' ? { slot: 'primary' as const, state: inspection.primary.state }
      : inspection.backup.status === 'valid' ? { slot: 'backup' as const, state: inspection.backup.state } : null;
    return { ok: true, inspection, selected };
  }

  function save(state: unknown, expectedPrimary?: string | null, expectedBackup?: string): RunWriteResult {
    const encoded = encodeRunSave(state, context);
    if (!encoded.ok) return encoded;
    const storage = acquire();
    if (!storage.ok) return storage;
    const inspection = inspect(storage.value);
    for (const slot of ['primary', 'backup'] as const) {
      const value = inspection[slot];
      if (value.status === 'unavailable') return value.error;
    }
    if (inspection.primary.status === 'invalid' || inspection.backup.status === 'invalid') {
      return { ok: false, reason: 'recoveryRequired', inspection };
    }
    if (expectedPrimary !== undefined && inspection.primary.status !== 'unavailable' && inspection.primary.text !== expectedPrimary)
      return {ok:false,reason:'changed'};
    if (expectedBackup !== undefined && inspection.backup.status !== 'unavailable' && inspection.backup.text !== expectedBackup)
      return { ok: false, reason: 'changed' };
    // A known primary is the current recovery point. A sole backup is never replaced.
    // First save seeds a recovery point before attempting primary publication.
    let backupText = inspection.primary.status === 'valid' ? inspection.primary.text
      : inspection.backup.status === 'missing' ? encoded.text : null;
    // encodeRunSave has already validated the snapshot and its ownership.
    const saved = state as RunSnapshot;
    if (!saved.stats && inspection.primary.status === 'valid' && inspection.primary.state.activeBattle?.draughts) backupText = null;
    if (!saved.stats && saved.activeBattle?.draughts) {
      const { items } = saved;
      const compatible = (slot: SlotInspection): slot is Extract<SlotInspection,{status:'valid'}> => slot.status === 'valid' &&
        !slot.state.activeBattle?.draughts && slot.state.items.run.id === items.run.id &&
        slot.state.items.run.encounterIndex === items.run.encounterIndex;
      if (compatible(inspection.primary)) backupText = inspection.primary.text;
      else if (compatible(inspection.backup)) backupText = null;
      else {
        // An older reader can restart this encounter with the original party and inventory.
        const checkpoint = encodeRunSave({items, activeBattle:null, battlefield:null}, context);
        if (!checkpoint.ok) return checkpoint;
        backupText = checkpoint.text;
      }
    }
    if (backupText !== null) {
      const backup = attempt('write', 'backup', () => storage.value.setItem(RUN_STORAGE_KEYS.backup, backupText));
      if (!backup.ok) return backup;
    }
    const primary = attempt('write', 'primary', () => storage.value.setItem(RUN_STORAGE_KEYS.primary, encoded.text));
    if (primary.ok) lastSavedText = encoded.text;
    return primary.ok ? { ok: true } : primary;
  }

  /** The caller holds the run lock. Stage away from the last readable slot before replacing it. */
  function replace(review: RunStorageInspection, next: RunSnapshot): RunWriteResult {
    const encoded = encodeRunSave(next, context);
    if (!encoded.ok) return encoded;
    const store = acquire();
    if (!store.ok) return store;
    const { primary, backup } = review;
    if (primary.status === 'unavailable') return primary.error;
    if (backup.status === 'unavailable') return backup.error;
    const keepPrimary = primary.status === 'valid' || (backup.status !== 'valid' && primary.text !== null);
    const first = keepPrimary ? RUN_STORAGE_KEYS.backup : RUN_STORAGE_KEYS.primary;
    const second = keepPrimary ? RUN_STORAGE_KEYS.primary : RUN_STORAGE_KEYS.backup;
    const firstOld = keepPrimary ? backup.text : primary.text;
    const secondOld = keepPrimary ? primary.text : backup.text;
    const storage = store.value;
    const written = attempt('write', undefined, () => {
      if (storage.getItem(first) !== firstOld || storage.getItem(second) !== secondOld) return false;
      let committed = false;
      try {
        storage.setItem(first, encoded.text);
        if (storage.getItem(first) !== encoded.text || storage.getItem(second) !== secondOld) return false;
        storage.setItem(second, encoded.text);
        committed = storage.getItem(first) === encoded.text && storage.getItem(second) === encoded.text;
        return committed;
      } finally {
        // Restore only our staging write, and only while the preserved slot still matches its review.
        if (!committed && storage.getItem(first) === encoded.text && storage.getItem(second) === secondOld) {
          if (firstOld === null) storage.removeItem(first);
          else storage.setItem(first, firstOld);
        }
      }
    });
    if (!written.ok) return written;
    if (!written.value) return { ok: false, reason: 'changed' };
    lastSavedText = encoded.text;
    return { ok: true };
  }

  /** Explicit user-directed primitive, NOT atomic multi-slot reset or compare-and-swap. */
  function removeSlot(slot: RunStorageSlot, expectedText: string | null): RunRemoveResult {
    // Enforce namespace ownership even if an untyped caller bypasses the TS union.
    if (slot !== 'primary' && slot !== 'backup') return { ok: false, reason: 'invalidSlot' };
    const storage = acquire();
    if (!storage.ok) return { ...storage, expectedText };
    const read = attempt('read', slot, () => storage.value.getItem(RUN_STORAGE_KEYS[slot]));
    if (!read.ok) return { ...read, expectedText };
    if (read.value !== expectedText) return { ok: false, reason: 'changed', slot, expectedText, text: read.value };
    if (read.value === null) return { ok: true };
    const removed = attempt('remove', slot, () => storage.value.removeItem(RUN_STORAGE_KEYS[slot]));
    return removed.ok ? { ok: true } : { ...removed, expectedText };
  }

  /** Explicit codec-specific revision of already-tagged compatible slots. No import,
   * initialization, migration, or fallback to legacy or backup-only admission. */
  function encodedRevisions<T>(decode: RevisionCodec<T>) {
    const { primary, backup } = RUN_STORAGE_KEYS;
    function readSlots(storage: RunStorageAccess) {
      const primaryText = storage.getItem(primary), backupText = storage.getItem(backup);
      const current = primaryText === null ? null : decode(primaryText);
      const previous = backupText === null ? null : decode(backupText);
      if (primaryText === null || !current || backupText !== null &&
          (!previous || previous.id !== current.id || previous.seed !== current.seed ||
            previous.revision > current.revision || previous.revision === current.revision && backupText !== primaryText)) return null;
      return { primaryText, backupText, current, checkpoint: hashJson([primaryText, backupText]) };
    }

    function read() {
      const store = acquire();
      if (!store.ok) throw Error('Short-run storage unavailable');
      const result = readSlots(store.value);
      return result && { ...result.current, checkpoint: result.checkpoint };
    }

    function commit(checkpoint: string, prepare: (current: EncodedRunRevision<T>) => string | null,
      stillAdmitted: (current: EncodedRunRevision<T>) => boolean): Promise<EncodedRunWrite> {
      return new Promise(resolve => serializeBrowserRunWrite(() => {
        let attempted = false;
        try {
          if (encodedWriteUncertain) return resolve('uncertain');
          const store = acquire();
          if (!store.ok) return resolve('failed');
          const storage = store.value, source = readSlots(storage);
          if (!source || source.checkpoint !== checkpoint) return resolve('stale');
          const { current, primaryText, backupText } = source;
          const proposed = prepare(current), next = proposed === null ? null : decode(proposed);
          if (!next || proposed === null || next.id !== current.id || next.seed !== current.seed ||
              !Number.isSafeInteger(next.revision) || next.revision !== current.revision + 1 ||
              !stillAdmitted(current)) return resolve('failed');
          if (storage.getItem(primary) !== primaryText || storage.getItem(backup) !== backupText) return resolve('stale');
          // As with ordinary short-run saves, retain the previous primary as the
          // recovery point before publishing the single complete new primary.
          attempted = encodedWriteUncertain = true;
          storage.setItem(backup, primaryText);
          if (storage.getItem(backup) !== primaryText || storage.getItem(primary) !== primaryText) return resolve('uncertain');
          storage.setItem(primary, proposed);
          if (storage.getItem(primary) !== proposed || storage.getItem(backup) !== primaryText) return resolve('uncertain');
          encodedWriteUncertain = false;
          lastSavedText = proposed;
          resolve('committed');
        } catch { resolve(attempted ? 'uncertain' : 'failed'); }
      }, () => resolve('failed'), { ifAvailable: true }));
    }
    return { read, commit };
  }

  return { load, save, replace, removeSlot, encodedRevisions, lastSavedText: () => lastSavedText };
}

/** Every browser run mutation shares this origin-scoped lock, including recovery and replacement. */
export function serializeBrowserRunWrite(task: () => void, unavailable: () => void, options?: { readonly ifAvailable: true }) {
  try {
    const locks = navigator.locks;
    if (!locks) { unavailable(); return; }
    if (options) {
      // Do not queue a cross-document opt-in CAS behind a writer while its
      // localStorage view may still reflect the old checkpoint.
      // The promise settles after release, so an immediate review can acquire
      // this same non-queuing lock without racing its own preceding request.
      return locks.request(RUN_STORAGE_KEYS.primary, options, lock => lock ? task() : unavailable()).catch(unavailable);
    } else void locks.request(RUN_STORAGE_KEYS.primary, task).catch(unavailable);
  } catch { unavailable(); }
}
