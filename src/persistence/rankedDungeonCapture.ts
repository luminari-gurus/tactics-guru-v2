import { issuedGear, type ProfileOpening } from '../domain/shopBalance';
import { rankedShopVisit, reconcileShopFinish } from './rankedShopClient';
import { productionFeatBoard, rankedShopRuleset } from '../domain/rankedDungeonVersions';
import type { issuedFinishOutbox, replayIssuedFeatJournal } from './issuedFeatJournal';
import type { RunStorageAccess } from './runStorage';
import type { issuedRankedDungeonFeats } from '../domain/rankedDungeonFeatPolicy';
import { AccountError, type PlayerAccount } from '../accounts/playerAccount';
import { hashCanonical, hashJson } from '../domain/contentIdentity';
import { rankedFinishRejections } from '../domain/rankedDungeonFinish';
import { freezeRankedFinish, rankedFinishEvidenceAge, rankedFinishMessage, type CapturedInput, type LocalRankedFinish } from './rankedFinishOutbox';
import type { DungeonState } from '../domain/dungeon';
import { matchesRankedRuleset } from '../domain/rankedDungeon';
import { utf8Bytes } from '../domain/dungeonSaveEnvelope';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from './dungeonStorage';
import { isDungeonEnded } from './dungeonEndReceipt';
import { dungeonReplacementReceiptPrefix, readDungeonReplacement, stageDungeonReplacement } from './dungeonReplacementReceipt';
import { capturedAdmission, isCapturedDungeonAdmission, isPlayableDungeonAdmission, isRankedDungeonAdmission, rankedIdPattern, rankedInputLimits, rankedFloorLimit, rankedReloadLimit,
  type RankedDungeonAdmission, type RankedDungeonInput } from '../domain/rankedDungeonAdmission';
import { isDenseArray, isPlainRecord } from '../domain/validation';

type Retirement = 'abandoned' | 'replaced';
interface Chunk {
  readonly runId: string;
  readonly from: number;
  readonly inputs: readonly CapturedInput[];
}
interface Boundary {
  readonly digest: string;
  readonly through: number;
}
interface Journal {
  readonly admission: RankedDungeonAdmission;
  readonly head: Boundary;
  readonly previous?: Boundary;
  // Local review only. The primary revision commits this staged choice.
  readonly localFeat?: { revision: number; digest: string; candidateId: string };
  readonly chunks: readonly Chunk[];
  readonly finish?: LocalRankedFinish;
  readonly replacement?: string;
  readonly retired?: Retirement;
  readonly retirementAcknowledged?: true;
}

interface DefeatEvidence {
  readonly source: string;
  readonly head: Boundary;
  readonly finish: LocalRankedFinish;
}

export function rankedOwnerPrefix(namespace: string, owner: string) {
  return `${namespace}:ranked:v1:${owner}:`;
}

// Outside the legacy outbox scan. A staged journal alone is never a commit.
export const issuedCommitKey = (key: string) => 'issued-defeat:v1:' + key;

export function digest(state: DungeonState): string {
  // The independent playtime checkpoint can change without any gameplay input.
  return hashJson(state.stats ? { ...state, stats: { ...state.stats, activeMs: 0 } } : state);
}

// Check the local cursor only. Canonical input verification belongs to replay.
function matchesIssuedHead(journal: Journal, state: DungeonState) {
  if (journal.retired !== undefined || journal.finish !== undefined || journal.replacement !== undefined ||
      journal.retirementAcknowledged !== undefined || !isDenseArray(journal.chunks, rankedInputLimits.inputs)) return false;
  let through = 0;
  for (const chunk of journal.chunks) {
    if (!isPlainRecord(chunk) || chunk.runId !== state.id || chunk.from !== through ||
        !isDenseArray(chunk.inputs, rankedInputLimits.chunk) || !chunk.inputs.length) return false;
    // Canonical feat inputs require seeded replay, never local review.
    if (chunk.inputs.some((input: unknown) => isPlainRecord(input) && input.type === 'feat')) return false;
    through += chunk.inputs.length;
  }
  return through <= rankedInputLimits.inputs && journal.head?.through === through && journal.head.digest === digest(state);
}

function reloadCount(inputs: readonly CapturedInput[]) {
  return inputs.filter(input => input.type === 'reload').length;
}

function exceededReplayLimit(state: DungeonState, journal: Journal, pending: readonly CapturedInput[]) {
  if (state.floors.length > rankedFloorLimit) return 'floor';
  if (pending.some(input => input.type === 'reload') &&
    journal.chunks.reduce((count, chunk) => count + reloadCount(chunk.inputs), reloadCount(pending)) > rankedReloadLimit) return 'reload';
}

function cutChunks(chunks: readonly Chunk[], through: number): Chunk[] {
  return chunks.filter(chunk => chunk.from < through)
    .map(chunk => ({ ...chunk, inputs: chunk.inputs.slice(0, through - chunk.from) }));
}

export class RankedDungeonCapture {
  private active?: { key: string; text: string; journal: Journal; pending: CapturedInput[]; defeat?: DefeatEvidence };
  private stash?: { key: string; digest: string; opening: ProfileOpening };
  private flushing?: Promise<void>;
  private retirementRetry?: ReturnType<typeof setTimeout>;
  private publishing?: Promise<void>;
  private notice = '';

  constructor(private readonly account: Pick<PlayerAccount, 'rankedOwner' | 'rankedNamespace' | 'retireRankedDungeon' | 'rankedDungeonFinish' | 'canConnect'> & { readonly expiredRankedOwner?: string; rankedShop?: PlayerAccount['rankedShop'] }, private readonly storage: () => Storage = () => localStorage) {}

  get status() { return this.active ? 'Ranked dungeon. Replay inputs are being saved on this device.' : this.notice; }
  get hasShop() {
    const issued = this.active?.journal.admission;
    return issued !== undefined && !!rankedShopRuleset(issued.rulesetId) && issued.playerId === this.account.rankedOwner &&
      !!this.account.rankedShop && Date.now() < issued.ruleset.finishBy;
  }

  profileStash(state: DungeonState) {
    const active = this.active, admission = active?.journal.admission;
    const opening = admission?.shopOpening;
    if (!active || !admission || !opening || !('gear' in opening) || !this.hasShop ||
        state.profileStash !== admission.rulesetId || state.id !== admission.runId) return;
    if (!opening.gearRef) return opening;
    if (this.stash?.key === active.key && this.stash.digest === opening.gearRef) return this.stash.opening;
  }

  /** Restore the original issue-time gear, never a later profile balance. */
  async loadIssuedGear(state: DungeonState) {
    const active = this.active, admission = active?.journal.admission, opening = admission?.shopOpening;
    if (!active || !admission || !opening || !('gear' in opening) || !opening.gearRef || !this.hasShop ||
        this.profileStash(state) || state.id !== admission.runId || state.profileStash !== admission.rulesetId) return false;
    try {
      const data = await this.account.rankedShop?.(admission.playerId, admission.runId);
      if (active !== this.active || !this.hasShop || !isPlainRecord(data) ||
          !isRankedDungeonAdmission(data.admission, admission.playerId) ||
          hashJson(capturedAdmission(data.admission)) !== hashJson(admission)) return false;
      const full = data.admission.shopOpening;
      if (!full || !('gear' in full)) return false;
      this.stash = { key: active.key, digest: opening.gearRef, opening: full };
      return true;
    } catch { return false; }
  }

  canBorrow(state: DungeonState, gear: unknown) {
    const active = this.active;
    try {
      return !!active && !active.pending.length && matchesIssuedHead(active.journal, state) &&
        this.storage().getItem(active.key) === active.text && issuedGear(this.profileStash(state), gear);
    } catch { return false; }
  }

  shopVisit(state: DungeonState, current: () => boolean) {
    const active = this.active, request = this.account.rankedShop?.bind(this.account);
    if (!active || !request || !this.hasShop || active.pending.length) return null;
    const { journal, text, key } = active;
    const owns = () => this.hasShop && current() && this.active === active && active.text === text &&
      active.pending.length === 0 && this.storage().getItem(key) === text;
    if (!owns() || !matchesIssuedHead(journal, state)) return null;
    return rankedShopVisit(journal.admission, journal.chunks.flatMap(chunk => chunk.inputs), request, owns);
  }

  canChooseFeat(state: DungeonState) {
    const active = this.active;
    if (!active) return false;
    const { admission, head } = active.journal;
    const now = Date.now();
    try {
      return admission.rulesetId === productionFeatBoard.id && admission.playerId === this.account.rankedOwner &&
        admission.createdAt <= now && now < admission.ruleset.finishBy &&
        head.digest === digest(state) && this.storage().getItem(active.key) === active.text;
    } catch { return false; }
  }
  get isActive() { return this.active !== undefined; }

  // Local choices never enter the canonical replay cursor.
  // No production caller installs this resolver. Never feed these journals to v1.
  private resolveFeats?: typeof issuedRankedDungeonFeats;
  private replayFeats?: typeof replayIssuedFeatJournal;
  // Continue can queue a recovered clock sample before a staged defeat has
  // been repaired. Keep its journal key even when no playable review exists.
  private issuedClockJournal?: { runId: string; prefix: string; key?: string };
  private featBoundary?: {
    canonical?: {
      storage: Storage;
      clockSaved: () => void;
      matchesPrimary: (access: RunStorageAccess) => boolean;
      replay: NonNullable<ReturnType<typeof replayIssuedFeatJournal>>;
    };
    owner: string; key: string; text: string; digest: string;
  };

  admitIssuedFeatsTestOnly(resolve: typeof issuedRankedDungeonFeats, replay?: typeof replayIssuedFeatJournal) {
    if (import.meta.env.DEV === true) {
      this.resolveFeats = resolve;
      this.replayFeats = replay;
      this.featBoundary = undefined;
    }
  }

  issuedFeatPolicy(state: DungeonState) {
    const boundary = this.featBoundary;
    if (!boundary || !this.resolveFeats || boundary.owner !== this.account.rankedOwner ||
        state.phase === 'defeat' || boundary.key !== this.key(boundary.owner, state.id)) return null;
    try {
      const storage = this.storage();
      if (storage.getItem(issuedCommitKey(boundary.key)) !== null || (boundary.canonical && !boundary.canonical.matchesPrimary(storage)) ||
          isDungeonEnded(storage, state.id) || storage.getItem(boundary.key) !== boundary.text ||
          digest(state) !== boundary.digest) return null;
      return this.resolveFeats(JSON.parse(boundary.text).admission, boundary.owner, Date.now())?.policy ?? null;
    } catch { return null; }
  }

  issuedCandidates(state: DungeonState): readonly string[] {
    const pick = this.reviewIssuedFeat(state)?.pick;
    return pick ? [...(this.featBoundary?.canonical?.replay.candidateIds ?? [pick.candidateId])] : [];
  }
  issuedFighterOffer(state: DungeonState) {
    const review = this.reviewIssuedFeat(state);
    return review && structuredClone(this.featBoundary?.canonical?.replay.fighterOffer ?? review.offer);
  }
  issuedRangerOffer(state: DungeonState) {
    if (!this.reviewIssuedFeat(state)) return null;
    return structuredClone(this.featBoundary?.canonical?.replay.rangerOffer ?? null);
  }
  issuedMageOffer(state: DungeonState) {
    if (!this.reviewIssuedFeat(state)) return null;
    return structuredClone(this.featBoundary?.canonical?.replay.mageOffer ?? null);
  }

  reviewIssuedFeat(state: DungeonState) {
    const policy = this.issuedFeatPolicy(state);
    if (!policy || state.phase !== 'ready' || state.activeBattle !== null) return null;
    const boundary = this.featBoundary;
    if (!boundary) return null;
    if (boundary.canonical) return structuredClone(boundary.canonical.replay.review);
    const journal: Journal = JSON.parse(boundary.text);
    const fighter = state.party.find(hero => hero.heroId === 'fighter');
    if (!fighter) return null;
    const staged = journal.localFeat;
    if (staged === undefined && journal.head.digest === boundary.digest) return policy.fighter(fighter.xp);
    if (!staged || staged.revision !== state.revision || staged.digest !== boundary.digest ||
        typeof staged.candidateId !== 'string') return null;
    return policy.fighter(fighter.xp, staged.candidateId);
  }

  // The replay digest excludes only activeMs. Keep the original review and
  // advance its exact primary bytes only after the guarded save verifies.
  prepareIssuedClock(state: DungeonState, primary: string | null | undefined) {
    const boundary = this.featBoundary;
    const canonical = boundary?.canonical;
    if (!canonical || !this.issuedFeatPolicy(state)) {
      const journal = this.issuedClockJournal;
      if (!journal || journal.runId !== state.id || !primary) return;
      // A lost stage acknowledgement invalidates the review. Never fall
      // through to an unguarded clock write over the exact recovery source.
      const guard = (access: RunStorageAccess) => {
        const protectsSource = (key: string) => {
          const text = access.getItem(key);
          if (!text) return false;
          const staged = JSON.parse(text);
          if (!staged?.finish || staged.source !== primary) return false;
          if (key === journal.key) return true;
          return staged.admission?.runId === state.id && typeof staged.admission.playerId === 'string' &&
            key === journal.prefix + staged.admission.playerId + ':' + state.id;
        };
        if (journal.key && protectsSource(journal.key)) return false;
        // A fresh Continue after sign-out or an account switch can still
        // target the shared primary. Like canEnd, only veto replacement;
        // never expose a review or grant recovery from another owner's key.
        const suffix = ':' + state.id;
        return !Object.keys(access).some(key => key !== journal.key && key.startsWith(journal.prefix) &&
          key.endsWith(suffix) && protectsSource(key));
      };
      return { guard };
    }
    const guard = (access: RunStorageAccess) =>
      access === canonical.storage && this.storage() === access && this.featBoundary === boundary &&
      boundary.owner === this.account.rankedOwner && boundary.key === this.key(boundary.owner, state.id) &&
      access.getItem(issuedCommitKey(boundary.key)) === null && access.getItem(boundary.key) === boundary.text && !isDungeonEnded(access, state.id) &&
      !!this.resolveFeats?.(JSON.parse(boundary.text).admission, boundary.owner, Date.now());
    return { guard, commit: canonical.clockSaved };
  }

  stageIssuedFeat(state: DungeonState, candidateId: string) {
    const boundary = this.featBoundary;
    const offer = this.issuedFighterOffer(state);
    if (!boundary || (!offer?.options.some(option => option.id === candidateId) &&
        !this.issuedMageOffer(state)?.options.some(option => option.id === candidateId) &&
        !this.issuedRangerOffer(state)?.options.some(option => option.id === candidateId)) ||
        !Number.isSafeInteger(state.revision + 1)) return null;
    const next = { ...state, revision: state.revision + 1 };
    const localFeat = { revision: next.revision, digest: digest(next), candidateId };
    const original = boundary.text;
    const { canonical } = boundary;
    const text = canonical ? canonical.replay.appendChoice(Date.now(), candidateId) : JSON.stringify({ ...JSON.parse(original), localFeat });
    return this.stageIssuedPair(boundary, next, text);
  }

  stageIssuedEncounter(state: DungeonState, next: DungeonState, inputs: readonly RankedDungeonInput[]) {
    const boundary = this.featBoundary;
    if (!boundary?.canonical || !this.reviewIssuedFeat(state)?.pick) return null;
    const verified = boundary.canonical.replay.appendEncounter(Date.now(), inputs, digest(next));
    if (!verified?.state.stats || !state.stats || !this.issuedFeatPolicy(state)) return null;
    // Publish replay output, preserving only the independent local clock.
    const timed = { ...verified.state, stats: { ...verified.state.stats, activeMs: state.stats.activeMs } };
    return this.stageIssuedPair(boundary, timed, verified.text);
  }

  private stageIssuedPair(boundary: NonNullable<RankedDungeonCapture['featBoundary']>, next: DungeonState, text: string | null) {
    const { canonical, text: original } = boundary;
    if (!text || utf8Bytes(text) > rankedInputLimits.bytes) return null;
    try {
      const storage = this.storage();
      if (canonical && (storage.getItem(boundary.key) !== original || !canonical.matchesPrimary(storage))) return null;
      const commitKey = issuedCommitKey(boundary.key);
      if (storage.getItem(commitKey) !== null) return null;
      if (canonical && next.phase === 'defeat') {
        const source = storage.getItem(DUNGEON_KEYS.primary);
        if (!source || !canonical.matchesPrimary(storage)) return null;
        text = JSON.stringify({ ...JSON.parse(text), source });
        if (utf8Bytes(text) > rankedInputLimits.bytes) return null;
      }
      storage.setItem(boundary.key, text);
      if (storage.getItem(boundary.key) !== text) return null;
      if (!canonical) boundary.text = text;
      const guard = canonical && ((access: RunStorageAccess) =>
        access === storage && this.storage() === storage && this.featBoundary === boundary &&
        boundary.owner === this.account.rankedOwner && boundary.key === this.key(boundary.owner, next.id) &&
        storage.getItem(commitKey) === null && storage.getItem(boundary.key) === text && !isDungeonEnded(storage, next.id) &&
        !!this.resolveFeats?.(JSON.parse(original).admission, boundary.owner, Date.now()));
      return {
        next, guard,
        commitDefeat: (primary: string | null | undefined) => {
          try {
            if (!text || !primary || !guard?.(storage) || storage.getItem(DUNGEON_KEYS.primary) !== primary) return false;
            storage.setItem(commitKey, text);
            return storage.getItem(commitKey) === text && storage.getItem(boundary.key) === text &&
              this.storage() === storage && this.account.rankedOwner === boundary.owner && !isDungeonEnded(storage, next.id);
          } catch { return false; }
        },
        // Only the writer that observed the failed primary write can undo
        // its own stage. A later Continue cannot infer that from an old save.
        rollback: (primary: string | null | undefined) => {
          try {
            // A replacement provider may show the old primary even after our write landed.
            if (canonical && (storage !== this.storage() || storage.getItem(DUNGEON_KEYS.primary) !== primary)) return;
            if (storage.getItem(commitKey) !== null || storage.getItem(boundary.key) !== text) return;
            storage.setItem(boundary.key, original);
            if (storage.getItem(boundary.key) === original) boundary.text = original;
          } catch { /* An unresolved stage keeps the old primary ineligible. */ }
        },
      };
    } catch { return null; }
  }

  private get captureOwner() { return this.account.rankedOwner ?? this.account.expiredRankedOwner; }

  accountChanged() {
    if (this.active?.journal.admission.playerId !== this.account.rankedOwner) this.stash = undefined;
    if (this.featBoundary?.owner !== this.account.rankedOwner) this.featBoundary = undefined;
    if (this.active && this.active.journal.admission.playerId !== this.captureOwner) this.active = undefined;
    this.notice = '';
  }

  private ownerPrefix(owner: string) { return rankedOwnerPrefix(this.account.rankedNamespace, owner); }
  private key(owner: string, runId: string) { return this.ownerPrefix(owner) + runId; }

  private readJournal(owner: string, runId: string, skipMalformed = false, storage = this.storage()) {
    if (!rankedIdPattern.test(runId)) return;
    const key = this.key(owner, runId);
    const text = storage.getItem(key);
    if (!text) return;
    let journal: Journal;
    try {
      journal = JSON.parse(text) as Journal;
      if (journal === null) throw new SyntaxError('Invalid ranked journal');
    } catch (error) {
      if (skipMalformed && error instanceof SyntaxError) return;
      throw error;
    }
    return { key, text, journal };
  }

  private read(owner: string, runId: string, skipMalformed = false) {
    const saved = this.readJournal(owner, runId, skipMalformed);
    if (saved && isCapturedDungeonAdmission(saved.journal.admission, owner) && saved.journal.admission.runId === runId)
      return saved;
  }

  /** Initialise the capture before publishing the admitted dungeon to the ordinary save slot. */
  begin(admission: RankedDungeonAdmission, initial: DungeonState) {
    const owner = this.account.rankedOwner;
    if (!owner || !isPlayableDungeonAdmission(admission, owner) || admission.runId !== initial.id
      || admission.seed !== initial.seed || !matchesRankedRuleset(initial, admission.ruleset)) return false;
    try {
      const storage = this.storage();
      if (isDungeonEnded(storage, initial.id)) return false;
      const key = this.key(admission.playerId, admission.runId);
      const existing = this.read(admission.playerId, admission.runId);
      const head = { digest: digest(initial), through: 0 };
      if (existing && (existing.journal.retired || existing.journal.finish || existing.journal.head.digest !== head.digest
        || existing.journal.head.through !== 0)) return false;
      const captured = capturedAdmission(admission);
      if (existing && hashJson(existing.journal.admission) !== hashJson(captured)) return false;
      if (!existing) storage.setItem(key, JSON.stringify({ admission: captured, head, chunks: [] } satisfies Journal));
      const opening = admission.shopOpening, saved = captured.shopOpening;
      this.stash = opening && 'gear' in opening && saved && 'gear' in saved && saved.gearRef
        ? { key, digest: saved.gearRef, opening } : undefined;
      return true;
    } catch { return false; }
  }

  /** A backup or divergent save is a local branch. Only the exact primary can resume the capture. */
  attach(state: DungeonState, backup = false, recordReload = true, primary?: {
    matches: (access: RunStorageAccess) => boolean;
    clockSaved: () => void;
  }) {
    this.active = undefined;
    this.featBoundary = undefined;
    this.issuedClockJournal = undefined;
    this.notice = '';
    const owner = this.captureOwner;
    try {
      // Establish protection before storage reads. An expired identity can
      // locate the checkpoint, but only rankedOwner can authorize play.
      if (this.replayFeats && primary && !backup && state.phase !== 'defeat' && rankedIdPattern.test(state.id))
        this.issuedClockJournal = { runId: state.id, prefix: this.account.rankedNamespace + ':ranked:v1:',
          key: owner ? this.key(owner, state.id) : undefined };
      if (!owner) return;
      const storage = this.storage();
      if (isDungeonEnded(storage, state.id)) return;
      const saved = this.readJournal(owner, state.id, false, storage);
      if (!saved) return;
      const { admission } = saved.journal;
      if (!isCapturedDungeonAdmission(admission, owner)) {
        if (!this.resolveFeats || backup || owner !== this.account.rankedOwner || state.phase === 'defeat') return;
        const issued = this.resolveFeats(admission, owner, Date.now());
        if (this.replayFeats) {
          // Never fall back to a local XP offer on an interrupted or divergent pair.
          if (!issued || !primary) return;
          const matchesPrimary = (access: RunStorageAccess) => access === storage && primary.matches(storage);
          if (!matchesPrimary(this.storage())) return;
          const replay = this.replayFeats(saved.text, owner, Date.now());
          if (replay && digest(replay.state) === digest(state) && matchesPrimary(this.storage()) &&
              storage.getItem(saved.key) === saved.text)
            this.featBoundary = { owner, key: saved.key, text: saved.text, digest: digest(state),
              canonical: { storage, matchesPrimary, clockSaved: primary.clockSaved, replay } };
          return;
        }
        // A restored backup and an interrupted stage can share the old digest.
        // With a choice recorded, admit only its exact revision-only successor.
        const staged = saved.journal.localFeat;
        if (staged !== undefined && (staged?.revision !== state.revision || staged.digest !== digest(state))) return;
        const base = staged ? { ...state, revision: state.revision - 1 } : state;
        if (issued && issued.runId === state.id && issued.seed === state.seed && issued.encounterPolicy === state.encounterPolicy &&
            matchesIssuedHead(saved.journal, base))
          this.featBoundary = { owner, key: saved.key, text: saved.text, digest: digest(state) };
        return;
      }
      if (admission.runId !== state.id || saved.journal.retired || saved.journal.admission.seed !== state.seed
        || !matchesRankedRuleset(state, admission.ruleset)) return;
      const current = digest(state);
      if (saved.journal.finish) {
        if (owner !== this.account.rankedOwner) return;
        this.notice = state.phase === 'defeat' && saved.journal.head.digest === current ? rankedFinishMessage(saved.journal.finish)
          : 'This ranked attempt already ended. Play continues locally.';
        return;
      }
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

  recoverDefeat(previous: DungeonState, terminal: DungeonState, backup: boolean, pending: unknown) {
    if (this.restoreDefeatEvidence(terminal, pending) || this.attach(terminal, backup)) return;
    // Admission-only builds stored the unsaved input tail in the reload marker.
    if (backup || !isPlainRecord(pending) || !isPlainRecord(pending.head)
      || !isDenseArray(pending.inputs, rankedInputLimits.inputs) || pending.inputs.some(input => !isPlainRecord(input))) return;
    const active = this.attach(previous, false, false);
    if (active && pending.owner === active.journal.admission.playerId &&
        pending.head.digest === active.journal.head.digest && pending.head.through === active.journal.head.through) {
      active.pending.push(...pending.inputs as RankedDungeonInput[]);
    } else {
      this.attach(terminal);
    }
  }

  record(input: CapturedInput) {
    this.active?.pending.push(input);
  }

  rewindPending() { this.active?.pending.pop(); }

  /** Freeze the original decisions while the terminal save is still waiting for its lock. */
  defeatEvidence(state: DungeonState): DefeatEvidence | undefined {
    const active = this.active;
    if (!active || state.phase !== 'defeat' || active.journal.admission.playerId !== this.captureOwner) return;
    if (active.defeat) return active.defeat;
    const { text, journal, pending } = active;
    const through = journal.head.through + pending.length;
    const finish = through > rankedInputLimits.inputs || exceededReplayLimit(state, journal, pending) ? { at: Date.now(), status: 'rejected', reason: 'resourceLimit' } as const
      : freezeRankedFinish(journal.admission, [...journal.chunks.flatMap(chunk => chunk.inputs), ...pending]);
    active.defeat = { source: hashCanonical(text), head: { digest: digest(state), through }, finish };
    return active.defeat;
  }

  /** The caller has checked the primary and attached its journal before recovering defeat. */
  restoreDefeatEvidence(state: DungeonState, evidence: unknown): boolean {
    const active = this.active;
    if (!active || state.phase !== 'defeat' || !isPlainRecord(evidence) || evidence.source !== hashCanonical(active.text)
      || !isPlainRecord(evidence.head) || evidence.head.digest !== digest(state)
      || typeof evidence.head.through !== 'number' || !Number.isSafeInteger(evidence.head.through)
      || evidence.head.through < active.journal.head.through || !isPlainRecord(evidence.finish)) return false;
    const { at, status, replay, reason } = evidence.finish;
    if (typeof at !== 'number' || !Number.isFinite(at)) return false;
    const finish = status === 'pending' && evidence.head.through <= rankedInputLimits.inputs
      && typeof replay === 'string' && utf8Bytes(replay) <= rankedInputLimits.bytes
      ? { at, status, replay } as const
      : status === 'rejected' && reason === 'resourceLimit' ? { at, status, reason } as const : undefined;
    if (!finish) return false;
    active.defeat = { source: evidence.source, head: { digest: evidence.head.digest, through: evidence.head.through }, finish };
    return true;
  }

  /** Write a recoverable journal before the primary. The previous boundary handles an interrupted save. */
  save(state: DungeonState, write: () => boolean, matchesSave?: () => boolean): 'saved' | 'saveFailed' | 'captureFailed' {
    // A stale tab must never freeze a ranked defeat after End Run committed.
    try { if (isDungeonEnded(this.storage(), state.id)) return 'captureFailed'; }
    catch { return 'captureFailed'; }
    const active = this.active;
    if (!active) return write() ? 'saved' : 'saveFailed';
    try {
      if (this.captureOwner !== active.journal.admission.playerId) {
        this.accountChanged();
        return write() ? 'saved' : 'saveFailed';
      }
      if (this.storage().getItem(active.key) !== active.text) return 'captureFailed';
      const { journal, pending } = active;
      const nextDigest = digest(state);
      if (state.phase !== 'defeat' && !pending.length && nextDigest === journal.head.digest) return write() ? 'saved' : 'saveFailed';
      if (state.phase === 'defeat') {
        if (matchesSave?.() === false) return 'captureFailed';
        const evidence = this.defeatEvidence(state);
        if (!evidence || evidence.head.digest !== nextDigest) return 'captureFailed';
        const { head, finish } = evidence;
        // Store the immutable evidence in the journal's existing slot before the
        // defeated save can be removed or replaced. A failed primary write can't erase it.
        this.storage().setItem(active.key, JSON.stringify({ admission: journal.admission,
          head, chunks: [], finish } satisfies Journal));
        this.active = undefined;
        this.notice = this.account.rankedOwner === journal.admission.playerId ? rankedFinishMessage(finish) : '';
        void this.flushFinishes();
        return write() ? 'saved' : 'saveFailed';
      }
      const exceeded = exceededReplayLimit(state, journal, pending);
      if (exceeded) {
        // Stage the local-only transition under the same lock as the gameplay save.
        // A refused gameplay write keeps the current attempt eligible.
        const storage = this.storage();
        storage.setItem(active.key, JSON.stringify({ ...journal, retired: 'abandoned' }));
        if (!write()) {
          storage.setItem(active.key, active.text);
          return 'saveFailed';
        }
        this.active = undefined;
        this.notice = `Ranked replay reached the ${exceeded} limit. Play continues locally.`;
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

  /** Do not supersede a defeat whose finish was already frozen by another tab. */
  canEnd(state: DungeonState) {
    try {
      const storage = this.storage(), owner = this.captureOwner;
      if (owner && this.read(owner, state.id)?.journal.finish) return false;
      const prefix = `${this.account.rankedNamespace}:ranked:v1:`, suffix = `:${state.id}`;
      return !Object.keys(storage).some(key => key.startsWith(prefix) && key.endsWith(suffix) &&
        this.read(key.slice(prefix.length, -suffix.length), state.id)?.journal.finish);
    } catch { return false; }
  }

  owns(state: DungeonState) {
    const owner = this.captureOwner;
    if (!owner) return false;
    try {
      const saved = this.read(owner, state.id);
      return !!saved && !saved.journal.retired && !saved.journal.finish && saved.journal.admission.seed === state.seed;
    } catch { return false; }
  }

  stageReplacement(state: DungeonState, replacement: string) {
    const owner = this.captureOwner;
    if (!owner) return true;
    try {
      const saved = this.read(owner, state.id);
      if (!saved || saved.journal.finish || saved.journal.retired || saved.journal.admission.seed !== state.seed) return true;
      return stageDungeonReplacement(this.storage(), replacement, saved.key);
    } catch { return false; }
  }

  /** Owners alone can retire their capture. Keep the retirement durable until the API acknowledges it. */
  retire(state: DungeonState, status: Retirement) {
    if (state.phase === 'defeat') return true;
    const owner = this.captureOwner;
    if (!owner) return false;
    try {
      const saved = this.read(owner, state.id);
      if (!saved || saved.journal.admission.seed !== state.seed) return false;
      if (saved.journal.finish) return true;
      if (!saved.journal.retired) this.storage().setItem(saved.key, JSON.stringify({ ...saved.journal, chunks: [], previous: undefined, retired: status }));
      if (this.active?.key === saved.key) this.active = undefined;
      void this.flushRetirements();
      return true;
    } catch { return false; }
  }

  private issuedOutbox?: { read: typeof issuedFinishOutbox; send: PlayerAccount['rankedDungeonFinish'] };

  connectIssuedFinishTestOnly(read: typeof issuedFinishOutbox, send: PlayerAccount['rankedDungeonFinish']) {
    if (import.meta.env.DEV === true) this.issuedOutbox = { read, send };
  }

  private finishes(owner: string, includeIssued = true) {
    const records = [];
    const storage = this.storage();
    const prefix = this.ownerPrefix(owner);
    for (const key of Object.keys(storage)) {
      if (!key.startsWith(prefix)) continue;
      try {
        const runId = key.slice(prefix.length);
        const saved = this.read(owner, runId);
        if (!saved && includeIssued && this.issuedOutbox && rankedIdPattern.test(runId)) {
          const issued = this.issuedOutbox.read(storage, this.account, runId);
          if (issued) records.push({ saved: issued, runId, finish: issued.finish, send: this.issuedOutbox.send });
          continue;
        }
        const finish = saved?.journal.finish;
        if (saved && finish && !isDungeonEnded(storage, saved.journal.admission.runId) && Number.isFinite(finish.at)) records.push({ saved, runId, finish, send: undefined });
      } catch { /* A damaged journal cannot block other finishes. */ }
    }
    return records.sort((a, b) => b.finish.at - a.finish.at);
  }

  finishStatuses() {
    const owner = this.account.rankedOwner;
    if (!owner) return [];
    try { return this.finishes(owner).map(({ runId, finish }) => ({ runId, finish })); }
    catch { return []; }
  }

  get canUpload() { return this.account.canConnect; }

  flushFinishes() {
    if (this.publishing) return this.publishing;
    const owner = this.account.rankedOwner;
    if (!owner) return Promise.resolve();
    const drain = async () => {
      const storage = this.storage();
      for (const { saved, finish, runId, send } of this.finishes(owner).reverse()) {
        if (this.account.rankedOwner !== owner) return;
        const current = (text: string | null) => this.account.rankedOwner === owner && storage.getItem(saved.key) === text &&
          (!('current' in saved) || (storage === this.storage() && saved.current()));
        if (finish.status !== 'pending' || isDungeonEnded(storage, runId) || !current(saved.text)) continue;
        const { at } = finish;
        const expired = at <= Date.now() - rankedFinishEvidenceAge;
        const replay = expired ? undefined : finish.replay;
        const replace = (text: string | null, update: LocalRankedFinish) => {
          if (!current(text)) return;
          const { at: _at, ...receipt } = update;
          const next = JSON.stringify('journal' in saved ? { ...saved.journal, finish: update } : receipt);
          if (next !== text) storage.setItem(saved.key, next);
          return next;
        };
        const text = expired ? replace(saved.text, { at, status: 'pending' }) : saved.text;
        if (text === undefined || !this.canUpload) continue;
        let shop: 'open' | 'closed' | undefined;
        try {
          const submit = (body?: string) => send ? send(owner, runId, body) : this.account.rankedDungeonFinish(owner, runId, body);
          let upload = replay;
          if (upload && 'journal' in saved && rankedShopRuleset(saved.journal.admission.rulesetId)) {
            if (!this.account.rankedShop) continue;
            try {
              const history = await this.account.rankedShop(owner, runId);
              const merged = reconcileShopFinish(saved.journal.admission, upload, history);
              if (!merged || !current(text)) continue;
              if (merged.status === 'rejected') {
                replace(text, { at, status: 'rejected', reason: merged.reason });
                continue;
              }
              if (merged.status !== 'pending' || !merged.replay) continue;
              upload = merged.replay;
              shop = 'open';
            } catch (error) {
              // A receipt closes the shop. A previously acknowledged finish is poll-only.
              if (!(error instanceof AccountError) || error.code !== 'notFound' || !current(text)) continue;
              upload = undefined;
              shop = 'closed';
            }
          }
          const result = await submit(upload).catch(error => {
            // Without a receipt, only a submission reports why the attempt closed.
            if (shop === 'closed' && error instanceof AccountError && error.code === 'notFound' && current(text)) return submit(replay);
            throw error;
          });
          const { runId: received, ...receipt } = result;
          if (received !== runId) continue;
          replace(text, { at, ...receipt });
        } catch (error) {
          // A trade can commit after its history was read. Keep the replay and merge it on the next flush.
          if (shop === 'open' && error instanceof AccountError && error.code === 'submissionConflict') continue;
          if (!(error instanceof AccountError) || ![...rankedFinishRejections, 'notFound', 'submissionConflict', 'bodyTooLarge', 'invalidBody'].includes(error.code)) return;
          const reason = expired && error.code === 'notFound' ? 'evidenceExpired' : error.code;
          replace(text, { at, status: 'rejected', reason });
        }
      }
      // Keep a bounded local receipt history. Pending evidence survives until it can be delivered or expires.
      const terminal = this.finishes(owner, false).filter(record => record.finish.status !== 'pending');
      for (const { saved } of terminal.slice(10)) {
        if (storage.getItem(saved.key) === saved.text) storage.removeItem(saved.key);
      }
    };
    this.publishing = drain().catch(() => {}).finally(() => { this.publishing = undefined; });
    return this.publishing;
  }

  flushRetirements() { return this.flushRetirementBatch(0); }

  private flushRetirementBatch(retry: number) {
    if (this.flushing) return this.flushing;
    if (this.retirementRetry !== undefined) clearTimeout(this.retirementRetry);
    this.retirementRetry = undefined;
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
        const saved = this.read(owner, receipt.journalKey.slice(prefix.length), true);
        if (!saved) continue;
        if (!saved.journal.finish && !saved.journal.retired) {
          if (!receipt.published && currentPrimaryId() !== key.slice(dungeonReplacementReceiptPrefix.length)) continue;
          storage.setItem(saved.key, JSON.stringify({ ...saved.journal, retired: 'replaced' }));
        }
        storage.removeItem(key);
      }
      for (const key of keys) {
        if (!key.startsWith(prefix)) continue;
        const saved = this.read(owner, key.slice(prefix.length), true);
        if (!saved || saved.journal.finish || saved.journal.retirementAcknowledged) continue;
        // A journal from a previous build may still have a pending replacement.
        const { retired, replacement } = saved.journal;
        const status = retired ?? (isDungeonEnded(storage, saved.journal.admission.runId) ? 'abandoned'
          : replacement && currentPrimaryId() === replacement ? 'replaced' : undefined);
        if (!status) continue;
        const journal: Journal = retired ? saved.journal : {
          ...saved.journal, ...(status === 'abandoned' ? { chunks: [], previous: undefined } : {}), retired: status,
        };
        const text = retired ? saved.text : JSON.stringify(journal);
        if (!retired) storage.setItem(key, text);
        pending.push({ key, text, journal, status });
      }
      return pending;
    };
    const drain = async () => {
      // Reconcile receipts under the same lock as the primary and replay journal.
      // Do not wait for a held primary: a stalled lock would queue behind this
      // and block encounter publication. Network acknowledgements run after
      // the lock is released.
      const pending = !globalThis.navigator?.locks ? collect() : await new Promise<ReturnType<typeof collect> | null>(resolve => {
        // A storage error inside the lock must settle this flush; null schedules the bounded retry.
        serializeBrowserDungeonWrite(() => { try { resolve(collect()); } catch { resolve(null); } },
          contended => resolve(contended ? null : []), { waitForPrimary: false });
      });
      if (pending === null) {
        // Bounded backoff; durable journals remain for future focus/online flushes.
        if (retry < 5 && this.account.rankedOwner === owner) {
          this.retirementRetry = setTimeout(() => {
            this.retirementRetry = undefined;
            if (this.account.rankedOwner === owner) void this.flushRetirementBatch(retry + 1);
          }, 250 * 2 ** retry);
        }
        return;
      }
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
