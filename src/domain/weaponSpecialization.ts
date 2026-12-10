import type { Ability, AbilityId, ContentCatalog } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import type { UnitState } from './types.ts';
import { hasShape } from './validation.ts';

export const WEAPON_SPECIALIZATION = Object.freeze({
  id:'class-feat:fighter:weapon-specialization', owner:'fighter', damageBonus:2,
} as const);

type SpecializationCatalog = ContentCatalog & {
  readonly classFeatWeaponSpecialization?: unknown; readonly classFeatBattle?: unknown;
};
const issued = new WeakSet<ContentCatalog>();

/** Only the reviewed selected-ledger projection issues this passive. */
export function bindWeaponSpecializationCatalog(catalog: SpecializationCatalog) {
  const {classFeatBattle:scope,classFeatWeaponSpecialization:passive}=catalog;
  if (Object.isFrozen(catalog) && Object.hasOwn(catalog,'classFeatWeaponSpecialization') &&
      Object.isFrozen(passive) && hasShape(passive,['profile','checkpointDigest']) && passive.profile===WEAPON_SPECIALIZATION &&
      typeof passive.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(passive.checkpointDigest) &&
      Object.isFrozen(scope) && hasShape(scope,['version','mode','runId','revision']) &&
      scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW && scope.mode==='local-dungeon') issued.add(catalog);
}

export function ownsWeaponSpecializationCatalog(catalog: ContentCatalog): boolean {
  return issued.has(catalog);
}

/** Only the Fighter's modeled sword strikes, including the same Cleave follow-up, qualify. */
export function weaponSpecializationDamage(catalog: ContentCatalog, actor: UnitState, id: AbilityId, profile: Ability): 0 | 2 {
  if (actor.side!=='player' || actor.defId!==WEAPON_SPECIALIZATION.owner || actor.hp===0 || !ownsWeaponSpecializationCatalog(catalog) ||
      catalog.abilities[id]!==profile || profile.id!==id || profile.rangeMin!==1 || profile.rangeMax!==1) return 0;
  return (id==='ability:basic_attack' && profile.kind==='attack' ||
    id==='ability:guarded_strike' && profile.kind==='guardedAttack' ||
    id==='ability:power_attack' && profile.kind==='powerAttack') ? WEAPON_SPECIALIZATION.damageBonus : 0;
}
