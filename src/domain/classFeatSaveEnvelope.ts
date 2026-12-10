import { HERO_IDS } from '../content/constants';
import type { HeroId } from '../content/types';
import { CLASS_FEAT_PROGRESSION_VERSION, classFeatLevel, readClassFeatLedger, type ClassFeatLedger } from './classFeatProgression';
import { canonical, hashJson } from './contentIdentity';
import { hasShape, isDenseArray } from './validation';

// A separately tagged ledger component, not a storage slot, run format or ranked pin.
export const CLASS_FEAT_SAVE_KIND = 'tactics-guru:class-feat-ledgers';
export const CLASS_FEAT_SAVE_FORMAT = 1;
/** All emitted values are ASCII: at most three ten-pick ledgers, a short run ID and one digest. */
export const CLASS_FEAT_SAVE_MAX_CODE_UNITS = 4_096;

interface ClassFeatSaveScope {
  readonly mode: 'short-run' | 'local-dungeon';
  readonly runId: string;
  readonly revision: number;
}

/**
 * Project this context from the validated OUTER opt-in snapshot, never from the
 * payload being decoded. The snapshot must be persisted atomically with the ledger.
 * A checksum detects corruption, not a client proving it legitimately earned XP.
 */
export interface ClassFeatSaveContext extends ClassFeatSaveScope {
  readonly policy: typeof CLASS_FEAT_PROGRESSION_VERSION;
  readonly party: readonly { readonly heroId: HeroId; readonly xp: number }[];
}

interface ClassFeatSavePayload extends ClassFeatSaveScope {
  readonly ledgers: readonly ClassFeatLedger[];
}

type SaveFailure = { readonly ok: false; readonly reason:
  'invalidContext' | 'tooLarge' | 'invalidJson' | 'invalidEnvelope' | 'incompatible' | 'invalidState' | 'corrupt' };
type Decoded = { readonly ok: true; readonly ledgers: readonly ClassFeatLedger[] };

const idPattern = /^[A-Za-z0-9-]{1,64}$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;

function validContext(input: unknown): input is ClassFeatSaveContext {
  return hasShape(input, ['policy', 'mode', 'runId', 'revision', 'party']) &&
    input.policy === CLASS_FEAT_PROGRESSION_VERSION && (input.mode === 'short-run' || input.mode === 'local-dungeon') &&
    typeof input.runId === 'string' && idPattern.test(input.runId) &&
    typeof input.revision === 'number' && Number.isSafeInteger(input.revision) && input.revision >= 0 &&
    isDenseArray(input.party, HERO_IDS.length) && input.party.length === HERO_IDS.length &&
    input.party.every((hero, index) => hasShape(hero, ['heroId', 'xp']) &&
      hero.heroId === HERO_IDS[index] && classFeatLevel(hero.xp) !== null);
}

function readParty(input: unknown, context: ClassFeatSaveContext): readonly ClassFeatLedger[] | null {
  if (!isDenseArray(input, HERO_IDS.length) || input.length !== HERO_IDS.length) return null;
  const ledgers: ClassFeatLedger[] = [];
  for (const [index, row] of input.entries()) {
    const ledger = readClassFeatLedger(row);
    const hero = context.party[index];
    if (!ledger || ledger.heroId !== hero.heroId || ledger.xp !== hero.xp) return null;
    ledgers.push(ledger);
  }
  return ledgers;
}

function body(ledgers: readonly ClassFeatLedger[], context: ClassFeatSaveContext) {
  const { mode, runId, revision } = context;
  const payload: ClassFeatSavePayload = { mode, runId, revision, ledgers };
  return { kind: CLASS_FEAT_SAVE_KIND, format: CLASS_FEAT_SAVE_FORMAT, payload };
}

export function encodeClassFeatSave(input: unknown, context: ClassFeatSaveContext):
  { readonly ok: true; readonly text: string } | SaveFailure {
  if (!validContext(context)) return { ok: false, reason: 'invalidContext' };
  const ledgers = readParty(input, context);
  if (!ledgers) return { ok: false, reason: 'invalidState' };
  const data = body(ledgers, context);
  const text = canonical({ ...data, digest: hashJson(data) });
  return text.length > CLASS_FEAT_SAVE_MAX_CODE_UNITS ? { ok: false, reason: 'tooLarge' } : { ok: true, text };
}

export function decodeClassFeatSave(text: unknown, context: ClassFeatSaveContext): Decoded | SaveFailure {
  if (!validContext(context)) return { ok: false, reason: 'invalidContext' };
  if (typeof text !== 'string') return { ok: false, reason: 'invalidJson' };
  if (text.length > CLASS_FEAT_SAVE_MAX_CODE_UNITS) return { ok: false, reason: 'tooLarge' };
  let input: unknown;
  try { input = JSON.parse(text); } catch { return { ok: false, reason: 'invalidJson' }; }
  if (!hasShape(input, ['kind', 'format', 'payload', 'digest']) ||
      typeof input.digest !== 'string' || !digestPattern.test(input.digest))
    return { ok: false, reason: 'invalidEnvelope' };
  if (input.kind !== CLASS_FEAT_SAVE_KIND || input.format !== CLASS_FEAT_SAVE_FORMAT)
    return { ok: false, reason: 'incompatible' };
  const payload = input.payload;
  if (!hasShape(payload, ['mode', 'runId', 'revision', 'ledgers'])) return { ok: false, reason: 'invalidEnvelope' };
  if (payload.mode !== context.mode || payload.runId !== context.runId || payload.revision !== context.revision)
    return { ok: false, reason: 'incompatible' };
  const ledgers = readParty(payload.ledgers, context);
  if (!ledgers) return { ok: false, reason: 'invalidState' };
  const data = body(ledgers, context);
  if (hashJson(data) !== input.digest) return { ok: false, reason: 'corrupt' };
  // JSON.parse silently discards duplicate properties. Require the codec's
  // canonical bytes so a second interpretation cannot hide under a valid digest.
  if (canonical({ ...data, digest: input.digest }) !== text) return { ok: false, reason: 'invalidEnvelope' };
  return { ok: true, ledgers };
}
