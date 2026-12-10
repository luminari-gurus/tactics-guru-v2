import type { AttackAbility, ContentCatalog } from '../content/types';
import { ownsFighterL4Catalog } from './fighterL4Scope';
import { hasShape, isDenseArray } from './validation';

// An isolated projected profile, not a member of the authored catalog or
// public progression. The same fixed value is paid in accuracy and added in damage.
export const POWER_ATTACK = Object.freeze({
  id: 'ability:power_attack', kind: 'powerAttack', owners: Object.freeze(['fighter'] as const),
  requiredLevel: 4, rangeMin: 1, rangeMax: 1, baseDamage: 2, uphillDamage: 0, trade: 2,
} as const satisfies AttackAbility);

/** No altered or unissued profile grants this action. */
export function isScopedPowerAttack(catalog: ContentCatalog, profile: AttackAbility): boolean {
  return ownsFighterL4Catalog(catalog) && hasShape(profile, Object.keys(POWER_ATTACK)) && isDenseArray(profile.owners, 1) &&
    profile.owners.length === 1 && profile.owners[0] === 'fighter' &&
    profile.id === POWER_ATTACK.id && profile.kind === POWER_ATTACK.kind && profile.requiredLevel === POWER_ATTACK.requiredLevel &&
    profile.rangeMin === POWER_ATTACK.rangeMin && profile.rangeMax === POWER_ATTACK.rangeMax &&
    profile.baseDamage === POWER_ATTACK.baseDamage && profile.uphillDamage === POWER_ATTACK.uphillDamage &&
    profile.trade === POWER_ATTACK.trade;
}
