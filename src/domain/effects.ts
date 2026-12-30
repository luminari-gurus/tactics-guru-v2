import { activeHaste, removeHasteBonus } from './haste.ts';
import { clearSpikeSlow } from './spikeGrowth.ts';
import { barkskinArmor, removeBarkskinBonus } from './barkskin.ts';
import { GUARDED_STRIKE_TRADEOFF } from '../content/constants.ts';
import type { ContentCatalog, HeroId, HeroTactic } from '../content/types.ts';
import { manhattanDistance } from './targeting.ts';
import { activeTotalDefense } from './totalDefense.ts';
import { entangleSource, removeEntangled } from './entangle.ts';
import { activeMageShield, clearDefeatedMageShield } from './mageShield.ts';
import { removeProne } from './trippingStrike.ts';
import type { BattleEvent, UnitState } from './types.ts';

/** Supported runtime case only. Source and target are the same Fighter instance. */
export function guardedEffect(unit: UnitState): { readonly kind: 'guarded'; readonly sourceId: number; readonly targetId: number } | null {
  return unit.hp > 0 && unit.guarded ? { kind: 'guarded', sourceId: unit.id, targetId: unit.id } : null;
}
const knowsTactic = (unit: UnitState, tactic: HeroTactic, catalog: ContentCatalog) =>
  unit.side === 'player' && (catalog.heroes[unit.defId].tactics?.includes(tactic) ?? false);
/** Formation is derived at the point of use, including hypothetical AI movement.
 * Hobgoblins need another Hobgoblin; a hero who learned it can use any ally. */
export function formationAccuracy(unit: UnitState, units: readonly UnitState[], catalog: ContentCatalog): 0 | 1 {
  const hobgoblin = unit.defId === 'hobgoblin_warrior';
  if (unit.hp === 0 || !hobgoblin && !knowsTactic(unit, 'formationFighting', catalog)) return 0;
  return units.some(ally => ally.id !== unit.id && ally.hp > 0 && ally.side === unit.side &&
    (!hobgoblin || ally.defId === 'hobgoblin_warrior') && manhattanDistance(unit.cell, ally.cell) === 1) ? 1 : 0;
}
/** Learned by a hero: attack an enemy that is Taunted, Pinned or Snared. */
export function openingAccuracy(unit: UnitState, target: UnitState, units: readonly UnitState[], catalog: ContentCatalog): 0 | 1 {
  return knowsTactic(unit, 'exploitOpening', catalog) && (tauntSource(target, units) || movementBlockSource(target, units)) ? 1 : 0;
}

/** Prospective Guarded Strike and active guard apply the same penalty once. */
export function attackAccuracyModifiers(unit: UnitState, guarding = false) {
  return {
    guardedStrike: guardedEffect(unit) || guarding ? -GUARDED_STRIKE_TRADEOFF.attackPenalty : 0,
    weakened: unit.hp > 0 && unit.weakenedBy !== undefined ? -2 : 0,
  };
}

export function frenzyAccuracy(unit: UnitState) {
  return unit.hp > 0 && unit.defId === 'orc_berserker' ? unit.frenzyStacks ?? 0 : 0;
}

/** Positive normal HP loss only, after temporary HP. A hit at the cap still refreshes. */
export function afterBerserkerStrike(unit: UnitState, round: number, damage: number, charged: boolean): UnitState {
  if (unit.defId !== 'orc_berserker' || !unit.hp) return unit;
  if (charged) unit = { ...unit, recklessExposure: round };
  if (damage <= 0) return unit;
  const frenzyStacks = !unit.frenzyStacks ? 1 : unit.frenzyStacks === 1 ? 2 : 3;
  return { ...unit, frenzyStacks, frenzyRound: round };
}

/** At the owner's turn end, retain only effects refreshed this turn. Omit round for full cleanup. */
export function expireBerserkerEffects(unit: UnitState, round?: number): UnitState {
  if (unit.frenzyStacks && unit.frenzyRound !== round) {
    const { frenzyStacks, frenzyRound, ...rest } = unit;
    unit = rest;
  }
  if (unit.recklessExposure && unit.recklessExposure !== round) {
    const { recklessExposure, ...rest } = unit;
    unit = rest;
  }
  return unit;
}

/** Catalog stats already include equipment. */
export function combatStats(unit: UnitState, catalog: ContentCatalog, guarding = false) {
  const stats = unit.side === 'player' ? catalog.heroes[unit.defId].stats : catalog.enemies[unit.defId].stats;
  const guard = guardedEffect(unit) !== null;
  const defense = activeTotalDefense(unit,catalog)?.dodgeBonus;
  const { guardedStrike, weakened } = attackAccuracyModifiers(unit, guarding);
  const haste=activeHaste(unit,catalog);
  return { accuracy: stats.accuracy + frenzyAccuracy(unit) + guardedStrike + weakened + (haste?.attackBonus ?? 0),
    armorClass: stats.armorClass - (unit.hp && unit.recklessExposure ? 2 : 0) + (defense ?? (guard ? GUARDED_STRIKE_TRADEOFF.armorClassBonus : 0)) +
      (activeMageShield(unit,catalog)?.shieldBonus ?? 0) + barkskinArmor(unit,catalog) + (haste?.armorBonus ?? 0) };
}
export function removeGuard(unit: UnitState): UnitState {
  if (!unit.guarded) return unit;
  const { guarded, ...rest } = unit;
  return rest;
}
export function grantGuard(unit: UnitState): UnitState {
  return unit.hp > 0 ? { ...unit, guarded: true } : removeGuard(unit);
}
export function removeDefenses(unit: UnitState): UnitState {
  const unguarded = removeGuard(unit);
  if (!unguarded.totalDefense) return unguarded;
  const { totalDefense, ...rest } = unguarded;
  return rest;
}
/** Historic inert Guarded flags still clear only on an accepted damage or turn transition. */
export function clearDefeatedDefenses(unit: UnitState): UnitState {
  return unit.hp === 0 ? removeHasteBonus(clearSpikeSlow(removeBarkskinBonus(clearDefeatedMageShield(removeDefenses(expireBerserkerEffects(unit)))))) : unit;
}

export function tauntSource(unit: UnitState, units: readonly UnitState[]): UnitState | undefined {
  return unit.hp > 0 ? units.find(source=>source.id===unit.tauntedBy && source.hp>0 && source.side!==unit.side) : undefined;
}
export function removeTaunt(unit: UnitState): UnitState {
  const { tauntedBy, ...rest } = unit;
  return rest;
}
/** Accepted damage clears references immediately, including friendly missiles defeating the taunter. */
export function clearDefeatedTaunts(units: readonly UnitState[], events: BattleEvent[]): UnitState[] {
  return units.map(u=>{
    if (u.tauntedBy===undefined || tauntSource(u,units)) return u;
    events.push({type:'tauntExpired',unitId:u.id,sourceId:u.tauntedBy});
    return removeTaunt(u);
  });
}
function rangerSource(unit: UnitState, units: readonly UnitState[], sourceId: number | undefined): UnitState | undefined {
  return unit.hp > 0 && unit.side === 'enemy' ? units.find(source => source.id === sourceId &&
    source.hp > 0 && source.side === 'player' && source.defId === 'ranger') : undefined;
}
export const markSource = (unit: UnitState, units: readonly UnitState[]) => rangerSource(unit, units, unit.markedBy);
export function movementBlockSource(unit: UnitState, units: readonly UnitState[]): UnitState | undefined {
  const block = unit.movementBlock;
  const owner = block?.abilityId === 'ability:pinning_shot' ? 'ranger' : block?.abilityId === 'ability:frost_snare' ? 'mage' : undefined;
  return unit.hp > 0 && unit.side === 'enemy' && owner ? units.find(source => source.id === block!.sourceId &&
    source.hp > 0 && source.side === 'player' && source.defId === owner) : undefined;
}
export function removeMark(unit: UnitState): UnitState {
  const { markedBy, ...rest } = unit;
  return rest;
}
export function removeMovementBlock(unit: UnitState): UnitState {
  const { movementBlock, ...rest } = unit;
  return rest;
}
export function weakenedImmune(unit: UnitState, catalog: ContentCatalog): boolean {
  const definition = unit.side === 'player' ? catalog.heroes[unit.defId] : catalog.enemies[unit.defId];
  return definition.immunities?.some(id => id === 'weakened' || id === 'debuff') ?? false;
}
export function weakenedSource(unit: UnitState, units: readonly UnitState[]): UnitState | undefined {
  return unit.hp > 0 ? units.find(source => source.id === unit.weakenedBy && source.hp > 0 &&
    source.side !== unit.side && source.side === 'enemy' && source.defId === 'goblin_shaman') : undefined;
}
export function removeWeakened(unit: UnitState): UnitState {
  const { weakenedBy, ...rest } = unit;
  return rest;
}
/** All damage paths clean target/source defeat before adopting the next validated snapshot. */
export function clearDefeatedControlEffects(units: readonly UnitState[], events: BattleEvent[]): UnitState[] {
  return units.map(unit => {
    if (unit.prone && (unit.hp===0 || !units.some(u=>u.hp>0 && u.side==='player'))) unit=removeProne(unit);
    if (unit.weakenedBy !== undefined && !weakenedSource(unit, units)) {
      events.push({ type: 'weakenedExpired', unitId: unit.id, sourceId: unit.weakenedBy });
      unit = removeWeakened(unit);
    }
    if (unit.markedBy !== undefined && !markSource(unit, units)) {
      events.push({ type: 'markExpired', unitId: unit.id, sourceId: unit.markedBy });
      unit = removeMark(unit);
    }
    if (unit.movementBlock !== undefined && !movementBlockSource(unit, units)) {
      events.push({ type: 'movementBlockExpired', unitId: unit.id, ...unit.movementBlock });
      unit = removeMovementBlock(unit);
    }
    if (unit.entangled && (!entangleSource(unit,units) ||
        !units.some(u=>u.hp>0 && u.side==='player') || !units.some(u=>u.hp>0 && u.side==='enemy'))) {
      events.push({type:'entangleExpired',unitId:unit.id,...unit.entangled});
      unit=removeEntangled(unit);
    }
    return unit;
  });
}
/** Aggregate readers retain encounter-entry bounds except for this bounded, spent heal. */
export function encounterHpLimit(unit: {readonly defId:HeroId;readonly secondWindUsed?:true}, entryHp: number, catalog: ContentCatalog, draughtHp = 0): number {
  if (entryHp===0) return 0;
  const stats=catalog.heroes[unit.defId].stats;
  const heal=Object.values(catalog.abilities).find(a=>a.kind==='secondWind' && a.owners.includes(unit.defId));
  return Math.min(stats.maxHp,entryHp+draughtHp+(unit.secondWindUsed && heal?.kind==='secondWind'?heal.healBase+stats.power:0));
}
