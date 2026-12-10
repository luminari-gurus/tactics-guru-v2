import { attackAbilities } from '../content/abilities.ts';
import type { AttackAbility, ContentCatalog } from '../content/types.ts';
import { ownsRangerL4Catalog } from './rangerL4Scope.ts';
import { hasShape, isDenseArray } from './validation.ts';

const BOW = attackAbilities['ability:high_shot'];
export const RAPID_SHOT = Object.freeze({
  id:'ability:rapid_shot', kind:'rapidShot', owners:Object.freeze(['ranger'] as const),
  requiredLevel:4, rangeMin:BOW.rangeMin, rangeMax:BOW.rangeMax, baseDamage:BOW.baseDamage,
  uphillDamage:0, attackPenalty:2,
} as const satisfies AttackAbility);
export const RAPID_SHOT_CANDIDATE = 'class-feat:ranger:rapid-shot';

/** Only an issued scope with the exact approved active profile admits this action. */
export function ownsScopedRapidShot(catalog: ContentCatalog): boolean {
  if (!ownsRangerL4Catalog(catalog) || !Object.hasOwn(catalog.abilities,RAPID_SHOT.id)) return false;
  const profile = catalog.abilities[RAPID_SHOT.id];
  return profile?.kind === RAPID_SHOT.kind && hasShape(profile,Object.keys(RAPID_SHOT)) &&
    profile.id === RAPID_SHOT.id && isDenseArray(profile.owners,1) &&
    profile.owners.length === 1 && profile.owners[0] === 'ranger' && profile.requiredLevel === RAPID_SHOT.requiredLevel &&
    profile.rangeMin === RAPID_SHOT.rangeMin && profile.rangeMax === RAPID_SHOT.rangeMax &&
    profile.baseDamage === RAPID_SHOT.baseDamage && profile.uphillDamage === RAPID_SHOT.uphillDamage &&
    profile.attackPenalty === RAPID_SHOT.attackPenalty;
}
