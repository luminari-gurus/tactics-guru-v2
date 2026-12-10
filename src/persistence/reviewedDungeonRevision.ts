import type { DungeonState } from '../domain/dungeon';
import { sameDungeonSlot, serializeBrowserDungeonWrite, type createDungeonStorage,
  type DungeonInspection, type ReviewedDungeonSlot } from './dungeonStorage';

type SnapshotWriter = Pick<ReturnType<typeof createDungeonStorage>, 'inspect' | 'save'>;
interface LocalRevision {
  /** Synchronous, side-effect-free projection from the validated enclosing save and current ranked authority. */
  admit(current: DungeonState): 'local-opt-in' | 'legacy' | 'ranked' | 'unavailable';
  /** Compute a proposal without mutating the input, storage, or re-entering the serializer. */
  prepare(current: DungeonState): DungeonState | null;
}
type ReviewedWriteOutcome = 'committed' | 'stale' | 'notAdmitted' | 'invalidNext' | 'contended' |
  'unavailable' | 'recoveryRequired' | 'uncertain';

function reviewStamp(slot: DungeonInspection['primary']): ReviewedDungeonSlot {
  const { status, text } = slot;
  return status === 'valid' ? { status, text, checkpoint: slot.checkpoint } : { status, text };
}

/**
 * Enabling seam for an eventual opt-in codec. Recheck the exact reviewed
 * primary AND backup under the existing writer locks, then use the existing
 * save path (including backup/readback). This does not admit or convert a
 * save format. The caller must supply independent opt-in/ranked/option
 * admission in the synchronous, non-reentrant transition callbacks; DungeonState
 * alone cannot distinguish a local game from an admitted ranked game.
 *
 * No retry here: after an attempted save, a failure other than changed can
 * leave durable state uncertain. The owner must inspect before trying again.
 */
export function commitReviewedDungeonRevision(
  storage: SnapshotWriter,
  reviewed: DungeonInspection,
  transition: LocalRevision,
): Promise<ReviewedWriteOutcome> {
  const primary = reviewStamp(reviewed.primary), backup = reviewStamp(reviewed.backup);
  return new Promise(resolve => {
    const underLock = () => {
      let next: DungeonState;
      let current: DungeonInspection;
      try {
        current = storage.inspect();
        if (current.primary.status === 'unavailable' || current.backup.status === 'unavailable') return resolve('unavailable');
        if (!sameDungeonSlot(current.primary, primary) || !sameDungeonSlot(current.backup, backup)) return resolve('stale');
        if (current.primary.status === 'invalid' || current.backup.status === 'invalid') return resolve('recoveryRequired');
        if (current.primary.status !== 'valid') return resolve('notAdmitted');
        const { state } = current.primary;
        const { id, seed, revision, depth, encounterPolicy, phase } = state;
        if ((phase !== 'ready' && phase !== 'reward') || state.activeBattle !== null) return resolve('notAdmitted');
        if (transition.admit(state) !== 'local-opt-in') return resolve('notAdmitted');
        const proposal = transition.prepare(state);
        if (!proposal) return resolve('notAdmitted');
        if (revision === Number.MAX_SAFE_INTEGER || proposal.id !== id || proposal.seed !== seed ||
            proposal.revision !== revision + 1 || proposal.depth !== depth || proposal.encounterPolicy !== encounterPolicy ||
            proposal.phase !== phase || proposal.activeBattle !== null) return resolve('invalidNext');
        // The proposed revision cannot carry forward a stale admission decision.
        if (transition.admit(state) !== 'local-opt-in') return resolve('notAdmitted');
        next = proposal;
      } catch { return resolve('unavailable'); }

      try {
        // Readback and backup handling stay inside the existing authority.
        const wrote = storage.save(next, primary.text, current.backup);
        resolve(wrote.ok ? 'committed' : wrote.reason === 'changed' ? 'stale' : 'uncertain');
      } catch { resolve('uncertain'); }
    };
    try { serializeBrowserDungeonWrite(underLock, contended => resolve(contended ? 'contended' : 'unavailable')); }
    catch { resolve('unavailable'); }
  });
}
