import { issuedFeatFixtureId } from './rankedDungeonVersions';
import { CLASS_FEAT_CANDIDATE_VERSION, classFeatCandidates } from '../content/classFeatCandidates';
import { CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID } from './classFeatL10PlaytestProjection';
import { chooseQualifiedL10Candidate, L10_OFFER_CEILING, qualifiedL10Ids, qualifiedL10Offers,
  readQualifiedL10Ledger } from './classFeatL10Qualification';
import { CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS, freshClassFeatLedger } from './classFeatProgression';
import { hashJson } from './contentIdentity';
import { matchesIssuedDungeon } from './rankedDungeonAdmission';
import { hasShape } from './validation';

// Dormant contract only. Keep out of rankedDungeonRuleset until capture, replay and
// durable saves support it. The existing content pin alone cannot identify feats.
export const rankedDungeonFeatsL10 = Object.freeze({
  id: issuedFeatFixtureId,
  encounterPolicy: 'dungeon-encounters-v7',
  replayVersion: 2,
  rulesVersion: 6,
  rngVersion: 1,
  contentVersion: 'sha256:d47619aa3feb502d1470776cd34a9a04276aa281a1e69b02a6e23de6f14d65dc',
  scoringVersion: 'floors-then-battles-v1',
  featVersion: 'sha256:e88868409b69019757f2ff7074aa0d7e875069d7e3e1f7ff65c65a411d287cb9',
} as const);

// Fail closed on changes under the same ID, including changed pairs or ordering.
// Only the first five earned tiers participate, even when XP continues past L10.
const builtFeatVersion = hashJson({
  progression: CLASS_FEAT_PROGRESSION_VERSION,
  candidates: CLASS_FEAT_CANDIDATE_VERSION,
  ceiling: L10_OFFER_CEILING,
  thresholds: CLASS_FEAT_XP_THRESHOLDS.slice(0, L10_OFFER_CEILING),
  ids: qualifiedL10Ids,
  options: classFeatCandidates.filter(candidate => qualifiedL10Ids.some(id => id === candidate.id))
    .map(({ id, heroId, tier }) => ({ id, heroId, tier })),
  mechanics: CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID,
});

/** Pure policy for an exact descriptor. No ownership, issuance or write authority. */
export function rankedDungeonFeatPolicy(input: unknown) {
  const pin = rankedDungeonFeatsL10;
  if (builtFeatVersion !== pin.featVersion || !hasShape(input, Object.keys(pin)) ||
      !Object.entries(pin).every(([key, value]) => input[key] === value)) return null;
  function first(heroId: 'fighter' | 'ranger' | 'mage', xp: number, selected?: unknown) {
    const ledger = readQualifiedL10Ledger({ ...freshClassFeatLedger(heroId), xp });
    if (!ledger) return null;
    const view = qualifiedL10Offers(ledger);
    if (!view.offer || view.pending !== 1) return null;
    if (selected === undefined) return { offer: view.offer, pick: null };
    const result = chooseQualifiedL10Candidate(ledger, { heroId, earnedTier: 2, candidateId: selected });
    return result.ok ? { offer: null, pick: result.ledger.picks[0] } : null;
  }
  return {
    fighter: (xp: number, selected?: unknown) => first('fighter', xp, selected),
    mage: (xp: number, selected?: unknown) => first('mage', xp, selected),
    ranger: (xp: number, selected?: unknown) => first('ranger', xp, selected),
    offers(value: unknown) {
      const ledger = readQualifiedL10Ledger(value);
      return ledger && qualifiedL10Offers(ledger);
    },
    choose(value: unknown, request: unknown) {
      const ledger = readQualifiedL10Ledger(value);
      return ledger ? chooseQualifiedL10Candidate(ledger, request) : { ok: false, reason: 'invalidLedger' } as const;
    },
  };
}

/** Stored rulesets carry the replay pins and window. The immutable ID supplies
 * the feat version. This clock check is for play only, never queued settlement. */
export function issuedRankedDungeonFeats(data: unknown, owner: string, now: number) {
  const { featVersion, ...pins } = rankedDungeonFeatsL10;
  if (!owner || !matchesIssuedDungeon(data, owner, pins)) return null;
  const { opensAt, closesAt, finishBy } = data.ruleset;
  if (!Number.isSafeInteger(now) || !(opensAt <= data.createdAt && data.createdAt < closesAt &&
      closesAt <= finishBy && data.createdAt <= now && now < finishBy)) return null;
  const keys = [...Object.keys(pins), 'opensAt', 'closesAt', 'finishBy'];
  const stored: unknown = data.ruleset;
  if (hasShape(stored, [...keys, 'featVersion'])) {
    if (stored.featVersion !== featVersion) return null;
  } else if (!hasShape(stored, keys)) return null;
  const policy = rankedDungeonFeatPolicy(rankedDungeonFeatsL10);
  return policy && { runId: data.runId, seed: data.seed, encounterPolicy: pins.encounterPolicy, policy };
}
