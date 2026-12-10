import { attackAbilities } from '../content/abilities';
import type { AttackAbility, ContentCatalog } from '../content/types';
import { contentVersion } from './battle';
import { hasShape, isDenseArray } from './validation';

const BOW = attackAbilities['ability:high_shot'];
export const RAPID_SHOT = Object.freeze({
  id:'ability:rapid_shot', kind:'rapidShot', owners:Object.freeze(['ranger'] as const),
  requiredLevel:4, rangeMin:BOW.rangeMin, rangeMax:BOW.rangeMax, baseDamage:BOW.baseDamage,
  uphillDamage:0, attackPenalty:2,
} as const satisfies AttackAbility);
export const RAPID_SHOT_CANDIDATE = 'class-feat:ranger:rapid-shot';
export const RAPID_SHOT_PREVIEW = 'synthetic-rapid-shot-combat-preview-v1';
const issued = new WeakMap<object, string>();

export function bindSyntheticRapidShot(catalog: ContentCatalog & { readonly classFeatBattle:object }): void {
  issued.set(catalog.classFeatBattle,contentVersion(catalog));
}

/** An authorized tag alone is not enough without its exact issued profile and rules hash. */
export function ownsSyntheticRapidShot(catalog: ContentCatalog): boolean {
  if (!Object.hasOwn(catalog,'classFeatBattle') || !Object.hasOwn(catalog.abilities,RAPID_SHOT.id)) return false;
  const {classFeatBattle} = catalog as ContentCatalog & {readonly classFeatBattle:unknown};
  if (!hasShape(classFeatBattle,['version','mode','runId','revision']) ||
      classFeatBattle.version !== RAPID_SHOT_PREVIEW || classFeatBattle.mode !== 'local-dungeon' ||
      issued.get(classFeatBattle) !== contentVersion(catalog)) return false;
  const profile = catalog.abilities[RAPID_SHOT.id];
  return profile?.kind === RAPID_SHOT.kind && hasShape(profile,Object.keys(RAPID_SHOT)) &&
    profile.id === RAPID_SHOT.id && isDenseArray(profile.owners,1) &&
    profile.owners.length === 1 && profile.owners[0] === 'ranger' && profile.requiredLevel === RAPID_SHOT.requiredLevel &&
    profile.rangeMin === RAPID_SHOT.rangeMin && profile.rangeMax === RAPID_SHOT.rangeMax &&
    profile.baseDamage === RAPID_SHOT.baseDamage && profile.uphillDamage === RAPID_SHOT.uphillDamage &&
    profile.attackPenalty === RAPID_SHOT.attackPenalty;
}
