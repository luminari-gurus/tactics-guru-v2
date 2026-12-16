import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { AbilityId, ContentCatalog } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import { hasShape } from './validation.ts';

/** Check the authority's separate selected-action marker without changing existing class scopes. */
export function matchesMageL4Grant(catalog: ContentCatalog, abilityId: AbilityId): boolean {
  const {classFeatBattle:scope,classFeatMageL4:grant}=catalog as ContentCatalog & {
    readonly classFeatBattle?:unknown; readonly classFeatMageL4?:unknown;
  };
  return Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) &&
    Object.hasOwn(catalog,'classFeatMageL4') && Object.isFrozen(grant) && hasShape(grant,['abilityId','checkpointDigest']) &&
    (grant.abilityId===abilityId || ownsL10PlaytestCatalog(catalog)) && typeof grant.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest) &&
    Object.isFrozen(scope) && hasShape(scope,['version','mode','runId','revision']) &&
    (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon';
}
