import type { ContentCatalog, TotalDefenseAbility } from '../content/types.ts';
import { ownsFighterL4Catalog } from './fighterL4Scope.ts';
import type { UnitState } from './types.ts';
import { hasShape, isDenseArray } from './validation.ts';

export const TOTAL_DEFENSE = Object.freeze({
  id:'ability:total_defense', kind:'totalDefense', owners:Object.freeze(['fighter'] as const),
  requiredLevel:4, rangeMin:0, rangeMax:0, target:'self', dodgeBonus:4,
} as const satisfies TotalDefenseAbility);

export function scopedTotalDefenseProfile(catalog: ContentCatalog): TotalDefenseAbility | null {
  if (!ownsFighterL4Catalog(catalog) || !Object.hasOwn(catalog.abilities, TOTAL_DEFENSE.id)) return null;
  const profile = catalog.abilities[TOTAL_DEFENSE.id];
  return profile?.kind === TOTAL_DEFENSE.kind && hasShape(profile as unknown,Object.keys(TOTAL_DEFENSE)) && profile.id === TOTAL_DEFENSE.id &&
    isDenseArray(profile.owners,1) && profile.owners.length === 1 && profile.owners[0] === 'fighter' &&
    profile.requiredLevel === TOTAL_DEFENSE.requiredLevel && profile.rangeMin === TOTAL_DEFENSE.rangeMin &&
    profile.rangeMax === TOTAL_DEFENSE.rangeMax && profile.target === TOTAL_DEFENSE.target && profile.dodgeBonus === TOTAL_DEFENSE.dodgeBonus
    ? profile : null;
}

export function activeTotalDefense(unit: UnitState, catalog: ContentCatalog): TotalDefenseAbility | null {
  return unit.totalDefense === true && unit.hp > 0 && unit.side === 'player' && unit.defId === 'fighter'
    ? scopedTotalDefenseProfile(catalog) : null;
}
