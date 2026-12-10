import { attackAbilities } from '../content/abilities';
import type { Ability, ContentCatalog } from '../content/types';
import { contentVersion } from './battle';
import type { UnitState } from './types';
import { hasShape } from './validation';

const HIGH_SHOT = attackAbilities['ability:high_shot'];
export const POINT_BLANK_SHOT = Object.freeze({
  id:'class-feat:ranger:point-blank-shot', owner:'ranger', abilityId:HIGH_SHOT.id,
  minDistance:2, maxDistance:3, bonus:1,
} as const);
export const POINT_BLANK_SHOT_PREVIEW = 'synthetic-point-blank-shot-combat-preview-v1';

const issued = new WeakMap<object, string>();
type PointBlankCatalog = ContentCatalog & { readonly classFeatBattle: object; readonly classFeatPassive: typeof POINT_BLANK_SHOT };

export function supportsPointBlankShot(profile: Ability | undefined): boolean {
  return profile?.kind === HIGH_SHOT.kind && profile.id === HIGH_SHOT.id &&
    profile.owners.length === 1 && profile.owners[0] === POINT_BLANK_SHOT.owner && profile.requiredLevel === undefined &&
    profile.rangeMin === HIGH_SHOT.rangeMin && profile.rangeMax === HIGH_SHOT.rangeMax &&
    profile.baseDamage === HIGH_SHOT.baseDamage && profile.uphillDamage === HIGH_SHOT.uphillDamage;
}

/** Called only for the isolated projection of the independently reviewed selected ledger. */
export function bindSyntheticPointBlankShot(catalog: PointBlankCatalog): void {
  issued.set(catalog.classFeatBattle,contentVersion(catalog));
}

export function ownsSyntheticPointBlankShot(catalog: ContentCatalog): boolean {
  if (!Object.hasOwn(catalog,'classFeatBattle') || !Object.hasOwn(catalog,'classFeatPassive')) return false;
  const {classFeatBattle} = catalog as ContentCatalog & {readonly classFeatBattle:unknown};
  return hasShape(classFeatBattle,['version','mode','runId','revision']) &&
    classFeatBattle.version === POINT_BLANK_SHOT_PREVIEW && classFeatBattle.mode === 'local-dungeon' &&
    issued.get(classFeatBattle) === contentVersion(catalog);
}

/** A named bow profile, not every attack that happens to have a long range. */
export function syntheticPointBlankBonus(catalog: ContentCatalog, actor: UnitState, abilityId: string,
  profile: Ability, distance: number): 0 | 1 {
  if (actor.side !== 'player' || actor.defId !== POINT_BLANK_SHOT.owner || abilityId !== POINT_BLANK_SHOT.abilityId ||
      distance < POINT_BLANK_SHOT.minDistance || distance > POINT_BLANK_SHOT.maxDistance ||
      !supportsPointBlankShot(profile) || !ownsSyntheticPointBlankShot(catalog)) return 0;
  return POINT_BLANK_SHOT.bonus;
}
