import type { ContentCatalog, FalseLifeAbility } from '../content/types.ts';
import type { UnitState } from './types.ts';
import { hasShape } from './validation.ts';

export const FALSE_LIFE_CANDIDATE = 'class-feat:mage:false-life';
export const SYNTHETIC_FALSE_LIFE = 'synthetic-false-life-combat-preview-v1';
export const FALSE_LIFE = Object.freeze({
  id:'ability:false_life', kind:'falseLife', owners:Object.freeze(['mage'] as const), requiredLevel:4,
  rangeMin:0, rangeMax:0, target:'self', usesPerBattle:1, die:10, levelBonusCap:10,
} as const satisfies FalseLifeAbility);

const issued = new WeakMap<ContentCatalog,number>();

/** Only the selected synthetic ledger's exact catalog can issue a timed battle pool. */
export function bindFalseLifeCatalog(catalog: ContentCatalog) {
  const {classFeatBattle:scope} = catalog as ContentCatalog & { readonly classFeatBattle?: unknown };
  const starter = catalog.abilities['ability:magic_missile'];
  if (!Object.isFrozen(catalog) || !Object.isFrozen(catalog.abilities) ||
      !Object.hasOwn(catalog.abilities,FALSE_LIFE.id) || catalog.abilities[FALSE_LIFE.id]!==FALSE_LIFE ||
      !Object.isFrozen(scope) || !hasShape(scope,['version','mode','runId','revision','checkpointDigest']) ||
      scope.version!==SYNTHETIC_FALSE_LIFE || scope.mode!=='local-dungeon' ||
      typeof scope.checkpointDigest!=='string' || !/^sha256:[a-f0-9]{64}$/.test(scope.checkpointDigest) ||
      starter?.kind!=='magicMissile' || !Number.isSafeInteger(starter.casterLevel) || starter.casterLevel<4 || starter.casterLevel>20) return;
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
