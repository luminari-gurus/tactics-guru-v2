import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { BarkskinAbility, ContentCatalog } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import type { UnitState } from './types.ts';
import { hasShape } from './validation.ts';

export const BARKSKIN_CANDIDATE = 'class-feat:ranger:barkskin';
export const BARKSKIN = Object.freeze({
  id:'ability:barkskin', kind:'barkskin', owners:Object.freeze(['ranger'] as const), requiredLevel:8,
  rangeMin:0, rangeMax:1, target:'allied', naturalArmorBonus:2, usesPerBattle:1, duration:'encounter',
} as const satisfies BarkskinAbility);

const issued = new WeakSet<ContentCatalog>();

/** Only the exact selected-ledger preview binds the checkpoint-scoped catalog. */
export function bindBarkskinCatalog(catalog: ContentCatalog & { readonly classFeatBattle?: unknown; readonly classFeatBarkskin?: unknown }) {
  const {classFeatBattle:scope,classFeatBarkskin:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) && Object.hasOwn(catalog.abilities,BARKSKIN.id) &&
      catalog.abilities[BARKSKIN.id]===BARKSKIN && Object.isFrozen(scope) &&
      hasShape(scope,['version','mode','runId','revision']) && (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon' &&
      Object.hasOwn(catalog,'classFeatBarkskin') && Object.isFrozen(grant) && hasShape(grant,['checkpointDigest']) &&
      typeof grant.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest)) issued.add(catalog);
}

export function scopedBarkskinProfile(catalog: ContentCatalog): BarkskinAbility | null {
  return issued.has(catalog) ? BARKSKIN : null;
}

export function barkskinArmor(unit: UnitState, catalog: ContentCatalog): number {
  return unit.hp>0 && unit.side==='player' && unit.barkskinFrom!==undefined
    ? scopedBarkskinProfile(catalog)?.naturalArmorBonus ?? 0 : 0;
}

export function removeBarkskinBonus(unit: UnitState): UnitState {
  if (unit.barkskinFrom===undefined) return unit;
  const {barkskinFrom,...rest}=unit;
  return rest;
}

export function clearBarkskin(unit: UnitState): UnitState {
  const unarmored=removeBarkskinBonus(unit);
  if (unarmored.barkskinCastRound===undefined) return unarmored;
  const {barkskinCastRound,...rest}=unarmored;
  return rest;
}
