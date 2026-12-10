import type { AttackAbility, ContentCatalog } from '../content/types';
import { contentVersion } from './battle';
import { hasShape, isDenseArray } from './validation';

// An isolated projected profile, not a member of the authored catalog or
// public progression. The same fixed value is paid in accuracy and added in damage.
export const POWER_ATTACK = Object.freeze({
  id: 'ability:power_attack', kind: 'powerAttack', owners: Object.freeze(['fighter'] as const),
  requiredLevel: 4, rangeMin: 1, rangeMax: 1, baseDamage: 2, uphillDamage: 0, trade: 2,
} as const satisfies AttackAbility);
export const POWER_ATTACK_PREVIEW = 'synthetic-power-attack-combat-preview-v1';

const issuedScopes = new WeakMap<object, string>();

/** Bind only a completed, selected-ledger projection. The serialized tag is not authority. */
export function bindSyntheticPowerAttackCatalog(catalog: ContentCatalog & { readonly classFeatBattle: object }): void {
  issuedScopes.set(catalog.classFeatBattle, contentVersion(catalog));
}

/** No altered or untagged authored profile grants this test-only action. */
export function isSyntheticPowerAttack(catalog: ContentCatalog, profile: AttackAbility): boolean {
  if (!Object.hasOwn(catalog, 'classFeatBattle') ||
      !hasShape(profile, Object.keys(POWER_ATTACK)) || !isDenseArray(profile.owners, 1) ||
      profile.owners.length !== 1 || profile.owners[0] !== 'fighter' ||
      profile.id !== POWER_ATTACK.id || profile.kind !== POWER_ATTACK.kind || profile.requiredLevel !== POWER_ATTACK.requiredLevel ||
      profile.rangeMin !== POWER_ATTACK.rangeMin || profile.rangeMax !== POWER_ATTACK.rangeMax ||
      profile.baseDamage !== POWER_ATTACK.baseDamage || profile.uphillDamage !== POWER_ATTACK.uphillDamage ||
      profile.trade !== POWER_ATTACK.trade) return false;
  const { classFeatBattle } = catalog as ContentCatalog & { readonly classFeatBattle: unknown };
  return hasShape(classFeatBattle, ['version','mode','runId','revision']) &&
    classFeatBattle.version === POWER_ATTACK_PREVIEW && classFeatBattle.mode === 'local-dungeon' &&
    issuedScopes.get(classFeatBattle) === contentVersion(catalog);
}
