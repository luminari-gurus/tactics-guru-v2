import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { Ability, ContentCatalog, TrippingStrikeAbility } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import type { UnitState } from './types.ts';
import { hasShape } from './validation.ts';

export const TRIPPING_STRIKE_CANDIDATE = 'class-feat:fighter:tripping-strike';
export const TRIPPING_STRIKE = Object.freeze({
  id:'ability:tripping_strike', kind:'trippingStrike', owners:Object.freeze(['fighter'] as const),
  requiredLevel:8, rangeMin:1, rangeMax:1, target:'hostile', usesPerBattle:1,
  contest:'powerVsPowerOrDexterity', meleeArmorPenalty:4,
} as const satisfies TrippingStrikeAbility);

type TripCatalog = ContentCatalog & { readonly classFeatBattle?:unknown; readonly classFeatTrippingStrike?:unknown };
const issued = new WeakSet<ContentCatalog>();

/** Only the reviewed selected-ledger projection binds the exact frozen catalog. */
export function bindTrippingStrikeCatalog(catalog: TripCatalog) {
  const {classFeatBattle:scope,classFeatTrippingStrike:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) &&
      Object.hasOwn(catalog.abilities,TRIPPING_STRIKE.id) && catalog.abilities[TRIPPING_STRIKE.id]===TRIPPING_STRIKE &&
      Object.isFrozen(grant) && hasShape(grant,['checkpointDigest']) &&
      typeof grant.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest) &&
      Object.isFrozen(scope) && hasShape(scope,['version','mode','runId','revision']) &&
      (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon') issued.add(catalog);
}

export function scopedTrippingStrikeProfile(catalog: ContentCatalog) {
  return issued.has(catalog) ? TRIPPING_STRIKE : null;
}

export function trippingStrikeImmune(target: UnitState, catalog: ContentCatalog) {
  return target.side==='enemy' && catalog.enemies[target.defId].immunities?.includes('debuff')===true;
}

/** One-cell weapon profiles only: a ranged spell cast adjacent is not melee. */
export function proneMeleePenalty(target: UnitState, attack: Ability, catalog: ContentCatalog) {
  return target.prone && attack.rangeMin===1 && attack.rangeMax===1 &&
    (attack.kind==='attack' || attack.kind==='guardedAttack' || attack.kind==='powerAttack' || attack.kind==='shieldBash')
    ? scopedTrippingStrikeProfile(catalog)?.meleeArmorPenalty ?? 0 : 0;
}

export function removeProne(unit: UnitState): UnitState {
  if (!unit.prone) return unit;
  const {prone:_,...rest}=unit;
  return rest;
}

export function removeTrippingStrikeUse(unit: UnitState): UnitState {
  if (!unit.trippingStrikeUsed) return unit;
  const {trippingStrikeUsed:_,...rest}=unit;
  return rest;
}
