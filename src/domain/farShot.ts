import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import { attackAbilities } from '../content/abilities.ts';
import type { ContentCatalog } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import { hasShape } from './validation.ts';

export const FAR_SHOT_CANDIDATE='class-feat:ranger:far-shot';
const bow=attackAbilities['ability:high_shot'];
export const FAR_SHOT_HIGH_SHOT=Object.freeze({...bow,owners:Object.freeze([...bow.owners]),rangeMax:6} as const);
const issued=new WeakSet<ContentCatalog>();

/** Only the exact selected, detached witness catalog uses the widened bow profile. */
export function bindSyntheticFarShotCatalog(catalog:ContentCatalog & {readonly classFeatBattle?:unknown;readonly classFeatFarShot?:unknown}) {
  const {classFeatBattle:scope,classFeatFarShot:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) &&
      Object.hasOwn(catalog.abilities,bow.id) && catalog.abilities[bow.id]===FAR_SHOT_HIGH_SHOT &&
      Object.isFrozen(scope) && hasShape(scope,['version','mode','runId','revision']) &&
      (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon' &&
      Object.hasOwn(catalog,'classFeatFarShot') && Object.isFrozen(grant) &&
      hasShape(grant,['checkpointDigest']) && typeof grant.checkpointDigest==='string' &&
      /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest)) issued.add(catalog);
}

export function scopedFarShotHighShot(catalog:ContentCatalog) {
  return issued.has(catalog)?FAR_SHOT_HIGH_SHOT:null;
}

/** The canonical six-tile High Shot variant is reserved, even after a data-only copy. */
export function hasUnissuedFarShot(catalog:ContentCatalog) {
  if (issued.has(catalog)) return false;
  const profile=catalog.abilities[bow.id];
  return Object.hasOwn(catalog,'classFeatFarShot') ||
    (profile?.id===bow.id && profile.kind===bow.kind && profile.rangeMax===FAR_SHOT_HIGH_SHOT.rangeMax);
}
