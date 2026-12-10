import type { HeroId } from '../content/types';
import { HERO_IDS } from '../content/constants';
import { CLASS_FEAT_TIERS, type ClassFeatCandidate } from '../content/classFeatCandidates';
import { chooseClassFeatCandidate, CLASS_FEAT_PROGRESSION_VERSION } from './classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave, type ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { hasShape } from './validation';

type CandidateId = ClassFeatCandidate['id'];
type Mode = ClassFeatSaveContext['mode'];
type SelectionPhase = 'ready' | 'reward' | 'preparation' | 'battle' | 'victory' | 'defeat';
type ModelRejection = Extract<ReturnType<typeof chooseClassFeatCandidate>, { ok: false }>['reason'];

export interface ClassFeatChoiceSnapshot {
  /** Opaque writer token for the exact full durable snapshot; not a UI value or just its revision. */
  readonly checkpoint: string;
  readonly context: ClassFeatSaveContext;
  /** The authoritative adapter, not the requester, maps safe phases. */
  readonly phase: SelectionPhase;
  readonly hasActiveBattle: boolean;
  readonly featText: string;
}
type CommitOutcome = 'committed' | 'stale' | 'failed' | 'uncertain';
type OptionAdmission = 'admitted' | 'inactive' | 'unimplemented';
type ChoiceCommitGuard = Omit<ChoiceRequest, 'candidateId'> & { readonly candidateId: CandidateId };
export interface ClassFeatChoiceAuthority {
  /** Read a validated outer snapshot from the existing authority, or null for a non-opt-in/unavailable snapshot. */
  read(): Promise<ClassFeatChoiceSnapshot | null>;
  /**
   * Derived from implemented effects and active ruleset grants, never the candidate
   * catalog or request itself. The reviewed component may be needed to check
   * compatibility of prior picks. A changed policy invalidates the checkpoint.
   */
  admitOption(context: ClassFeatSaveContext, heroId: HeroId, id: CandidateId, featText?: string): OptionAdmission;
  /**
   * Under the existing writer's lock/transaction, recheck the exact checkpoint,
   * safe phase/policy, expected mode/run/revision and the selected hero/tier/option's
   * current admission. The earlier admitOption result is only an advisory check.
   * Atomically update ONE enclosing snapshot with both values, preserving all other
   * fields. Never use another storage key. A stale/failed return guarantees nothing
   * was written; if commit cannot be determined, return uncertain (including a failed
   * verification/readback).
   */
  compareAndSwap(checkpoint: string, patch: { readonly revision: number; readonly featText: string },
    expected: ChoiceCommitGuard): Promise<CommitOutcome>;
}

type ChoiceRequest = {
  readonly mode: Mode;
  readonly runId: string;
  readonly revision: number;
  readonly heroId: HeroId;
  readonly earnedTier: (typeof CLASS_FEAT_TIERS)[number];
  readonly candidateId: string;
};
type FailureReason = Exclude<ModelRejection, 'invalidLedger' | 'invalidChoice'> | 'invalidRequest' | 'notAdmitted' | 'scopeMismatch' | 'stale' |
  'invalidSnapshot' | 'optionNotActive' | 'revisionLimit' | 'unavailable' | 'writeFailed' | 'writeUncertain';
type ChoiceResult = { readonly ok: true; readonly revision: number } | { readonly ok: false; readonly reason: FailureReason };
const fail = (reason: FailureReason): ChoiceResult => ({ ok: false, reason });

function readRequest(input: unknown): ChoiceRequest | null {
  if (!hasShape(input, ['mode', 'runId', 'revision', 'heroId', 'earnedTier', 'candidateId']) ||
      (input.mode !== 'short-run' && input.mode !== 'local-dungeon') ||
      typeof input.runId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(input.runId) ||
      typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision) || input.revision < 0 ||
      !HERO_IDS.some(hero => hero === input.heroId) || !CLASS_FEAT_TIERS.some(tier => tier === input.earnedTier) ||
      typeof input.candidateId !== 'string' || input.candidateId.length < 1 || input.candidateId.length > 128) return null;
  return { mode: input.mode, runId: input.runId, revision: input.revision,
    heroId: input.heroId as HeroId, earnedTier: input.earnedTier as ChoiceRequest['earnedTier'], candidateId: input.candidateId };
}

/** Isolated boundary: no browser/session/storage registration or live effect grants. */
export async function commitClassFeatChoice(authority: ClassFeatChoiceAuthority, input: unknown): Promise<ChoiceResult> {
  const request = readRequest(input);
  if (!request) return fail('invalidRequest');
  let source: ClassFeatChoiceSnapshot | null;
  try { source = await authority.read(); } catch { return fail('unavailable'); }
  if (!source) return fail('notAdmitted');
  if (!hasShape(source, ['checkpoint', 'context', 'phase', 'hasActiveBattle', 'featText']) ||
      typeof source.checkpoint !== 'string' || !source.checkpoint ||
      !hasShape(source.context, ['policy', 'mode', 'runId', 'revision', 'party']) ||
      typeof source.hasActiveBattle !== 'boolean') return fail('invalidSnapshot');
  const { context, checkpoint } = source;
  if (context.policy !== CLASS_FEAT_PROGRESSION_VERSION ||
      (context.mode !== 'short-run' && context.mode !== 'local-dungeon') || source.hasActiveBattle ||
      !(source.phase === 'reward' || source.phase === (context.mode === 'short-run' ? 'preparation' : 'ready')))
    return fail('notAdmitted');
  if (request.mode !== context.mode || request.runId !== context.runId) return fail('scopeMismatch');
  if (request.revision !== context.revision) return fail('stale');
  const read = decodeClassFeatSave(source.featText, context);
  if (!read.ok) return fail('invalidSnapshot');

  const { heroId, earnedTier, candidateId } = request;
  const slot = HERO_IDS.indexOf(heroId);
  const selection = chooseClassFeatCandidate(read.ledgers[slot], { heroId, earnedTier, candidateId });
  if (!selection.ok)
    return fail(selection.reason === 'invalidLedger' || selection.reason === 'invalidChoice' ? 'invalidSnapshot' : selection.reason);

  // Membership in a valid design ledger is not permission to execute the option.
  const selectedId = selection.ledger.picks.at(-1)!.candidateId;
  try {
    if (authority.admitOption(context, heroId, selectedId, source.featText) !== 'admitted')
      return fail('optionNotActive');
  } catch { return fail('unavailable'); }

  if (context.revision === Number.MAX_SAFE_INTEGER) return fail('revisionLimit');
  const revision = context.revision + 1;
  const ledgers = read.ledgers.map((ledger, index) => index === slot ? selection.ledger : ledger);
  const encoded = encodeClassFeatSave(ledgers, { ...context, revision });
  if (!encoded.ok) return fail('invalidSnapshot');

  try {
    switch (await authority.compareAndSwap(checkpoint, { revision, featText: encoded.text },
      { ...request, candidateId: selectedId })) {
      case 'committed': return { ok: true, revision };
      case 'stale': return fail('stale');
      case 'failed': return fail('writeFailed');
      case 'uncertain': return fail('writeUncertain');
      default: return fail('writeUncertain');
    }
  } catch { return fail('writeUncertain'); }
}
