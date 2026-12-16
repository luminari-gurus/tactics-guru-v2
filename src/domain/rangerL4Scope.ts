import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { ContentCatalog } from '../content/types.ts';
import { contentVersion } from './battle.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import { hasShape } from './validation.ts';

const issued = new WeakMap<object, string>();

/** Only the reviewed selected-ledger projection can issue this live catalog capability. */
export function bindRangerL4Catalog(catalog: ContentCatalog & { readonly classFeatBattle:object }): void {
  issued.set(catalog.classFeatBattle,contentVersion(catalog));
}

export function ownsRangerL4Catalog(catalog: ContentCatalog): boolean {
  if (!Object.hasOwn(catalog,'classFeatBattle')) return false;
  const {classFeatBattle} = catalog as ContentCatalog & {readonly classFeatBattle:unknown};
  return hasShape(classFeatBattle,['version','mode','runId','revision']) &&
    (classFeatBattle.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && classFeatBattle.mode === 'local-dungeon' &&
    issued.get(classFeatBattle) === contentVersion(catalog);
}
