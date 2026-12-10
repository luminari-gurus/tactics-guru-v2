import type { ContentCatalog, TotalDefenseAbility } from '../content/types';
import { contentVersion } from './battle';
import { hasShape, isDenseArray } from './validation';

export const TOTAL_DEFENSE = Object.freeze({
  id:'ability:total_defense', kind:'totalDefense', owners:Object.freeze(['fighter'] as const),
  requiredLevel:4, rangeMin:0, rangeMax:0, target:'self', dodgeBonus:4,
} as const satisfies TotalDefenseAbility);
export const TOTAL_DEFENSE_PREVIEW = 'synthetic-total-defense-combat-preview-v1';

const issuedScopes = new WeakMap<object, string>();

/** Only a complete selected-ledger projection can issue a usable synthetic scope. */
export function bindSyntheticTotalDefenseCatalog(catalog: ContentCatalog & { readonly classFeatBattle: object }): void {
  issuedScopes.set(catalog.classFeatBattle,contentVersion(catalog));
}

export function syntheticTotalDefenseProfile(catalog: ContentCatalog): TotalDefenseAbility | null {
  if (!Object.hasOwn(catalog, 'classFeatBattle') || !Object.hasOwn(catalog.abilities, TOTAL_DEFENSE.id)) return null;
  const { classFeatBattle } = catalog as ContentCatalog & { readonly classFeatBattle: unknown };
  if (!hasShape(classFeatBattle,['version','mode','runId','revision']) ||
      classFeatBattle.version !== TOTAL_DEFENSE_PREVIEW || classFeatBattle.mode !== 'local-dungeon' ||
      issuedScopes.get(classFeatBattle) !== contentVersion(catalog)) return null;
  const profile = catalog.abilities[TOTAL_DEFENSE.id];
  return profile?.kind === TOTAL_DEFENSE.kind && hasShape(profile as unknown,Object.keys(TOTAL_DEFENSE)) && profile.id === TOTAL_DEFENSE.id &&
    isDenseArray(profile.owners,1) && profile.owners.length === 1 && profile.owners[0] === 'fighter' &&
    profile.requiredLevel === TOTAL_DEFENSE.requiredLevel && profile.rangeMin === TOTAL_DEFENSE.rangeMin &&
    profile.rangeMax === TOTAL_DEFENSE.rangeMax && profile.target === TOTAL_DEFENSE.target && profile.dodgeBonus === TOTAL_DEFENSE.dodgeBonus
    ? profile : null;
}
