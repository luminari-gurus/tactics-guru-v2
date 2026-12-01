import { AccountError, type PlayerAccount } from '../accounts/playerAccount';
import { hashJson } from '../domain/contentIdentity';
import type { DungeonState } from '../domain/dungeon';
import { utf8Bytes } from '../domain/dungeonSaveEnvelope';
import { createDungeonStorage, serializeBrowserDungeonWrite } from './dungeonStorage';
import { dungeonReplacementReceiptPrefix, readDungeonReplacement, stageDungeonReplacement } from './dungeonReplacementReceipt';
import { isRankedDungeonAdmission, rankedIdPattern, rankedInputLimits, rankedFloorLimit, rankedReloadLimit,
  type RankedDungeonAdmission, type RankedDungeonInput } from '../domain/rankedDungeonAdmission';

type Retirement = 'abandoned' | 'replaced';
interface Chunk {
  readonly runId: string;
  readonly from: number;
  readonly inputs: readonly RankedDungeonInput[];
}
interface Boundary {
  readonly digest: string;
  readonly through: number;
}
interface Journal {
  readonly admission: RankedDungeonAdmission;
  readonly head: Boundary;
  readonly previous?: Boundary;
  readonly chunks: readonly Chunk[];
  readonly replacement?: string;
  readonly retired?: Retirement;
  readonly retirementAcknowledged?: true;
}

export interface PendingRankedDefeat {
  readonly owner: string;
  readonly head: Boundary;
  readonly inputs: readonly RankedDungeonInput[];
}

function digest(state: DungeonState): string {
  // The independent playtime checkpoint can change without any gameplay input.
  return hashJson(state.stats ? { ...state, stats: { ...state.stats, activeMs: 0 } } : state);
}

function reloadCount(inputs: readonly RankedDungeonInput[]) {
  return inputs.filter(input => input.type === 'reload').length;
}

function cutChunks(chunks: readonly Chunk[], through: number): Chunk[] {
  return chunks.filter(chunk => chunk.from < through)
    .map(chunk => ({ ...chunk, inputs: chunk.inputs.slice(0, through - chunk.from) }));
}

export class RankedDungeonCapture {
  private active?: { key: string; text: string; journal: Journal; pending: RankedDungeonInput[] };
  private flushing?: Promise<void>;
  private notice = '';

  constructor(private readonly account: Pick<PlayerAccount, 'rankedOwner' | 'rankedNamespace' | 'retireRankedDungeon'>, private readonly storage: () => Storage = () => localStorage) {}

  get status() { return this.active ? 'Ranked dungeon. Replay inputs are being saved on this device.' : this.notice; }
  get isActive() { return this.active !== undefined; }

  private ownerPrefix(owner: string) { return `${this.account.rankedNamespace}:ranked:v1:${owner}:`; }
  private key(owner: string, runId: string) { return this.ownerPrefix(owner) + runId; }

  private read(owner: string, runId: string) {
    if (!rankedIdPattern.test(runId)) return;
    const key = this.key(owner, runId);
    const text = this.storage().getItem(key);
    if (!text) return;
    const journal = JSON.parse(text) as Journal;
    if (!isRankedDungeonAdmission(journal.admission, owner) || journal.admission.runId !== runId) return;
    return { key, text, journal };
  }

  /** Initialise the capture before publishing the admitted dungeon to the ordinary save slot. */
  begin(admission: RankedDungeonAdmission, initial: DungeonState) {
    if (admission.playerId !== this.account.rankedOwner || admission.runId !== initial.id
      || admission.seed !== initial.seed || admission.ruleset.encounterPolicy !== initial.encounterPolicy) return false;
    try {
      const storage = this.storage();
      const key = this.key(admission.playerId, admission.runId);
      const existing = this.read(admission.playerId, admission.runId);
      const head = { digest: digest(initial), through: 0 };
      if (existing && (existing.journal.retired || existing.journal.head.digest !== head.digest
        || existing.journal.head.through !== 0)) return false;
      if (!existing) storage.setItem(key, JSON.stringify({ admission, head, chunks: [] } satisfies Journal));
      return true;
    } catch { return false; }
  }

  /** A backup or divergent save is a local branch. Only the exact primary can resume the capture. */
  attach(state: DungeonState, backup = false, recordReload = true) {
    this.active = undefined;
    this.notice = '';
    const owner = this.account.rankedOwner;
    if (!owner) return;
    try {
      const saved = this.read(owner, state.id);
      if (!saved || saved.journal.retired || saved.journal.admission.seed !== state.seed
        || saved.journal.admission.ruleset.encounterPolicy !== state.encounterPolicy) return;
      const current = digest(state);
      const { head, previous, chunks } = saved.journal;
      if (backup || (head.digest !== current && previous?.digest !== current)) {
        this.notice = 'This save has diverged from the ranked replay. Play continues locally.';
        return;
      }
      const journal = head.digest === current ? saved.journal
        : { ...saved.journal, head: previous!, previous: undefined, chunks: cutChunks(chunks, previous!.through) };
      this.active = { ...saved, journal, pending: [] };
      const commandCount = state.activeBattle?.commandCount;
      if (recordReload && commandCount && state.phase === 'battle') {
        const last = journal.chunks.at(-1)?.inputs.at(-1);
        if (last?.type !== 'reload' || last.atCommand !== commandCount) this.record({ type: 'reload', atCommand: commandCount });
      }
      return this.active;
    } catch { this.notice = 'Ranked replay storage is unavailable. Play continues locally.'; }
  }

  pendingDefeat(): PendingRankedDefeat | undefined {
    const active = this.active;
    if (active) return {
      owner: active.journal.admission.playerId, head: active.journal.head, inputs: [...active.pending],
    };
  }

  recoverDefeat(previous: DungeonState, terminal: DungeonState, pending?: PendingRankedDefeat) {
    if (this.attach(terminal) || !pending) return;
    const active = this.attach(previous, false, false);
    if (active && pending.owner === active.journal.admission.playerId &&
        pending.head?.digest === active.journal.head.digest && pending.head.through === active.journal.head.through &&
        Array.isArray(pending.inputs)) {
      active.pending.push(...pending.inputs);
    } else {
      this.active = undefined;
      this.notice = 'The ranked replay could not be recovered. The result is saved locally.';
    }
  }

  record(input: RankedDungeonInput) {
    this.active?.pending.push(input);
  }

  rewindPending() { this.active?.pending.pop(); }

  /** Write a recoverable journal before the primary. The previous boundary handles an interrupted save. */
  save(state: DungeonState, write: () => boolean): 'saved' | 'saveFailed' | 'captureFailed' {
    const active = this.active;
    if (!active) return write() ? 'saved' : 'saveFailed';
    try {
      if (this.account.rankedOwner !== active.journal.admission.playerId || this.storage().getItem(active.key) !== active.text)
        return 'captureFailed';
      const { journal, pending } = active;
      const nextDigest = digest(state);
      if (!pending.length && nextDigest === journal.head.digest) return write() ? 'saved' : 'saveFailed';
      const exceededFloors = state.floors.length > rankedFloorLimit;
      const exceededReloads = pending.some(input => input.type === 'reload') &&
        journal.chunks.reduce((count, chunk) => count + reloadCount(chunk.inputs), reloadCount(pending)) > rankedReloadLimit;
      if (exceededFloors || exceededReloads) {
        // Stage the local-only transition under the same lock as the gameplay save.
        // A refused gameplay write keeps the current attempt eligible.
        const storage = this.storage();
        storage.setItem(active.key, JSON.stringify({ ...journal, retired: 'abandoned' }));
        if (!write()) {
          storage.setItem(active.key, active.text);
          return 'saveFailed';
        }
        this.active = undefined;
        this.notice = `Ranked replay reached the ${exceededFloors ? 'floor' : 'reload'} limit. Play continues locally.`;
        void this.flushRetirements();
        return 'saved';
      }
      const through = journal.head.through + pending.length;
      if (through > rankedInputLimits.inputs) return 'captureFailed';
      const chunks = journal.chunks.slice();
      const last = chunks.at(-1);
      let rest = pending;
      if (last && last.inputs.length < rankedInputLimits.chunk) {
        const missing = rankedInputLimits.chunk - last.inputs.length;
        chunks[chunks.length - 1] = { ...last, inputs: [...last.inputs, ...pending.slice(0, missing)] };
        rest = pending.slice(missing);
      }
      for (let offset = 0; offset < rest.length; offset += rankedInputLimits.chunk) chunks.push({
        runId: state.id, from: through - rest.length + offset, inputs: rest.slice(offset, offset + rankedInputLimits.chunk),
      });
      const staged: Journal = { ...journal, head: { digest: nextDigest, through }, previous: journal.head, chunks };
      const text = JSON.stringify(staged);
      if (utf8Bytes(text) > rankedInputLimits.bytes) return 'captureFailed';
      this.storage().setItem(active.key, text);
      active.text = text;
      if (!write()) return 'saveFailed';
      active.journal = staged;
      active.pending = [];
      // The staged record still recovers correctly if the final cleanup cannot run.
      const committed = { ...staged, previous: undefined };
      try {
        const committedText = JSON.stringify(committed);
        this.storage().setItem(active.key, committedText);
        active.text = committedText;
        active.journal = committed;
      } catch { /* Primary and journal already agree. */ }
      return 'saved';
    } catch { return 'captureFailed'; }
  }

  owns(state: DungeonState) {
    const owner = this.account.rankedOwner;
    if (!owner) return false;
    try {
      const saved = this.read(owner, state.id);
      return !!saved && !saved.journal.retired && saved.journal.admission.seed === state.seed;
    } catch { return false; }
  }

  stageReplacement(state: DungeonState, replacement: string) {
    const owner = this.account.rankedOwner;
    if (!owner) return true;
    try {
      const saved = this.read(owner, state.id);
      if (!saved || saved.journal.retired || saved.journal.admission.seed !== state.seed) return true;
      return stageDungeonReplacement(this.storage(), replacement, saved.key);
    } catch { return false; }
  }

  /** Owners alone can retire their capture. Keep the retirement durable until the API acknowledges it. */
  retire(state: DungeonState, status: Retirement) {
    const owner = this.account.rankedOwner;
    if (!owner) return false;
    try {
      const saved = this.read(owner, state.id);
      if (!saved || saved.journal.admission.seed !== state.seed) return false;
      if (!saved.journal.retired) this.storage().setItem(saved.key, JSON.stringify({ ...saved.journal, retired: status }));
      if (this.active?.key === saved.key) this.active = undefined;
      void this.flushRetirements();
      return true;
    } catch { return false; }
  }

  flushRetirements() {
    if (this.flushing) return this.flushing;
    const owner = this.account.rankedOwner;
    if (!owner) return Promise.resolve();
    const collect = () => {
      const storage = this.storage();
      const prefix = this.ownerPrefix(owner);
      const pending: { key: string; text: string; journal: Journal; status: Retirement }[] = [];
      if (this.account.rankedOwner !== owner) return pending;
      let primaryId: string | null | undefined;
      const currentPrimaryId = () => {
        if (primaryId === undefined) {
          const primary = createDungeonStorage(this.storage).inspect().primary;
          primaryId = primary.status === 'valid' ? primary.state.id : null;
        }
        return primaryId;
      };
      const keys = Object.keys(storage);
      for (const key of keys) {
        if (!key.startsWith(dungeonReplacementReceiptPrefix)) continue;
        const receipt = readDungeonReplacement(storage, key);
        if (!receipt?.journalKey.startsWith(prefix)) continue;
        const saved = this.read(owner, receipt.journalKey.slice(prefix.length));
        if (!saved) continue;
        if (!saved.journal.retired) {
          if (!receipt.published && currentPrimaryId() !== key.slice(dungeonReplacementReceiptPrefix.length)) continue;
          storage.setItem(saved.key, JSON.stringify({ ...saved.journal, retired: 'replaced' }));
        }
        storage.removeItem(key);
      }
      for (const key of keys) {
        if (!key.startsWith(prefix)) continue;
        const saved = this.read(owner, key.slice(prefix.length));
        if (!saved || saved.journal.retirementAcknowledged) continue;
        // A journal from a previous build may still have a pending replacement.
        const { retired, replacement } = saved.journal;
        const status = retired ?? (replacement && currentPrimaryId() === replacement ? 'replaced' : undefined);
        if (!status) continue;
        const retirement = retired ? saved.text : JSON.stringify({ ...saved.journal, retired: status });
        if (!retired) storage.setItem(key, retirement);
        pending.push({ key, text: retirement, journal: saved.journal, status });
      }
      return pending;
    };
    const drain = async () => {
      // Reconcile receipts under the same lock as the primary and replay journal.
      // Network acknowledgements can wait without holding the gameplay save lock.
      const pending = !globalThis.navigator?.locks ? collect() : await new Promise<ReturnType<typeof collect>>(resolve => {
        serializeBrowserDungeonWrite(() => resolve(collect()), () => resolve([]));
      });
      const storage = this.storage();
      for (const { key, text, journal, status } of pending) {
        if (this.account.rankedOwner !== owner) return;
        try {
          await this.account.retireRankedDungeon(owner, journal.admission.runId, status);
        } catch (error) {
          if (!(error instanceof AccountError) || !['attemptClosed', 'notFound'].includes(error.code)) return;
        }
        if (storage.getItem(key) === text) storage.setItem(key, JSON.stringify({ ...journal, retired: status, retirementAcknowledged: true }));
      }
    };
    this.flushing = drain().catch(() => {}).finally(() => { this.flushing = undefined; });
    return this.flushing;
  }
}
