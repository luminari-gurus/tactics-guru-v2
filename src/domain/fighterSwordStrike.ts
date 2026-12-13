import type { Ability, AbilityId, ContentCatalog } from '../content/types';
import type { UnitState } from './types';

/** These exact cardinal Fighter sword profiles share passive weapon effects. */
export function isFighterSwordStrike(catalog:ContentCatalog,actor:UnitState,id:AbilityId,profile:Ability):boolean {
  if (actor.side!=='player' || actor.defId!=='fighter' || actor.hp===0 ||
      !Object.hasOwn(catalog.abilities,id) || catalog.abilities[id]!==profile || profile.id!==id ||
      !profile.owners.includes('fighter') || profile.rangeMin!==1 || profile.rangeMax!==1) return false;
  return id==='ability:basic_attack' && profile.kind==='attack' ||
    id==='ability:guarded_strike' && profile.kind==='guardedAttack' ||
    id==='ability:power_attack' && profile.kind==='powerAttack';
}
