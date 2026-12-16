import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { ContentCatalog } from '../content/types.ts';
import { contentVersion } from './battle.ts';
import { hasShape } from './validation.ts';

export const LOCAL_CLASS_FEAT_BATTLE_PREVIEW = 'local-class-feat-combat-preview-v1';
const issued = new WeakMap<object, string>();

/** The selected-ledger projection issues this capability; serialized tags alone are not authority. */
export function bindFighterL4Catalog(catalog: ContentCatalog & { readonly classFeatBattle: object }): void {
  issued.set(catalog.classFeatBattle, contentVersion(catalog));
}

export function ownsFighterL4Catalog(catalog: ContentCatalog): boolean {
  if (!Object.hasOwn(catalog, 'classFeatBattle')) return false;
  const { classFeatBattle } = catalog as ContentCatalog & { readonly classFeatBattle: unknown };
  return hasShape(classFeatBattle, ['version','mode','runId','revision']) &&
    (classFeatBattle.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && classFeatBattle.mode === 'local-dungeon' &&
    issued.get(classFeatBattle) === contentVersion(catalog);
}
