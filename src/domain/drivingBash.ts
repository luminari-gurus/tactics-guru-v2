import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { ContentCatalog, DrivingBashAbility } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import { hasShape } from './validation.ts';

export const DRIVING_BASH_CANDIDATE = 'class-feat:fighter:driving-bash';
export const DRIVING_BASH = Object.freeze({
  id:'ability:driving_bash', kind:'drivingBash', owners:Object.freeze(['fighter'] as const), requiredLevel:6,
  rangeMin:1, rangeMax:1, target:'hostile', contest:'opposedPower',
} as const satisfies DrivingBashAbility);

const issued = new WeakSet<ContentCatalog>();

/** Only the reviewed selected-ledger projection issues the exact in-memory catalog. */
export function bindDrivingBashCatalog(catalog: ContentCatalog & { readonly classFeatBattle?: unknown }) {
  const scope=catalog.classFeatBattle;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) && Object.hasOwn(catalog.abilities,DRIVING_BASH.id) &&
      catalog.abilities[DRIVING_BASH.id]===DRIVING_BASH && Object.isFrozen(scope) &&
      hasShape(scope,['version','mode','runId','revision']) &&
      (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon') issued.add(catalog);
}
export function scopedDrivingBashProfile(catalog: ContentCatalog): DrivingBashAbility | null {
  return issued.has(catalog) ? DRIVING_BASH : null;
}
