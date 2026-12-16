import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { AbilityId, ContentCatalog } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import type { UnitState } from './types.ts';
import { hasShape } from './validation.ts';

export const CLEAVE_CANDIDATE = 'class-feat:fighter:cleave';
export const CLEAVE = Object.freeze({ id:CLEAVE_CANDIDATE, owner:'fighter', range:1, followUps:1 } as const);

const issued = new WeakSet<ContentCatalog>();
type CleaveCatalog = ContentCatalog & { readonly classFeatCleave?: unknown; readonly classFeatBattle?: unknown };

/** Only the reviewed selected-ledger projection issues the exact in-memory catalog. */
export function bindCleaveCatalog(catalog: CleaveCatalog) {
  const scope=catalog.classFeatBattle;
  if (Object.isFrozen(catalog) && Object.hasOwn(catalog,'classFeatCleave') && catalog.classFeatCleave===CLEAVE &&
      Object.isFrozen(scope) && hasShape(scope,['version','mode','runId','revision']) &&
      (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon') issued.add(catalog);
}
export function ownsCleaveCatalog(catalog: ContentCatalog): boolean {
  return issued.has(catalog);
}

export function canCleave(catalog: ContentCatalog, actor: UnitState, ability: AbilityId): boolean {
  if (!ownsCleaveCatalog(catalog) || actor.side!=='player' || actor.defId!==CLEAVE.owner || actor.hp===0) return false;
  const profile=catalog.abilities[ability];
  // Only the verified Fighter's cardinal weapon strikes, not control, spells,
  // ranged profiles or similar-looking attacks added to a fixture.
  return profile?.rangeMin===CLEAVE.range && profile.rangeMax===CLEAVE.range &&
    (ability==='ability:basic_attack' && profile.kind==='attack' ||
      ability==='ability:guarded_strike' && profile.kind==='guardedAttack' ||
      ability==='ability:power_attack' && profile.kind==='powerAttack');
}
