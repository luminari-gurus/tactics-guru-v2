import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { ContentCatalog } from '../content/types';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import type { UnitState } from './types';
import { hasShape } from './validation';

export const SPRING_ATTACK_CANDIDATE='class-feat:fighter:spring-attack';
type ScopedCatalog=ContentCatalog & {readonly classFeatBattle?:unknown;readonly classFeatSpringAttack?:unknown};
const issued=new WeakSet<ContentCatalog>();

export function bindSpringAttackCatalog(catalog:ScopedCatalog) {
  const {classFeatBattle:scope,classFeatSpringAttack:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.hasOwn(catalog,'classFeatSpringAttack') && Object.isFrozen(grant) &&
      hasShape(grant,['checkpointDigest']) && typeof grant.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest) &&
      Object.isFrozen(scope) && hasShape(scope,['version','mode','runId','revision']) &&
      (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon') issued.add(catalog);
}

export function ownsSpringAttackCatalog(catalog:ContentCatalog) {
  return issued.has(catalog);
}

export function clearSpringAttackUse(unit:UnitState):UnitState {
  if (!unit.springAttackUsed) return unit;
  const {springAttackUsed,...rest}=unit;
  return rest;
}
