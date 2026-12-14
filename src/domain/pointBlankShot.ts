import { scopedFarShotHighShot } from './farShot.ts';
import { attackAbilities } from '../content/abilities.ts';
import type { Ability, ContentCatalog } from '../content/types.ts';
import { MANYSHOT, scopedManyshotProfile } from './manyshot.ts';
import { ownsRangerL4Catalog } from './rangerL4Scope.ts';
import { RAPID_SHOT, ownsScopedRapidShot } from './rapidShot.ts';
import type { UnitState } from './types.ts';

const HIGH_SHOT = attackAbilities['ability:high_shot'];
export const POINT_BLANK_SHOT = Object.freeze({
  id:'class-feat:ranger:point-blank-shot', owner:'ranger', abilityId:HIGH_SHOT.id,
  minDistance:2, maxDistance:3, bonus:1,
} as const);
export function supportsPointBlankShot(profile: Ability | undefined): boolean {
  return profile?.kind === HIGH_SHOT.kind && profile.id === HIGH_SHOT.id &&
    profile.owners.length === 1 && profile.owners[0] === POINT_BLANK_SHOT.owner && profile.requiredLevel === undefined &&
    profile.rangeMin === HIGH_SHOT.rangeMin && profile.rangeMax === HIGH_SHOT.rangeMax &&
    profile.baseDamage === HIGH_SHOT.baseDamage && profile.uphillDamage === HIGH_SHOT.uphillDamage;
}

export function ownsScopedPointBlankShot(catalog: ContentCatalog): boolean {
  return Object.hasOwn(catalog,'classFeatPassive') && ownsRangerL4Catalog(catalog);
}

/** Only the approved bow attacks qualify, not every action with range. */
export function pointBlankShotBonus(catalog: ContentCatalog, actor: UnitState, abilityId: string,
  profile: Ability, distance: number): 0 | 1 {
  if (actor.side !== 'player' || actor.defId !== POINT_BLANK_SHOT.owner ||
      distance < POINT_BLANK_SHOT.minDistance || distance > POINT_BLANK_SHOT.maxDistance ||
      (abilityId !== POINT_BLANK_SHOT.abilityId && abilityId !== RAPID_SHOT.id && abilityId !== MANYSHOT.id) ||
      !ownsScopedPointBlankShot(catalog)) return 0;
  const bow = abilityId === POINT_BLANK_SHOT.abilityId ? supportsPointBlankShot(profile) || profile===scopedFarShotHighShot(catalog)
    : abilityId === RAPID_SHOT.id ? profile.kind === RAPID_SHOT.kind && ownsScopedRapidShot(catalog)
    : profile === scopedManyshotProfile(catalog);
  return bow ? POINT_BLANK_SHOT.bonus : 0;
}
