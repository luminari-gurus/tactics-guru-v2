import { CLASS_FEAT_CANDIDATE_VERSION, CLASS_FEAT_TIERS, classFeatCandidates,
  type ClassFeatCandidate } from '../content/classFeatCandidates';
import { HERO_IDS } from '../content/constants';
import type { HeroId } from '../content/types';
import { hasShape, isDenseArray } from './validation';

// An opt-in design policy, not an admission ID. No existing game/session imports this module.
export const CLASS_FEAT_PROGRESSION_VERSION = 'class-feat-progression-v1';
export const CLASS_FEAT_MAX_XP = 4_200;
export const CLASS_FEAT_XP_THRESHOLDS = [
  0, 60, 180, 360, 600, 840, 1_080, 1_320, 1_560, 1_800,
  2_040, 2_280, 2_520, 2_760, 3_000, 3_240, 3_480, 3_720, 3_960, CLASS_FEAT_MAX_XP,
] as const;

type Tier = (typeof CLASS_FEAT_TIERS)[number];
type CandidateId = ClassFeatCandidate['id'];
export interface ClassFeatPick {
  /** Entitlement being spent, not the source tier of the selected option. */
  readonly earnedTier: Tier;
  readonly candidateId: CandidateId;
}
export interface ClassFeatLedger {
  readonly version: typeof CLASS_FEAT_PROGRESSION_VERSION;
  readonly candidateVersion: typeof CLASS_FEAT_CANDIDATE_VERSION;
  readonly heroId: HeroId;
  readonly xp: number;
  /** An ordered prefix of the earned tiers. Pending tiers are derived from XP. */
  readonly picks: readonly ClassFeatPick[];
}
interface ClassFeatOffer {
  readonly earnedTier: Tier;
  readonly options: readonly ClassFeatCandidate[];
}
type Success = { readonly ok: true; readonly ledger: ClassFeatLedger };
type Failure<Reason extends string> = { readonly ok: false; readonly reason: Reason };
type ChooseResult = Success | Failure<'invalidLedger' | 'invalidChoice' | 'wrongHero' | 'noPendingPick' |
  'wrongTier' | 'unknownCandidate' | 'alreadyChosen' | 'futureCandidate'>;

const candidateById = new Map<string, ClassFeatCandidate>(classFeatCandidates.map(candidate => [candidate.id, candidate]));

export function freshClassFeatLedger(heroId: HeroId): ClassFeatLedger {
  return { version: CLASS_FEAT_PROGRESSION_VERSION, candidateVersion: CLASS_FEAT_CANDIDATE_VERSION, heroId, xp: 0, picks: [] };
}

export function classFeatLevel(xp: unknown): number | null {
  if (typeof xp !== 'number' || !Number.isSafeInteger(xp) || xp < 0 || xp > CLASS_FEAT_MAX_XP) return null;
  return CLASS_FEAT_XP_THRESHOLDS.filter(threshold => threshold <= xp).length;
}

function earnedTiers(xp: number): readonly Tier[] {
  const level = classFeatLevel(xp)!; // Callers validate XP before deriving tiers.
  return CLASS_FEAT_TIERS.filter(tier => tier <= level);
}

/**
 * Validate structural provenance: picks spend the earned prefix in order, from the
 * pinned candidate version, with legal class, source tier and uniqueness.
 * XP itself is not proof of battle participation; future save/replay callers must
 * bind it to validated state and apply accepted transitions, not trust a client ledger.
 */
export function readClassFeatLedger(input: unknown): ClassFeatLedger | null {
  if (!hasShape(input, ['version', 'candidateVersion', 'heroId', 'xp', 'picks']) ||
      input.version !== CLASS_FEAT_PROGRESSION_VERSION || input.candidateVersion !== CLASS_FEAT_CANDIDATE_VERSION ||
      !HERO_IDS.some(hero => hero === input.heroId) || typeof input.xp !== 'number' || classFeatLevel(input.xp) === null)
    return null;
  const heroId = input.heroId as HeroId;
  const tiers = earnedTiers(input.xp);
  if (!isDenseArray(input.picks, tiers.length)) return null;
  const picks: ClassFeatPick[] = [];
  const chosen = new Set<CandidateId>();
  for (const [index, pick] of input.picks.entries()) {
    const earnedTier = tiers[index];
    if (!hasShape(pick, ['earnedTier', 'candidateId']) || pick.earnedTier !== earnedTier ||
        typeof pick.candidateId !== 'string') return null;
    const candidate = candidateById.get(pick.candidateId);
    if (!candidate || candidate.heroId !== heroId || candidate.tier > earnedTier || chosen.has(candidate.id)) return null;
    picks.push({ earnedTier, candidateId: candidate.id });
    chosen.add(candidate.id);
  }
  return { ...freshClassFeatLedger(heroId), xp: input.xp, picks };
}

/** Trusted encounter adjudication supplies eligibility; dead/nonparticipating heroes get no XP. */
export function awardClassFeatXp(input: unknown, amount: unknown, eligible: boolean): Success | Failure<'invalidLedger' | 'invalidAward'> {
  const ledger = readClassFeatLedger(input);
  if (!ledger) return { ok: false, reason: 'invalidLedger' };
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0 || typeof eligible !== 'boolean')
    return { ok: false, reason: 'invalidAward' };
  const xp = eligible ? ledger.xp + Math.min(CLASS_FEAT_MAX_XP - ledger.xp, amount) : ledger.xp;
  return { ok: true, ledger: { ...ledger, xp } };
}

/** Oldest outstanding earned tier only. Later options cannot consume a banked earlier pick. */
export function nextClassFeatOffer(input: unknown): ClassFeatOffer | null {
  const ledger = readClassFeatLedger(input);
  if (!ledger) return null;
  const earnedTier = earnedTiers(ledger.xp)[ledger.picks.length];
  if (earnedTier === undefined) return null;
  const chosen = new Set(ledger.picks.map(pick => pick.candidateId));
  // The offer is a view, not a mutable reference into pinned validation data.
  const options = classFeatCandidates
    .filter(candidate => candidate.heroId === ledger.heroId && candidate.tier <= earnedTier && !chosen.has(candidate.id))
    .map(candidate => ({ ...candidate, source: { ...candidate.source } }));
  return { earnedTier, options };
}

/**
 * A pure design-ledger transition, not a playable unlock. It writes a candidate ID
 * only, never a live AbilityId, battle effect, HP, action, save revision or RNG draw.
 * A later integration must additionally qualify implemented options and guard the
 * authoritative encounter phase and revision before persisting a player choice.
 */
export function chooseClassFeatCandidate(input: unknown, request: unknown): ChooseResult {
  const ledger = readClassFeatLedger(input);
  if (!ledger) return { ok: false, reason: 'invalidLedger' };
  if (!hasShape(request, ['heroId', 'earnedTier', 'candidateId']) ||
      !HERO_IDS.some(hero => hero === request.heroId) || !CLASS_FEAT_TIERS.some(tier => tier === request.earnedTier) ||
      typeof request.candidateId !== 'string') return { ok: false, reason: 'invalidChoice' };
  if (request.heroId !== ledger.heroId) return { ok: false, reason: 'wrongHero' };
  const earnedTier = earnedTiers(ledger.xp)[ledger.picks.length];
  if (earnedTier === undefined) return { ok: false, reason: 'noPendingPick' };
  if (request.earnedTier !== earnedTier) return { ok: false, reason: 'wrongTier' };
  const candidate = candidateById.get(request.candidateId);
  if (!candidate) return { ok: false, reason: 'unknownCandidate' };
  if (candidate.heroId !== ledger.heroId) return { ok: false, reason: 'wrongHero' };
  if (candidate.tier > earnedTier) return { ok: false, reason: 'futureCandidate' };
  if (ledger.picks.some(pick => pick.candidateId === candidate.id)) return { ok: false, reason: 'alreadyChosen' };
  return { ok: true, ledger: { ...ledger, picks: [...ledger.picks, { earnedTier, candidateId: candidate.id }] } };
}
