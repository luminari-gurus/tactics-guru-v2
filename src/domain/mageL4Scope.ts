import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { AbilityId, ContentCatalog } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import { hasShape } from './validation.ts';

// The paired grant belongs to the exact projected catalog. Reload reissues it
// from the selected ledger, never from a copied or serialized marker.
const pairs = new WeakSet<ContentCatalog>();
export function withRankedMagePair<T extends ContentCatalog & { readonly productionEncounter: string }>(catalog: T) {
  const paired = Object.freeze({ ...catalog, classFeatMageL4: Object.freeze({
    version: 'ranked-mage-l4-pair-v1', checkpointDigest: catalog.productionEncounter,
  }) });
  pairs.add(paired);
  return paired;
}

/** Check the authority's separate selected-action marker without changing existing class scopes. */
export function matchesMageL4Grant(catalog: ContentCatalog, abilityId: AbilityId): boolean {
  const {classFeatBattle:scope,classFeatMageL4:grant,productionEncounter}=catalog as ContentCatalog & {
    readonly classFeatBattle?:unknown; readonly classFeatMageL4?:unknown; readonly productionEncounter?:unknown;
  };
  if (pairs.has(catalog)) {
    return Object.isFrozen(catalog.abilities) && hasShape(grant, ['version','checkpointDigest']) &&
      typeof productionEncounter === 'string' && /^sha256:[a-f0-9]{64}$/.test(productionEncounter) &&
      grant.checkpointDigest === productionEncounter &&
      catalog.abilities['ability:false_life']?.kind === 'falseLife' &&
      catalog.abilities['ability:scorching_ray']?.kind === 'scorchingRay' &&
      (abilityId === 'ability:false_life' || abilityId === 'ability:scorching_ray') &&
      Object.isFrozen(scope) && hasShape(scope, ['version','mode','runId','revision']) &&
      scope.version === LOCAL_CLASS_FEAT_BATTLE_PREVIEW && scope.mode === 'local-dungeon';
  }
  return Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) &&
    Object.hasOwn(catalog,'classFeatMageL4') && Object.isFrozen(grant) && hasShape(grant,['abilityId','checkpointDigest']) &&
    (grant.abilityId===abilityId || ownsL10PlaytestCatalog(catalog)) && typeof grant.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest) &&
    Object.isFrozen(scope) && hasShape(scope,['version','mode','runId','revision']) &&
    (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon';
}
