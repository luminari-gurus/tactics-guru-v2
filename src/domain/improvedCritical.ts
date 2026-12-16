import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { Ability, AbilityId, ContentCatalog } from '../content/types';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import { isFighterSwordStrike } from './fighterSwordStrike';
import type { UnitState } from './types';
import { hasShape } from './validation';

export const IMPROVED_CRITICAL=Object.freeze({
  id:'class-feat:fighter:improved-critical',owner:'fighter',threatMin:19,
} as const);

type CriticalCatalog=ContentCatalog & {readonly classFeatImprovedCritical?:unknown;readonly classFeatBattle?:unknown};
const issued=new WeakSet<ContentCatalog>();

/** Only the exact synthetic selected-ledger projection can issue the passive. */
export function bindImprovedCriticalCatalog(catalog:CriticalCatalog) {
  const {classFeatBattle:scope,classFeatImprovedCritical:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.hasOwn(catalog,'classFeatImprovedCritical') && Object.isFrozen(grant) &&
      hasShape(grant,['profile','checkpointDigest']) && grant.profile===IMPROVED_CRITICAL &&
      typeof grant.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest) &&
      Object.isFrozen(scope) && hasShape(scope,['version','mode','runId','revision']) &&
      (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon') issued.add(catalog);
}

export function ownsImprovedCriticalCatalog(catalog:ContentCatalog):boolean {
  return issued.has(catalog);
}

export function improvedCriticalThreatMin(catalog:ContentCatalog,actor:UnitState,id:AbilityId,profile:Ability):19|undefined {
  return ownsImprovedCriticalCatalog(catalog) && isFighterSwordStrike(catalog,actor,id,profile)
    ? IMPROVED_CRITICAL.threatMin : undefined;
}
