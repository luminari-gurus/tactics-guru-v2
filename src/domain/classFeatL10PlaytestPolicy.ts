import { CLASS_FEAT_CANDIDATE_VERSION } from '../content/classFeatCandidates';
import { CLASS_FEAT_PROGRESSION_VERSION } from './classFeatProgression';
import { chooseQualifiedL10Candidate, L10_OFFER_CEILING, qualifiedL10Offers, readQualifiedL10Ledger } from './classFeatL10Qualification';
import { hasShape } from './validation';

/** A pinned policy description, not permission to start or resume a run. */
export const CLASS_FEAT_L10_PLAYTEST_POLICY = Object.freeze({
  id:'class-feat-local-dungeon-l10-playtest-v1',
  mode:'local-dungeon',
  progression:CLASS_FEAT_PROGRESSION_VERSION,
  candidates:CLASS_FEAT_CANDIDATE_VERSION,
  offerThrough:L10_OFFER_CEILING,
} as const);

/** Validate the exact descriptor by value for future reloads. No default or live guard. */
export function readClassFeatL10PlaytestPolicy(input:unknown) {
  const pin=CLASS_FEAT_L10_PLAYTEST_POLICY;
  return hasShape(input,['id','mode','progression','candidates','offerThrough']) &&
    input.id===pin.id && input.mode===pin.mode && input.progression===pin.progression &&
    input.candidates===pin.candidates && input.offerThrough===pin.offerThrough ? pin : null;
}

export function readClassFeatL10PlaytestLedger(policy:unknown,input:unknown) {
  const pin=readClassFeatL10PlaytestPolicy(policy);
  if (!pin) return null;
  return readQualifiedL10Ledger(input);
}

/** One eligibility view for future Party counts, notices, and picker entry. */
export function classFeatL10PlaytestOffers(policy:unknown,input:unknown) {
  const ledger=readClassFeatL10PlaytestLedger(policy,input);
  return ledger ? qualifiedL10Offers(ledger) : null;
}

/** Pure check/transition only; callers must still prove phase, ownership and exact revision. */
export function chooseClassFeatL10PlaytestCandidate(policy:unknown,input:unknown,request:unknown) {
  const ledger=readClassFeatL10PlaytestLedger(policy,input);
  if (!ledger) return {ok:false,reason:'incompatiblePlaytest'} as const;
  const result=chooseQualifiedL10Candidate(ledger,request);
  return !result.ok && result.reason==='noOffer' ? {ok:false,reason:'noPlaytestOffer'} as const : result;
}
