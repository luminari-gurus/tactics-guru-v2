import { decodeDungeon, encodeDungeonWithState } from './playableDungeonSave';
import { DUNGEON_SAVE_MAX_BYTES, encodeDungeonRollback, hasGroundLoot, hasWallSight, requiresFinalRewardSupport, restoreDungeonRollback } from '../domain/dungeonSaveEnvelope';
import type { DungeonState } from '../domain/dungeon';
import { hobgoblinEncounterIdentity } from '../content/dungeonEncounters';
import { hashJson } from '../domain/contentIdentity';
import { preserveDungeonReplacement } from './dungeonReplacementReceipt';
import type { RunStorageAccess, RunStorageProvider } from './runStorage';
import { dungeonAccountClosedKey, dungeonEndKey, isDungeonAccountClosed, isDungeonEnded, keepDungeonGear } from './dungeonEndReceipt';
import type { RunRecord } from '../domain/runRecords';
export const DUNGEON_KEYS = { primary: 'tactics-guru:phaser:dungeon:primary:v1', backup: 'tactics-guru:phaser:dungeon:backup:v1' } as const;
export const DUNGEON_BACKUP_CHECKPOINT_KEY = 'tactics-guru:phaser:dungeon:backup-sight:v1';
export const DUNGEON_RECENT_BACKUP_KEY = 'tactics-guru:phaser:dungeon:backup-recent:v1';
export type DungeonSlot = keyof typeof DUNGEON_KEYS;
const pendingPlaytimeKey=(slot:DungeonSlot)=>DUNGEON_KEYS[slot]+':pending-playtime';
type Slot = { status: 'missing'; text: null } | { status: 'valid'; text: string; state: DungeonState; checkpoint?: string }
  | { status: 'invalid'; text: string; reason: string } | { status: 'unavailable'; text: null };
export interface DungeonInspection { readonly primary: Slot; readonly backup: Slot }
export type ReviewedDungeonSlot = Pick<Slot, 'status' | 'text'> & { readonly checkpoint?: string };
export function sameDungeonSlot(current: Slot, reviewed: ReviewedDungeonSlot | undefined): boolean {
  return current.status !== 'unavailable' && current.status === reviewed?.status &&
    current.text === reviewed.text && (current.status !== 'valid' || current.checkpoint === reviewed.checkpoint);
}
function otherDungeonSlot(name: DungeonSlot): DungeonSlot {
  return name === 'primary' ? 'backup' : 'primary';
}
export function removingDungeonSaveWouldReopenRun(review: DungeonInspection, name: DungeonSlot) {
  const terminal = review[name], checkpoint = review[otherDungeonSlot(name)];
  return terminal.status === 'valid' && terminal.state.phase === 'defeat' &&
    checkpoint.status === 'valid' && checkpoint.state.phase !== 'defeat' && checkpoint.state.id === terminal.state.id;
}
export function resumableDungeonSave(review: DungeonInspection, name: DungeonSlot) {
  const slot = review[name];
  // A checkpoint for the defeated journey is still available for export.
  return slot.status === 'valid' && slot.state.phase !== 'defeat' &&
    !removingDungeonSaveWouldReopenRun(review, otherDungeonSlot(name)) ? slot : null;
}
export function resumableDungeonSlot(review: DungeonInspection): DungeonSlot | null {
  if (resumableDungeonSave(review, 'primary')) return 'primary';
  return resumableDungeonSave(review, 'backup') ? 'backup' : null;
}
export function hasSavedDungeonDefeat(review: DungeonInspection, id: string): boolean {
  return [review.primary, review.backup].some(slot =>
    slot.status === 'valid' && slot.state.id === id && slot.state.phase === 'defeat');
}
export type PairedJournalGuard = (access: RunStorageAccess) => boolean;
export type DungeonWrite = { ok: true } | { ok: false; reason: string };
type EncodedRevision<T> = { readonly id: string; readonly seed: number; readonly revision: number; readonly state: T };
type RevisionCodec<T> = (text: string) => EncodedRevision<T> | null;
type EncodedWrite = 'committed' | 'stale' | 'failed' | 'uncertain';
type EncodedStart = Exclude<EncodedWrite, 'stale'> | 'occupied' | 'notAdmitted';

const isolatedProvisioning = new WeakMap<RunStorageAccess, () => number>();
const isolatedDungeonOwners = new WeakMap<object, RunStorageAccess>();

/**
 * A disposable store for controlled dev/test provision. Seed bytes are copied,
 * not adopted, and no browser storage or caller-provided storage methods are used.
 */
export function createIsolatedDungeonProvisioningStorage(initial: ReadonlyMap<string,string> = new Map()) {
  const bytes = new Map(initial);
  const access: RunStorageAccess = Object.freeze({
    getItem: (key:string) => bytes.get(key) ?? null,
    setItem: (key:string, text:string) => { bytes.set(key,text); },
    removeItem: (key:string) => { bytes.delete(key); },
  });
  isolatedProvisioning.set(access, () => bytes.size);
  const storage=createDungeonStorage(() => access);
  isolatedDungeonOwners.set(storage,access);
  return { storage, inspectBytes:() => new Map(bytes) };
}

/** One read-only fixture observation under the same two locks as a writer.
 * No backup recovery or browser storage capability is granted here. */
export function observeIsolatedDungeonPrimary(owner:object,runId:string):Promise<string|null> {
  const access=import.meta.env.DEV===true ? isolatedDungeonOwners.get(owner):undefined;
  if (!access) return Promise.resolve(null);
  return new Promise(resolve => {
    serializeBrowserDungeonWrite(() => {
      try {
        const primary=access.getItem(DUNGEON_KEYS.primary);
        resolve(primary!==null && access.getItem(DUNGEON_KEYS.backup)===null &&
          access.getItem(DUNGEON_BACKUP_CHECKPOINT_KEY)===null &&
          access.getItem(DUNGEON_RECENT_BACKUP_KEY)===null &&
          access.getItem(pendingPlaytimeKey('primary'))===null &&
          access.getItem(pendingPlaytimeKey('backup'))===null && !isDungeonEnded(access,runId) ? primary:null);
      } catch {resolve(null);}
    },()=>resolve(null),{waitForPrimary:false});
  });
}

function writeAndVerify(storage: RunStorageAccess, key: string, text: string) {
  storage.setItem(key, text);
  return storage.getItem(key) === text;
}

type DungeonEndWrite = { status: 'committed' } | { status: 'uncertain'; writeCompleted: boolean } | { status: 'refused'; reason: string };
/** True only when both slots are missing. Unavailable, backup-only, and unreadable saves are not empty. */
export function bothDungeonSlotsMissing(review: DungeonInspection): boolean {
  return review.primary.status === 'missing' && review.backup.status === 'missing';
}
function hasHobgoblinFloor(state: DungeonState): boolean {
  return state.floors.some(floor => floor.descriptor.encounters.some(({ selection }) =>
    'catalogIdentity' in selection && selection.catalogIdentity === hobgoblinEncounterIdentity));
}
function primaryHidesRecentBackup(primary: Slot, rollback: DungeonState): boolean {
  return primary.status === 'valid' && (primary.state.id !== rollback.id || !hasHobgoblinFloor(primary.state));
}
export function createDungeonStorage(provider: RunStorageProvider = () => window.localStorage) {
  let uncertain = false;
  let lastWritten: string | undefined;
  let pendingClock: { key: string; text: string } | null = null;
  // Exact immutable bytes admit the same deterministic state. Keep private copies
  // and clone on return so callers can never mutate a future inspection result.
  const decoded = new Map<string, DungeonState>();
  let restoredBackup: { text: string; record: string; restored: { checkpoint: string; state: DungeonState } | null } | undefined;
  let rollbackBinding: { text: string; prefix: string } | undefined;
  function recentBackupPrefix(text: string) {
    if (rollbackBinding?.text !== text) rollbackBinding = { text, prefix: hashJson(text) + '\n' };
    return rollbackBinding.prefix;
  }
  function read(text: string) {
    let state = decoded.get(text);
    if (!state) {
      const result = decodeDungeon(text);
      if (!result.ok) return result;
      state = result.state;
      decoded.set(text, state);
      if (decoded.size > 3) decoded.delete(decoded.keys().next().value!);
    }
    return {ok: true as const, state};
  }
  const error = (e: unknown) => {
    try { return (e as { name?: string })?.name === 'QuotaExceededError' ? 'quota' : (e as { name?: string })?.name === 'SecurityError' ? 'security' : 'unavailable'; }
    catch { return 'unavailable'; }
  };
  function inspectSlots(): DungeonInspection {
    const slot = (key: DungeonSlot): Slot => {
      try {
        const storage = provider(); if (!storage) return { status: 'unavailable', text: null };
        const text = storage.getItem(DUNGEON_KEYS[key]);
        if (text === null) return { status: 'missing', text };
        const result = read(text);
        if (!result.ok) return { status: 'invalid', text, reason: result.reason };
        if (isDungeonEnded(storage, result.state.id)) return { status: 'missing', text: null };
        if (key === 'backup') {
          const record = storage.getItem(DUNGEON_BACKUP_CHECKPOINT_KEY);
          if (record !== null && record.length <= 2 * DUNGEON_SAVE_MAX_BYTES) {
            if (restoredBackup?.text !== text || restoredBackup.record !== record) {
              let restored: NonNullable<typeof restoredBackup>['restored'] = null;
              try {
                const checkpoints: unknown = JSON.parse(record);
                if (Array.isArray(checkpoints) && checkpoints.length <= 2) for (const checkpoint of checkpoints) {
                  if (typeof checkpoint !== 'string') continue;
                  const state = restoreDungeonRollback(text, result.state, checkpoint);
                  if (state) { restored = { checkpoint, state }; break; }
                }
              } catch { /* The legacy backup remains independently readable. */ }
              restoredBackup = { text, record, restored };
            }
            const restored = restoredBackup.restored;
            if (restored) return { status: 'valid', text, checkpoint: restored.checkpoint, state: restored.state };
          }
        }
        return { status: 'valid', text, state: result.state };
      } catch { return { status: 'unavailable', text: null }; }
    };
    return { primary: slot('primary'), backup: slot('backup') };
  }
  function inspect(): DungeonInspection { return structuredClone(withRecentBackup(inspectSlots())); }
  function withRecentBackup(review: DungeonInspection): DungeonInspection {
    const { primary, backup } = review;
    if (backup.status !== 'valid' || hasHobgoblinFloor(backup.state) ||
        primaryHidesRecentBackup(primary, backup.state)) return review;
    try {
      const record = provider()?.getItem(DUNGEON_RECENT_BACKUP_KEY);
      if (!record) return review;
      const prefix = recentBackupPrefix(backup.text);
      if (record.length > DUNGEON_SAVE_MAX_BYTES + prefix.length || !record.startsWith(prefix)) return review;
      const text = record.slice(prefix.length);
      const recent = read(text);
      if (recent.ok && recent.state.id === backup.state.id && recent.state.seed === backup.state.seed && hasHobgoblinFloor(recent.state))
        return { primary, backup: { status: 'valid', text, state: recent.state } };
    } catch { /* The rollback backup remains independently readable. */ }
    return review;
  }
  function save(state: DungeonState, expectedPrimary?: string | null, expectedBackup?: Slot,
    pairedJournal?: PairedJournalGuard): DungeonWrite {
    if (uncertain) return { ok: false, reason: 'uncertainWrite' };
    const encoded = encodeDungeonWithState(state); if (!encoded.ok) return encoded;
    try {
      const storage = provider(); if (!storage) return { ok: false, reason: 'unavailable' };
      if (isDungeonEnded(storage, state.id)) return { ok: false, reason: 'this dungeon has ended' };
      if (pairedJournal && (expectedBackup || !expectedPrimary || !pairedJournal(storage))) return { ok: false, reason: 'changed' };
      const old = inspectSlots();
      if (Object.values(old).some(s => s.status === 'unavailable')) return { ok: false, reason: 'unavailable' };
      if (Object.values(old).some(s => s.status === 'invalid')) return { ok: false, reason: 'recoveryRequired' };
      if (expectedPrimary !== undefined && old.primary.text !== expectedPrimary) {
        // Another owner may have saved this exact defeat while our retry was queued.
        // Its primary and rollback checkpoint are already in place.
        if (state.phase === 'defeat' && old.primary.status === 'valid' && old.primary.text === encoded.text) {
          lastWritten = old.primary.text;
          return { ok: true };
        }
        return { ok: false, reason: 'changed' };
      }
      const reviewed = withRecentBackup(old);
      if (expectedBackup && !sameDungeonSlot(reviewed.backup, expectedBackup)) return { ok: false, reason: 'changed' };
      if (state.phase !== 'defeat' && hasSavedDungeonDefeat(reviewed, state.id))
        return { ok: false, reason: 'this dungeon has ended in defeat' };
      if (old.primary.status === 'valid' && old.primary.state.id !== state.id) {
        if (!keepDungeonGear(storage, old.primary.state)) return { ok: false, reason: 'gear could not be kept' };
        preserveDungeonReplacement(storage, old.primary.state.id);
      }
      if (state.phase === 'defeat' && !keepDungeonGear(storage, state)) return { ok: false, reason: 'gear could not be kept' };
      let backup = old.primary.status === 'valid' ? old.primary.text : old.backup.status === 'missing' ? encoded.text : null;
      let backupState: DungeonState | undefined = old.primary.status === 'valid' ? old.primary.state
        : old.backup.status === 'valid' ? old.backup.state : encoded.state;
      if (!state.stats && old.primary.status === 'valid' && old.primary.state.activeBattle?.draughts) {
        backup = null;
        backupState = old.backup.status === 'valid' ? old.backup.state : undefined;
      }
      if (!state.stats && state.activeBattle?.draughts) {
        const compatible = (slot: Slot): slot is Extract<Slot, { status: 'valid' }> => slot.status === 'valid' && !slot.state.activeBattle?.draughts &&
          slot.state.id === state.id && slot.state.depth === state.depth &&
          slot.state.floors[state.depth-1].completed === state.floors[state.depth-1].completed;
        if (compatible(old.primary)) {
          backup = old.primary.text;
          backupState = old.primary.state;
        } else if (compatible(old.backup)) {
          backup = null;
          backupState = old.backup.state;
        } else {
          const floors = state.floors.map((floor,index) => index === state.depth-1 && floor.exploration.version === 'exploration-v2'
            ? {...floor, exploration:{...floor.exploration,active:null}} : floor);
          const { encounterEntry: _, ...preparation } = state;
          const checkpoint = encodeDungeonWithState({...preparation,floors,phase:'ready',activeBattle:null,battlefield:null});
          if (!checkpoint.ok) return checkpoint;
          backup = checkpoint.text;
          backupState = checkpoint.state;
        }
      }
      // Keep a same-run checkpoint the prior build can still open after a rollback.
      if (backupState && requiresFinalRewardSupport(backupState) && old.backup.status === 'valid' &&
          old.backup.state.id === state.id && !requiresFinalRewardSupport(old.backup.state)) {
        backup = null;
        backupState = undefined;
      }
      // Keep the last actual pre-contact checkpoint when an older client cannot
      // read the current origin/contact contract. Never manufacture an origin.
      if (backupState?.encounterEntry && old.backup.status === 'valid' &&
          old.backup.state.id === state.id && !old.backup.state.encounterEntry) {
        backup = null;
        backupState = undefined;
      }
      // The old key stays readable on rollback. Current clients recover the previous primary.
      const oldRecent = storage.getItem(DUNGEON_RECENT_BACKUP_KEY);
      let recentRecord: string | null = null;
      if (old.backup.status === 'valid' && old.backup.state.id === state.id && !hasHobgoblinFloor(old.backup.state) &&
          hasHobgoblinFloor(encoded.state)) {
        const priorHobgoblin = old.primary.status === 'valid' && old.primary.state.id === state.id && hasHobgoblinFloor(old.primary.state)
          ? old.primary.text : null;
        if (priorHobgoblin !== null) recentRecord = recentBackupPrefix(old.backup.text) + priorHobgoblin;
        else if (old.primary.status === 'missing') recentRecord = oldRecent;
        if (priorHobgoblin !== null || backupState && hasHobgoblinFloor(backupState)) {
          backup = null;
          backupState = undefined;
        }
      }
      let checkpoint: string | null = null;
      // Inspection caches the exact record that restored the reviewed backup.
      const retainedRecord = old.backup.status === 'valid' && old.backup.checkpoint ? restoredBackup?.record : undefined;
      if (!(backup === null && retainedRecord !== undefined) && backupState && !backupState.stats && !hasGroundLoot(backupState) && hasWallSight(backupState)) {
        const rollback = encodeDungeonRollback(backupState);
        if (rollback.ok) {
          backup = rollback.text;
          checkpoint = rollback.checkpoint;
        } else if (rollback.reason === 'tooLarge' && old.backup.status === 'valid' && !hasWallSight(old.backup.state)) backup = null;
        else if (rollback.reason !== 'tooLarge') return rollback;
      }
      let checkpointRecord: string | null = null;
      const backupMatches = () => {
        const expectedRecord = backup === null ? retainedRecord : checkpointRecord;
        return storage.getItem(DUNGEON_KEYS.backup) === (backup ?? old.backup.text) &&
          (expectedRecord == null || storage.getItem(DUNGEON_BACKUP_CHECKPOINT_KEY) === expectedRecord);
      };
      // A player who continued the backup depends on those exact bytes and sidecars.
      // Verify their new primary before rotating the preceding primary into backup.
      if (expectedBackup) {
        uncertain = true;
        if (!writeAndVerify(storage, DUNGEON_KEYS.primary, encoded.text)) return { ok: false, reason: 'uncertainWrite' };
      }
      if (backup !== null) {
        if (checkpoint !== null) {
          // Keep the old checkpoint readable until the new rollback bytes land.
          const oldCheckpoint = old.backup.status === 'valid' ? old.backup.checkpoint : undefined;
          checkpointRecord = JSON.stringify(oldCheckpoint && oldCheckpoint !== checkpoint ? [checkpoint, oldCheckpoint] : [checkpoint]);
          storage.setItem(DUNGEON_BACKUP_CHECKPOINT_KEY, checkpointRecord);
          if (storage.getItem(DUNGEON_BACKUP_CHECKPOINT_KEY) !== checkpointRecord) {
            uncertain = true;
            return { ok: false, reason: 'uncertainWrite' };
          }
        }
        storage.setItem(DUNGEON_KEYS.backup, backup);
        if (!backupMatches()) { uncertain = true; return { ok: false, reason: 'uncertainWrite' }; }
        if (checkpoint === null && storage.getItem(DUNGEON_BACKUP_CHECKPOINT_KEY) !== null) storage.removeItem(DUNGEON_BACKUP_CHECKPOINT_KEY);
      }
      if (recentRecord !== oldRecent) {
        if (recentRecord === null) storage.removeItem(DUNGEON_RECENT_BACKUP_KEY);
        else storage.setItem(DUNGEON_RECENT_BACKUP_KEY, recentRecord);
        if (storage.getItem(DUNGEON_RECENT_BACKUP_KEY) !== recentRecord || !backupMatches()) {
          uncertain = true;
          return { ok: false, reason: 'uncertainWrite' };
        }
      }
      // Backup rotation may itself expose a changed pair. Never publish a stale successor.
      if (pairedJournal && (provider() !== storage || storage.getItem(DUNGEON_KEYS.primary) !== expectedPrimary ||
          !pairedJournal(storage))) return { ok: false, reason: 'changed' };
      // Any exception after the write attempt can have an uncertain outcome.
      uncertain = true;
      if (!expectedBackup) storage.setItem(DUNGEON_KEYS.primary, encoded.text);
      // A concurrent removal can invalidate the backup while the primary is being written.
      if ((pairedJournal && (provider() !== storage || !pairedJournal(storage))) ||
          storage.getItem(DUNGEON_KEYS.primary) !== encoded.text || !backupMatches() ||
          storage.getItem(DUNGEON_RECENT_BACKUP_KEY) !== recentRecord) return { ok: false, reason: 'uncertainWrite' };
      uncertain = false; lastWritten = encoded.text;
      try {
        decoded.clear();
        const previous = old.primary.status === 'valid' ? old.primary : old.backup.status === 'valid' ? old.backup : null;
        if (previous && backup === previous.text && previous.checkpoint === undefined) decoded.set(previous.text, previous.state);
        if (backup !== null && checkpoint !== null && checkpointRecord !== null && backupState) {
          restoredBackup = { text: backup, record: checkpointRecord, restored: { checkpoint, state: structuredClone(backupState) } };
        }
        decoded.set(encoded.text, structuredClone(encoded.state));
      } catch { decoded.clear(); } // A cache failure cannot change an already verified write.
      return { ok: true };
    } catch (e) { return { ok: false, reason: error(e) }; }
  }
  function remove(slot: DungeonSlot, expected: string | null, expectedCheckpoint?: string | null): DungeonWrite {
    if (slot !== 'primary' && slot !== 'backup') return { ok: false, reason: 'invalidSlot' };
    try {
      const storage = provider(); if (!storage) return { ok: false, reason: 'unavailable' };
      if (slot === 'backup') {
        const reviewed = inspect().backup;
        if (reviewed.status === 'unavailable') return { ok: false, reason: 'unavailable' };
        if (reviewed.text !== expected || expectedCheckpoint !== undefined &&
            (reviewed.status === 'valid' ? reviewed.checkpoint ?? null : null) !== expectedCheckpoint) return { ok: false, reason: 'changed' };
      } else {
        if (storage.getItem(DUNGEON_KEYS.primary) !== expected) return { ok: false, reason: 'changed' };
        if (expected !== null) {
          const current = read(expected);
          if (current.ok && !keepDungeonGear(storage, current.state)) return { ok: false, reason: 'gear could not be kept' };
          if (current.ok) preserveDungeonReplacement(storage, current.state.id);
        }
        if (expected !== null && storage.getItem(DUNGEON_RECENT_BACKUP_KEY) !== null) {
          const { primary, backup } = inspectSlots();
          if (primary.status === 'unavailable' || backup.status === 'unavailable') return { ok: false, reason: 'unavailable' };
          if (primary.text !== expected) return { ok: false, reason: 'changed' };
          if (backup.status === 'valid' && primaryHidesRecentBackup(primary, backup.state)) {
            // Removing the primary must not reveal a backup from the abandoned branch.
            storage.removeItem(DUNGEON_RECENT_BACKUP_KEY);
            if (storage.getItem(DUNGEON_RECENT_BACKUP_KEY) !== null) return { ok: false, reason: 'uncertainWrite' };
          }
        }
      }
      storage.removeItem(DUNGEON_KEYS[slot]);
      if (storage.getItem(DUNGEON_KEYS[slot]) !== null) return { ok: false, reason: 'uncertainWrite' };
      if (slot === 'backup') {
        storage.removeItem(DUNGEON_BACKUP_CHECKPOINT_KEY);
        storage.removeItem(DUNGEON_RECENT_BACKUP_KEY);
      }
      return { ok: true };
    } catch (e) { return { ok: false, reason: error(e) }; }
  }
  /** Replace under the dungeon lock. Keep the last readable slot until its successor is verified. */
  function replace(review: DungeonInspection, state: DungeonState, prepare?: () => boolean): DungeonWrite {
    if (!acknowledge(review)) return { ok: false, reason: 'changed' };
    const encoded = encodeDungeonWithState(state);
    if (!encoded.ok) return encoded;
    try {
      const storage = provider();
      if (!storage) return { ok: false, reason: 'unavailable' };
      if (isDungeonEnded(storage, state.id)) return { ok: false, reason: 'this dungeon has ended' };
      const replaced = [review.primary, review.backup].find(slot => slot.status === 'valid');
      if (replaced?.status === 'valid' && !keepDungeonGear(storage, replaced.state)) return { ok: false, reason: 'gear could not be kept' };
      if (review.primary.status === 'valid') preserveDungeonReplacement(storage, review.primary.state.id);
      if (prepare && !prepare()) return { ok: false, reason: 'could not prepare to close the previous ranked attempt' };
      const first = review.primary.status === 'valid' ? DUNGEON_KEYS.backup : DUNGEON_KEYS.primary;
      const second = first === DUNGEON_KEYS.primary ? DUNGEON_KEYS.backup : DUNGEON_KEYS.primary;
      const original = storage.getItem(first), other = storage.getItem(second);
      uncertain = true;
      storage.setItem(first, encoded.text);
      if (storage.getItem(first) !== encoded.text || storage.getItem(second) !== other) return { ok: false, reason: 'uncertainWrite' };
      try {
        storage.setItem(second, encoded.text);
      } catch (cause) {
        // A confirmed failure can restore the staged slot without touching its sidecars.
        if (storage.getItem(second) === other && storage.getItem(first) === encoded.text) {
          if (original === null) storage.removeItem(first);
          else storage.setItem(first, original);
        }
        throw cause;
      }
      if (storage.getItem(second) !== encoded.text || storage.getItem(first) !== encoded.text)
        return { ok: false, reason: 'uncertainWrite' };
      uncertain = false; lastWritten = encoded.text;
      // Both historical sidecars are bound to the superseded backup's exact bytes.
      try {
        storage.removeItem(DUNGEON_BACKUP_CHECKPOINT_KEY);
        storage.removeItem(DUNGEON_RECENT_BACKUP_KEY);
      } catch { /* Unbound sidecars cannot change the verified new dungeon. */ }
      return { ok: true };
    } catch (e) { return { ok: false, reason: error(e) }; }
  }

  // pagehide cannot await a Web Lock. Only the sampled counter crosses unload;
  // normal locked writes still own both game slots and validate their exact source.
  function clockCheckpoint(id: string, primary: string | null, backup?: Slot, activeMs?: number): number {
    // Ordinary playtime is best effort. Terminal recovery must distinguish
    // an unavailable receipt from a successful read with no matching time.
    return tryClockCheckpoint(id, primary, backup, activeMs) ?? 0;
  }
  function tryClockCheckpoint(id: string, primary: string | null, backup?: Slot, activeMs?: number): number | undefined {
    try {
      const storage = provider();
      if (!storage) return undefined;
      const key = pendingPlaytimeKey(backup ? 'backup' : 'primary');
      const text = storage.getItem(key);
      if (text === null && activeMs === undefined) return 0;
      if (storage.getItem(DUNGEON_KEYS.primary) !== primary || backup && !sameDungeonSlot(inspect().backup, backup)) return undefined;
      const source = hashJson([id, primary, backup?.text ?? null, backup?.status === 'valid' ? backup.checkpoint ?? null : null]);
      const [binding, value] = (text ?? '').split('\n');
      const previous = binding === source && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
      if (activeMs === undefined) {
        if (previous && text) pendingClock = { key, text };
        return previous;
      }
      const receipt = source + '\n' + Math.max(activeMs, previous);
      if (text !== receipt) storage.setItem(key, receipt);
      pendingClock = { key, text: receipt };
      return Math.max(activeMs, previous);
    } catch { return undefined; }
  }
  function clearClockCheckpoint() {
    if (!pendingClock) return;
    try {
      const storage = provider();
      if (storage?.getItem(pendingClock.key) === pendingClock.text) storage.removeItem(pendingClock.key);
    } catch { /* The committed primary no longer matches the receipt. */ }
    pendingClock = null;
  }
  /** Explicit recovery choice acknowledges inspected durable bytes, never silently adopts a candidate. */
  function acknowledge(review: DungeonInspection) {
    const now = inspect();
    const equal = sameDungeonSlot(now.primary, review.primary) && sameDungeonSlot(now.backup, review.backup);
    if (equal) uncertain = false;
    return equal;
  }
  function endReceiptStatus(id: string, storage?: RunStorageAccess): 'ended' | 'missing' | 'unavailable' {
    try {
      const access = storage ?? provider();
      return access ? isDungeonEnded(access, id) ? 'ended' : 'missing' : 'unavailable';
    } catch { return 'unavailable'; }
  }
  function accountStatus(id: string): 'open' | 'closed' | 'unavailable' {
    try {
      const storage = provider();
      return storage ? isDungeonAccountClosed(storage, id) ? 'closed' : 'open' : 'unavailable';
    } catch { return 'unavailable'; }
  }
  /** Permanent. True only when the key is confirmed on this device. */
  function closeAccount(id: string): boolean {
    try {
      const storage = provider();
      return !!storage && (isDungeonAccountClosed(storage, id) || writeAndVerify(storage, dungeonAccountClosedKey(id), '1'));
    } catch { return false; }
  }

  /** Called under the existing dungeon writer lock after checking for an existing receipt. The receipt is the commit point;
   * both slots and every future writer must honor it even if cleanup is interrupted. */
  function end(state: DungeonState, expectedPrimary: string | null | undefined, expectedBackup: Slot | undefined,
    record: RunRecord | null): DungeonEndWrite {
    try {
      const storage = provider();
      if (!storage) return { status: 'refused', reason: 'unavailable' };
      const review = inspect();
      if ([review.primary, review.backup].some(slot => slot.status === 'unavailable')) return { status: 'refused', reason: 'unavailable' };
      if (expectedPrimary !== undefined && review.primary.text !== expectedPrimary ||
          expectedBackup && !sameDungeonSlot(review.backup, expectedBackup) ||
          expectedPrimary === undefined && [review.primary, review.backup].some(slot => slot.status === 'valid' && slot.state.id === state.id) ||
          hasSavedDungeonDefeat(review, state.id)) return { status: 'refused', reason: 'changed' };
      if (!keepDungeonGear(storage, state)) return { status: 'refused', reason: 'gear could not be kept' };
      if (review.primary.status === 'valid' && review.primary.state.id === state.id)
        preserveDungeonReplacement(storage, state.id);
      const key = dungeonEndKey(state.id), receipt = record ? JSON.stringify(record) : '1';
      let writeError: string | undefined;
      try { storage.setItem(key, receipt); }
      catch (e) { writeError = error(e); }
      let readback = endReceiptStatus(state.id, storage);
      if (readback !== 'ended') readback = endReceiptStatus(state.id, storage);
      if (readback !== 'ended') return writeError && readback === 'missing'
        ? { status: 'refused', reason: writeError }
        : { status: 'uncertain', writeCompleted: writeError === undefined };
      // Cleanup is optional after the receipt commits. Never remove an unrelated run.
      try { for (const slot of ['backup', 'primary'] as const) {
        const raw = storage.getItem(DUNGEON_KEYS[slot]);
        if (raw === null) continue;
        const decoded = read(raw);
        if (decoded.ok && decoded.state.id === state.id) {
          try {
            storage.removeItem(DUNGEON_KEYS[slot]);
            if (slot === 'backup') {
              storage.removeItem(DUNGEON_BACKUP_CHECKPOINT_KEY);
              storage.removeItem(DUNGEON_RECENT_BACKUP_KEY);
            }
          } catch { /* The receipt still prevents resumption. */ }
        }
      } } catch { /* The receipt is already committed. */ }
      return { status: 'committed' };
    } catch (e) { return { status: 'refused', reason: error(e) }; }
  }
  function ended(id: string) {
    try { const storage = provider(); return !!storage && isDungeonEnded(storage, id); }
    catch { return false; }
  }
  function acknowledgeEndRecord(record: RunRecord) {
    try {
      const storage = provider(), key = dungeonEndKey(record.id);
      if (storage?.getItem(key) === JSON.stringify(record)) storage.setItem(key, '1');
    } catch { /* Retry from the menu; the receipt remains durable. */ }
  }

  function matchesRankedPrimary(primary: string | null | undefined, expectedAccess?: RunStorageAccess) {
    try {
      if (primary === undefined) return false;
      const access = provider();
      return (!expectedAccess || access === expectedAccess) && access?.getItem(DUNGEON_KEYS.primary) === primary;
    }
    catch { return false; }
  }

  /**
   * A codec-bound revision handle, not a replacement/import path. Updates
   * require compatible snapshots of the same run. Initialization is only for
   * an explicitly admitted disposable store. Never reinterpret legacy sidecars;
   * the live reader, routing and backup policy are intentionally unchanged.
   */
  function encodedRevisions<T>(decode: RevisionCodec<T>, { isolatedDevOnly = false } = {}) {
    function slots(storage: RunStorageAccess) {
      const primary = storage.getItem(DUNGEON_KEYS.primary);
      const backup = storage.getItem(DUNGEON_KEYS.backup);
      if (primary === null || storage.getItem(DUNGEON_BACKUP_CHECKPOINT_KEY) !== null ||
          storage.getItem(DUNGEON_RECENT_BACKUP_KEY) !== null) return null;
      const value = decode(primary), previous = backup === null ? null : decode(backup);
      if (!value || isDungeonEnded(storage, value.id) ||
          backup !== null && (!previous || previous.id !== value.id || previous.seed !== value.seed ||
            previous.revision > value.revision || previous.revision === value.revision && backup !== primary)) return null;
      return { primary, backup, value, checkpoint: hashJson([primary, backup]) };
    }
    function store() {
      if (isolatedDevOnly && import.meta.env.DEV !== true) return null;
      const storage = provider();
      if (isolatedDevOnly && (!storage || !isolatedProvisioning.has(storage))) return null;
      return storage;
    }
    function read() {
      const storage = store();
      const result = storage && slots(storage);
      return result ? { ...result.value, checkpoint: result.checkpoint } : null;
    }

    function commit(checkpoint: string, prepare: (current: EncodedRevision<T>) => string | null,
      stillAdmitted: (current: EncodedRevision<T>) => boolean): Promise<EncodedWrite> {
      return new Promise(resolve => {
        serializeBrowserDungeonWrite(() => {
          let attempted = false;
          try {
            if (uncertain) return resolve('uncertain');
            const storage = store();
            if (!storage) return resolve('failed');
            const source = slots(storage);
            if (!source || source.checkpoint !== checkpoint) return resolve('stale');
            const next = prepare(source.value);
            const parsed = next === null ? null : decode(next);
            if (next === null || !parsed || parsed.id !== source.value.id ||
                parsed.seed !== source.value.seed || parsed.revision !== source.value.revision + 1 || !Number.isSafeInteger(parsed.revision) ||
                !stillAdmitted(source.value)) return resolve('failed');
            if (storage.getItem(DUNGEON_KEYS.primary) !== source.primary || storage.getItem(DUNGEON_KEYS.backup) !== source.backup ||
                storage.getItem(DUNGEON_BACKUP_CHECKPOINT_KEY) !== null || storage.getItem(DUNGEON_RECENT_BACKUP_KEY) !== null ||
                isDungeonEnded(storage, source.value.id)) return resolve('stale');
            // As with the reviewed legacy writer, verify the single complete new
            // primary before rotating the prior primary into backup.
            attempted = uncertain = true;
            if (!writeAndVerify(storage, DUNGEON_KEYS.primary, next) ||
                storage.getItem(DUNGEON_KEYS.backup) !== source.backup ||
                !writeAndVerify(storage, DUNGEON_KEYS.backup, source.primary) ||
                storage.getItem(DUNGEON_KEYS.primary) !== next ||
                storage.getItem(DUNGEON_BACKUP_CHECKPOINT_KEY) !== null || storage.getItem(DUNGEON_RECENT_BACKUP_KEY) !== null ||
                isDungeonEnded(storage, source.value.id)) return resolve('uncertain');
            uncertain = false;
            lastWritten = next;
            resolve('committed');
          } catch { resolve(attempted ? 'uncertain' : 'failed'); }
        }, () => resolve('failed'), { waitForPrimary: false });
      });
    }

    /** One cold-start primary write, never an import, backup rotation or replacement. */
    function initialize(text: string, stillAdmitted: (initial: EncodedRevision<T>) => boolean): Promise<EncodedStart> {
      if (import.meta.env.DEV !== true) return Promise.resolve('notAdmitted');
      return new Promise(resolve => {
        serializeBrowserDungeonWrite(() => {
          let attempted = false;
          try {
            const storage = provider(), size = storage && isolatedProvisioning.get(storage);
            if (!storage || !size) return resolve('notAdmitted');
            if (uncertain) return resolve('uncertain');
            const initial = decode(text);
            if (!initial || initial.revision !== 0) return resolve('failed');
            if (stillAdmitted(initial) !== true) return resolve('notAdmitted');
            // Only a total-empty owned store is eligible, including auxiliary keys.
            // The predicate and this final check run synchronously under both locks.
            if (size() !== 0) return resolve('occupied');
            attempted = uncertain = true;
            if (!writeAndVerify(storage, DUNGEON_KEYS.primary, text) || size() !== 1) return resolve('uncertain');
            uncertain = false;
            lastWritten = text;
            resolve('committed');
          } catch { resolve(attempted ? 'uncertain' : 'failed'); }
        }, () => resolve('failed'), { waitForPrimary: false });
      });
    }

    return { read, commit, initialize };
  }

  return { inspect, save, replace, remove, end, ended, endReceiptStatus, accountStatus, closeAccount, acknowledgeEndRecord, acknowledge, matchesRankedPrimary,
    clockCheckpoint, tryClockCheckpoint, clearClockCheckpoint, encodedRevisions, lastSavedText: () => lastWritten };
}

// Keep requests from one document in order. A second document must not join the
// same batch of waiting writers: its localStorage replica can still show the old
// primary immediately after the first document releases the Web Lock.
let localWrites = Promise.resolve();
export function serializeBrowserDungeonWrite(
  task: () => void | Promise<void>,
  unavailable: (contended?: boolean) => void,
  options?: { waitForPrimary?: boolean },
) {
  // Only lock acquisition failures mean unavailable; a task that started owns its own errors.
  let started = false;
  const run = () => { started = true; return task(); };
  localWrites = localWrites.then(async () => {
    const locks = navigator.locks;
    if (!locks) { unavailable(); return; }
    await locks.request(DUNGEON_KEYS.primary + ':writer', { ifAvailable: true }, async admission => {
      if (!admission) { unavailable(true); return; }
      if (options?.waitForPrimary === false) {
        await locks.request(DUNGEON_KEYS.primary, { ifAvailable: true }, lock => {
          if (!lock) unavailable(true); else return run();
        });
        return;
      }
      await locks.request(DUNGEON_KEYS.primary, run);
    });
  }).catch(() => { if (!started) unavailable(); });
}
