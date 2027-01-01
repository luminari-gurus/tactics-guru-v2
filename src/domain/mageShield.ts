import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { ContentCatalog, MageShieldAbility } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import type { UnitState } from './types.ts';
import { hasShape } from './validation.ts';

export const MAGE_SHIELD_CANDIDATE = 'class-feat:mage:shield';
export const SYNTHETIC_MAGE_SHIELD = 'synthetic-mage-shield-combat-preview-v1';
export const MAGE_SHIELD = Object.freeze({
  id:'ability:shield', kind:'mageShield', owners:Object.freeze(['mage'] as const), requiredLevel:2,
  rangeMin:0, rangeMax:0, target:'self', shieldBonus:4, turns:2, usesPerBattle:1,
} as const satisfies MageShieldAbility);

const issued = new WeakSet<ContentCatalog>();

/** The selected-ledger projection is the only issuer; this is not a content or replay import. */
export function bindMageShieldCatalog(catalog: ContentCatalog) {
  if (!Object.isFrozen(catalog) || !Object.isFrozen(catalog.abilities) || !Object.hasOwn(catalog.abilities,MAGE_SHIELD.id) ||
      catalog.abilities[MAGE_SHIELD.id] !== MAGE_SHIELD) return;
  const {classFeatBattle} = catalog as ContentCatalog & { readonly classFeatBattle?: unknown };
  if (Object.isFrozen(classFeatBattle) && hasShape(classFeatBattle,['version','mode','runId','revision']) &&
      ((classFeatBattle.mode==='local-dungeon' &&
        (classFeatBattle.version===SYNTHETIC_MAGE_SHIELD || classFeatBattle.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW)) ||
       ((classFeatBattle.mode==='local-dungeon' || classFeatBattle.mode==='short-run') && ownsL10PlaytestCatalog(catalog))))
    issued.add(catalog);
}

export function scopedMageShieldProfile(catalog: ContentCatalog): MageShieldAbility | null {
  return issued.has(catalog) ? MAGE_SHIELD : null;
}

export function activeMageShield(unit: UnitState, catalog: ContentCatalog) {
  return unit.hp > 0 && unit.side==='player' && unit.defId==='mage' && unit.mageShield && unit.mageShield.remaining > 0
    ? scopedMageShieldProfile(catalog) : null;
}

/** Count Mage turns entered since casting, not global round wraps or other units' turns. */
export function mageShieldRemaining(castRound: number, round: number, activeIndex: number, mageIndex: number): 0 | 1 | 2 | null {
  const entered = round - castRound - (activeIndex < mageIndex ? 1 : 0);
  return entered < 0 ? null : entered === 0 ? 2 : entered === 1 ? 1 : 0;
}
export function onMageShieldTurn(unit: UnitState): UnitState {
  const shield = unit.mageShield;
  return shield && shield.remaining > 0 ? { ...unit, mageShield:{ ...shield, remaining:shield.remaining===2?1:0 } } : unit;
}
export function clearDefeatedMageShield(unit: UnitState): UnitState {
  const shield = unit.mageShield;
  return shield && unit.hp===0 && shield.remaining > 0 ? { ...unit, mageShield:{ ...shield, remaining:0 } } : unit;
}
export function removeMageShield(unit: UnitState): UnitState {
  if (!unit.mageShield) return unit;
  const { mageShield, ...rest } = unit;
  return rest;
}
