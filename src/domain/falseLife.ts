import type { ContentCatalog, FalseLifeAbility } from '../content/types.ts';
import type { UnitState } from './types.ts';
import { matchesMageL4Grant } from './mageL4Scope.ts';

export const FALSE_LIFE_CANDIDATE = 'class-feat:mage:false-life';
export const FALSE_LIFE = Object.freeze({
  id:'ability:false_life', kind:'falseLife', owners:Object.freeze(['mage'] as const), requiredLevel:4,
  rangeMin:0, rangeMax:0, target:'self', usesPerBattle:1, die:10, levelBonusCap:10,
} as const satisfies FalseLifeAbility);

const issued = new WeakMap<ContentCatalog,number>();

/** Only the exact selected ledger can issue the battle pool. */
export function bindFalseLifeCatalog(catalog: ContentCatalog) {
  const starter = catalog.abilities['ability:magic_missile'];
  if (!Object.hasOwn(catalog.abilities,FALSE_LIFE.id) || catalog.abilities[FALSE_LIFE.id]!==FALSE_LIFE ||
      !matchesMageL4Grant(catalog,FALSE_LIFE.id) || starter?.kind!=='magicMissile' ||
      !Number.isSafeInteger(starter.casterLevel) || starter.casterLevel<4 || starter.casterLevel>20) return;
  issued.set(catalog,Math.min(FALSE_LIFE.levelBonusCap,starter.casterLevel));
}

export function scopedFalseLifeBonus(catalog: ContentCatalog): number | undefined {
  return issued.get(catalog);
}

export function removeFalseLife(unit: UnitState): UnitState {
  if (unit.falseLifeHp===undefined) return unit;
  const {falseLifeHp,...rest}=unit;
  return rest;
}
