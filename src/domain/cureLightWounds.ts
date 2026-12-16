import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { ContentCatalog, CureLightWoundsAbility } from '../content/types';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import type { UnitState } from './types';
import { hasShape } from './validation';

export const CURE_LIGHT_WOUNDS_CANDIDATE='class-feat:ranger:cure-light-wounds';
export const CURE_LIGHT_WOUNDS=Object.freeze({
  id:'ability:cure_light_wounds',kind:'cureLightWounds',owners:Object.freeze(['ranger'] as const),requiredLevel:10,
  rangeMin:0,rangeMax:1,target:'allied',usesPerBattle:1,die:8,bonus:5,
} as const satisfies CureLightWoundsAbility);
const issued=new WeakSet<ContentCatalog>();

export function bindSyntheticCureLightWoundsCatalog(catalog:ContentCatalog & {readonly classFeatBattle?:unknown;readonly classFeatCureLightWounds?:unknown}) {
  const {classFeatBattle:scope,classFeatCureLightWounds:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) && Object.hasOwn(catalog.abilities,CURE_LIGHT_WOUNDS.id) &&
      catalog.abilities[CURE_LIGHT_WOUNDS.id]===CURE_LIGHT_WOUNDS && Object.isFrozen(scope) &&
      hasShape(scope,['version','mode','runId','revision']) && (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) &&
      scope.mode==='local-dungeon' && Object.hasOwn(catalog,'classFeatCureLightWounds') && Object.isFrozen(grant) &&
      hasShape(grant,['checkpointDigest']) && typeof grant.checkpointDigest==='string' &&
      /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest)) issued.add(catalog);
}
export function scopedCureLightWoundsProfile(catalog:ContentCatalog) {
  return issued.has(catalog)?CURE_LIGHT_WOUNDS:null;
}

export function clearCureLightWounds(unit:UnitState):UnitState {
  if (unit.cureLightWoundsCastRound===undefined) return unit;
  const {cureLightWoundsCastRound,...rest}=unit;
  return rest;
}
