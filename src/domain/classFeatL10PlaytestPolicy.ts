import { CLASS_FEAT_CANDIDATE_VERSION, type ClassFeatCandidate } from '../content/classFeatCandidates';
import { chooseClassFeatCandidate, classFeatLevel, CLASS_FEAT_PROGRESSION_VERSION, nextClassFeatOffer,
  readClassFeatLedger, type ClassFeatLedger } from './classFeatProgression';
import { hasShape } from './validation';

/** A pinned policy description, not permission to start or resume a run. */
export const CLASS_FEAT_L10_PLAYTEST_POLICY = Object.freeze({
  id:'class-feat-local-dungeon-l10-playtest-v1',
  mode:'local-dungeon',
  progression:CLASS_FEAT_PROGRESSION_VERSION,
  candidates:CLASS_FEAT_CANDIDATE_VERSION,
  offerThrough:10,
} as const);

// Pin names by canonical candidate ID, not "any candidate whose tier <= 10".
// Later catalog additions must not enter an already issued playtest policy.
const qualified = new Set<ClassFeatCandidate['id']>([
  'class-feat:fighter:second-wind', 'class-feat:fighter:taunt',
  'class-feat:fighter:power-attack', 'class-feat:fighter:total-defense',
  'class-feat:fighter:cleave', 'class-feat:fighter:driving-bash',
  'class-feat:fighter:weapon-specialization', 'class-feat:fighter:tripping-strike',
  'class-feat:fighter:improved-critical', 'class-feat:fighter:spring-attack',
  'class-feat:ranger:mark-target', 'class-feat:ranger:pinning-shot',
  'class-feat:ranger:point-blank-shot', 'class-feat:ranger:rapid-shot',
  'class-feat:ranger:manyshot', 'class-feat:ranger:entangle',
  'class-feat:ranger:barkskin', 'class-feat:ranger:spike-growth',
  'class-feat:ranger:far-shot', 'class-feat:ranger:cure-light-wounds',
  'class-feat:mage:frost-snare', 'class-feat:mage:shield',
  'class-feat:mage:scorching-ray', 'class-feat:mage:false-life',
  'class-feat:mage:fireball', 'class-feat:mage:haste',
  'class-feat:mage:ice-storm', 'class-feat:mage:solid-fog',
  'class-feat:mage:cone-of-cold', 'class-feat:mage:dimension-door',
]);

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
  const ledger=readClassFeatLedger(input);
  return ledger && ledger.picks.every(pick=>pick.earnedTier<=pin.offerThrough && qualified.has(pick.candidateId)) ? ledger : null;
}

function offers(ledger:ClassFeatLedger) {
  const ceiling=CLASS_FEAT_L10_PLAYTEST_POLICY.offerThrough;
  const next=nextClassFeatOffer(ledger);
  if (!next || next.earnedTier>ceiling) return {pending:0,offer:null};
  const options=next.options.filter(candidate=>qualified.has(candidate.id));
  // Never show a partially qualified tier or allow an older option to conceal it.
  if (options.filter(candidate=>candidate.tier===next.earnedTier).length!==2) return {pending:0,offer:null};
  return {
    pending:Math.floor(Math.min(classFeatLevel(ledger.xp)!,ceiling)/2)-ledger.picks.length,
    offer:{...next,options},
  };
}

/** One eligibility view for future Party counts, notices, and picker entry. */
export function classFeatL10PlaytestOffers(policy:unknown,input:unknown) {
  const ledger=readClassFeatL10PlaytestLedger(policy,input);
  return ledger ? offers(ledger) : null;
}

/** Pure check/transition only; callers must still prove phase, ownership and exact revision. */
export function chooseClassFeatL10PlaytestCandidate(policy:unknown,input:unknown,request:unknown) {
  const ledger=readClassFeatL10PlaytestLedger(policy,input);
  if (!ledger) return {ok:false,reason:'incompatiblePlaytest'} as const;
  const {offer}=offers(ledger);
  if (!offer) return {ok:false,reason:'noPlaytestOffer'} as const;
  if (!hasShape(request,['heroId','earnedTier','candidateId']) || request.heroId!==ledger.heroId ||
      request.earnedTier!==offer.earnedTier || !offer.options.some(candidate=>candidate.id===request.candidateId))
    return {ok:false,reason:'notOffered'} as const;
  return chooseClassFeatCandidate(ledger,request);
}
