import type { ClassFeatCandidate } from '../content/classFeatCandidates';
import { chooseClassFeatCandidate, classFeatLevel, nextClassFeatOffer, readClassFeatLedger,
  type ClassFeatLedger } from './classFeatProgression';
import { hasShape } from './validation';

export const L10_OFFER_CEILING = 10;
// Pin names by canonical candidate ID, not "any candidate whose tier <= 10".
// Later catalog additions must not enter an already issued policy.
export const qualifiedL10Ids = Object.freeze([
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
] as const);
const qualified = new Set<ClassFeatCandidate['id']>(qualifiedL10Ids);

export function readQualifiedL10Ledger(input:unknown) {
  const ledger=readClassFeatLedger(input);
  return ledger && ledger.picks.every(pick=>pick.earnedTier<=L10_OFFER_CEILING && qualified.has(pick.candidateId)) ? ledger : null;
}

export function qualifiedL10Offers(ledger:ClassFeatLedger) {
  const ceiling=L10_OFFER_CEILING;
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

export function chooseQualifiedL10Candidate(ledger:ClassFeatLedger,request:unknown) {
  const {offer}=qualifiedL10Offers(ledger);
  if (!offer) return {ok:false,reason:'noOffer'} as const;
  if (!hasShape(request,['heroId','earnedTier','candidateId']) || request.heroId!==ledger.heroId ||
      request.earnedTier!==offer.earnedTier || !offer.options.some(candidate=>candidate.id===request.candidateId))
    return {ok:false,reason:'notOffered'} as const;
  return chooseClassFeatCandidate(ledger,request);
}
