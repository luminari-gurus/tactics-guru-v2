import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { HasteAbility, ContentCatalog } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import type { UnitState } from './types.ts';
import { hasShape } from './validation.ts';

export const HASTE_CANDIDATE = 'class-feat:mage:haste';
export const HASTE = Object.freeze({
  id:'ability:haste', kind:'haste', owners:Object.freeze(['mage'] as const), requiredLevel:6,
  rangeMin:0, rangeMax:4, target:'allied', usesPerBattle:1, turns:2, movementBonus:2, attackBonus:1, armorBonus:1,
} as const satisfies HasteAbility);

const issued = new WeakSet<ContentCatalog>();

/** Only the exact selected-ledger preview binds the checkpoint-scoped catalog. */
export function bindHasteCatalog(catalog: ContentCatalog & { readonly classFeatBattle?: unknown; readonly classFeatHaste?: unknown }) {
  const {classFeatBattle:scope,classFeatHaste:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) && Object.hasOwn(catalog.abilities,HASTE.id) &&
      catalog.abilities[HASTE.id]===HASTE && Object.isFrozen(scope) &&
      hasShape(scope,['version','mode','runId','revision']) && (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon' &&
      Object.hasOwn(catalog,'classFeatHaste') && Object.isFrozen(grant) && hasShape(grant,['checkpointDigest']) &&
      typeof grant.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest)) issued.add(catalog);
}

export function scopedHasteProfile(catalog: ContentCatalog): HasteAbility | null {
  return issued.has(catalog) ? HASTE : null;
}

export function activeHaste(unit: UnitState, catalog: ContentCatalog) {
  return unit.hp>0 && unit.side==='player' && unit.haste ? scopedHasteProfile(catalog) : null;
}

/** Initiative never drops a defeated slot. Self and earlier recipients start next round. */
export function hasteTurnsEntered(caster:UnitState, initiative:readonly unknown[], round:number, activeIndex:number):number|null {
  if (!caster.hasteCast) return null;
  const target=initiative.indexOf(caster.hasteCast.targetId);
  const start=caster.hasteCast.castRound + (target<=initiative.indexOf(caster.id) ? 1 : 0);
  return round-start-(activeIndex<target ? 1 : 0);
}

export function hasteInEffect(caster:UnitState, initiative:readonly unknown[], round:number,activeIndex:number) {
  const elapsed=hasteTurnsEntered(caster,initiative,round,activeIndex);
  return elapsed!==null && elapsed>=0 && elapsed<HASTE.turns;
}

export function closeStrikeWindow(unit:UnitState):UnitState {
  return unit.haste==='strikeReady' ? {...unit,haste:'active'} : unit;
}

export function removeHasteBonus(unit:UnitState):UnitState {
  if (!unit.haste) return unit;
  const {haste,...rest}=unit;
  return rest;
}

export function clearHaste(unit:UnitState):UnitState {
  const recipient=removeHasteBonus(unit);
  if (!recipient.hasteCast) return recipient;
  const {hasteCast,...rest}=recipient;
  return rest;
}
