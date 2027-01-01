import { ownsL10PlaytestCatalog } from '../domain/classFeatL10PlaytestScope';
import { DIMENSION_DOOR } from '../domain/dimensionDoor';
import { CONE_OF_COLD, coneFacing } from '../domain/coneOfCold';
import { CURE_LIGHT_WOUNDS } from '../domain/cureLightWounds';
import { springAttackAvailability } from './springAttackReview';
import { ownsSpringAttackCatalog } from '../domain/springAttackScope';
import { activeHaste, HASTE, hasteTurnsEntered, scopedHasteProfile } from '../domain/haste';
import { barkskinArmor } from '../domain/barkskin';
import { activeMageShield } from '../domain/mageShield';
import { activeTotalDefense } from '../domain/totalDefense';
import { activeSolidFogCast, solidFogCells } from '../domain/solidFog';
import { activeIceStormCells } from '../domain/iceStorm';
import { activeSpikeGrowthCells, SPIKE_GROWTH, spikeGrowthActive } from '../domain/spikeGrowth';
import type { Threat } from '../domain/threat';
import { lessonCatalog } from '../content/lessons';
import { combatStats, formationAccuracy, guardedEffect, markSource, movementBlockSource, tauntSource, weakenedSource, weakenedImmune } from '../domain/effects';
import { saveFaceCounts } from '../domain/combat';
import type { Ability, AbilityId, CellPosition, ContentCatalog } from '../content/types';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from '../domain/fighterL4Scope';
import { hasShape } from '../domain/validation';
import type { AttackBonusBreakdown, AttackModifier, BattleEvent, BattleState, PhysicalDamage, UnitState, Command } from '../domain/types';
import { previewTacticalPlan } from '../domain/tacticalPlan';
import { previewMovement } from '../domain/grid';
import { D20_SIDES, HEAL_GOBLIN_CAST_LIMIT, NATURAL_AUTO_MISS, NATURAL_CRITICAL } from '../domain/constants';
import type { BattleSession, ActionPreview } from '../app/BattleSession';
import type { BattleAudioSnapshot } from '../phaser/BattleAudio';
import { mountMusic } from './music';
import { mountBattleSoundControls } from './battleSoundControls';
import { publicAssetUrl } from './publicAssetUrl';
import { GUARDED_STRIKE_TRADEOFF } from '../content/constants';

import { BATTLE_KEYS, CONE_OF_COLD_WARNING, FIREBALL_WARNING, ICE_STORM_WARNING, farShotNote, ownedAbilities, actionCommand, actionTargets, groundSpellCenters, friendlyFire, legalHasteStrike, isUiSelfTarget, terrainHazardDamageText, turnEndHazardText, type Action } from './battleActions';
import { mountCombatControlsPreference, type CombatSkin } from './combatControls';
import { draughtsSpent } from '../domain/draughts';
import { BattleTurnQueue } from './battleTurnQueue';
import { BattleLog, type BattleLogSnapshot } from './battleLog';
import { BattleClassGuidance } from './battleClassGuidance';
import type { ClassGuidanceRun } from './classGuidance';
import { mountClassGuidancePreferences } from './classGuidancePreferences';
import { mountCombatPacePreference } from './combatPacePreference';
export const displayName = (id: string) => id.replace(/^ability:/,'').replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase());
/** Display copy only. Combat and Party keep their own independent admission checks. */
export function battleAbilityProgressionHints(catalog:ContentCatalog, actor:UnitState, abilities:readonly Ability[], chosen?:Ability) {
  // Early encounters may pass a cloned catalog, even before the first pick.
  const { classFeatBattle:scope } = catalog as ContentCatalog & { readonly classFeatBattle?:unknown };
  if (Object.hasOwn(catalog,'classFeatBattle') && hasShape(scope,['version','mode','runId','revision'])) {
    const playtest = ownsL10PlaytestCatalog(catalog);
    if (playtest && scope.mode === 'short-run')
      return {level:'', progression:actor.side==='player'?' · Choose earned feats at rewards or before the final encounter':''};
    if ((playtest || scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW) && scope.mode==='local-dungeon')
      return {level:'', progression:actor.side==='player'?' · When you earn a class feat choice, make it in Party between battles':''};
  }
  const level=chosen?.requiredLevel?` · unlock level ${chosen.requiredLevel}`:'';
  const progression=actor.defId==='fighter'?' · Second Wind unlocks at level 2; Taunt at level 3':
    actor.defId==='ranger'?' · Mark Target unlocks at level 2; Pinning Shot at level 3':
    actor.defId==='mage' && !abilities.some(a=>a.kind==='fireball' || a.kind==='haste')
      ?' · Arc Bolt consolidated into Magic Missile (level 1); Frost Snare unlocks at level 3':'';
  return {level, progression};
}
export function shortcutHint(control: HTMLElement, key: string, label: string) {
  const hint=key==='Escape'?key:key.toUpperCase();
  control.setAttribute('aria-keyshortcuts',hint);
  control.title=`${label} (${hint})`;
}
function physicalDamageLabel(physical?: PhysicalDamage) {
  return physical ? ` ${physical.type}${physical.response ? ` (target ${physical.response})` : ''}` : '';
}
const attackModifierLabels: Record<AttackModifier['kind'], string> = {
  guardedStrike: 'Guarded Strike',
  weakened: 'Weakened',
  elevation: 'High ground',
  mark: 'Mark',
  formation: 'Formation',
  opening: 'Exploit Opening',
  bloodFrenzy: 'Blood Frenzy',
  powerAttack: 'Power Attack',
  pointBlankShot: 'Point-Blank Shot',
  haste: 'Haste',
  rapidShot: 'Rapid Shot',
  manyshot: 'Manyshot',
};
const signedAccuracy = (amount: number) => amount < 0 ? `−${Math.abs(amount)}` : `+${amount}`;
function attackBonusText(breakdown: AttackBonusBreakdown | undefined, markNote = ''): string {
  if (!breakdown) return '';
  const modifiers = breakdown.modifiers.map(({kind, amount}) => {
    const label = kind === 'elevation' && amount < 0 ? 'Low ground' : attackModifierLabels[kind];
    return `${label} ${signedAccuracy(amount)}${kind === 'mark' ? markNote : ''}`;
  });
  return ` · Base accuracy ${signedAccuracy(breakdown.baseAccuracy)} · ${modifiers.join(' · ')}`;
}
function hitPercent(bonus: number, armorClass: number): number {
  const hits = Array.from({length: D20_SIDES}, (_, i) => i + 1).filter(face =>
    face === NATURAL_CRITICAL || (face !== NATURAL_AUTO_MISS && face + bonus >= armorClass)).length;
  return hits * 100 / D20_SIDES;
}

export function previewText(preview: ActionPreview): string {
  if (!preview.ok && preview.reason==='spikeGrowthMoveFirst') return 'Spike Growth crosses this route. Cancel the plan and choose Move to cross it separately.';
  if (!preview.ok && preview.reason==='terrainHazardMoveFirst') return 'Terrain hazards affect this route. Cancel the plan and choose Move to cross it separately.';
  if (!preview.ok && preview.reason==='blockedBlastCenter') return 'Unavailable: choose an unobstructed battlefield tile';
  if (!preview.ok && preview.reason==='noVegetation') return 'Unavailable: choose a vegetated tile';
  if (!preview.ok && preview.reason==='noEntangleTargets') return 'Unavailable: no living units in the vegetated area';
  if (!preview.ok) return `Unavailable: ${displayName(preview.reason.replace(/([A-Z])/g,' $1'))}`;
  if ('path' in preview) return `Move ${preview.path.length-1} steps · cost ${preview.cost} · uses movement`+
    (preview.spikeCells ? ` · Warning: ${preview.spikeCells.length} Spike Growth tiles, 1d${SPIKE_GROWTH.die} piercing per tile; a failed Dexterity save (DC ${SPIKE_GROWTH.dc}) halves next move · Cannot undo` : '')+
    (preview.hazardHits ? ` · Warning: terrain hazards can deal ${terrainHazardDamageText(preview.hazardHits)} on this path · Cannot undo` : '')+
    (preview.turnEndHazard ? ` · Warning: ${turnEndHazardText(preview.turnEndHazard,'move')}` : '');
  if ('kind' in preview && preview.kind==='cureLightWounds') {
    const healing=preview.minimumHealing===preview.maximumHealing ? String(preview.maximumHealing) : `${preview.minimumHealing}–${preview.maximumHealing}`;
    return `Cure Light Wounds · Restore ${healing} HP · Uses action, keeps unused movement · Once per encounter`;
  }
  if ('bonus' in preview) {
    const chance = hitPercent(preview.bonus, preview.armorClass);
    const accuracy = `${signedAccuracy(preview.bonus)} vs AC ${preview.armorClass}`+
      (preview.exposed ? ' (Reckless Exposure −2 AC)' : '');
    const breakdown = attackBonusText(preview.bonusBreakdown, preview.rapidShot ? ' (first roll only)' : ' (consumed on roll)');
    if (preview.charge) return `Reckless Charge · ${preview.charge.path.length-1} steps · Hit ${chance}% · attack ${accuracy} · damage ${preview.damage} (${preview.criticalDamage} critical) · uses movement and action · Reckless Exposure −2 AC even on a miss · Blood Frenzy +1 accuracy on HP damage (max +3)${breakdown}`+
      (preview.charge.hazardHits ? ` · Warning: terrain hazards can deal ${terrainHazardDamageText(preview.charge.hazardHits)} on the charge path` : '');
    if (preview.rapidShot) {
      const second = hitPercent(preview.rapidShot.followUpBonus, preview.armorClass);
      return `Arrow 1: ${chance}% to hit · Arrow 2: ${second}% to hit if the target survives` +
        ` · ${preview.damage}${physicalDamageLabel(preview.physical)} damage per hit (${preview.criticalDamage} on a critical) · uses movement and action${breakdown}`;
    }
    if (preview.manyshot) return `Both arrows hit ${chance}% · one roll at ${accuracy} · damage ${preview.damage}${physicalDamageLabel(preview.physical)} each (${preview.criticalDamage} on first arrow only on a critical) · uses action${breakdown}`;
    const push = preview.push?.ok ? ` · pushes surviving target to (${preview.push.to.x}, ${preview.push.to.y}) on hit`+
      (preview.push.hazard ? ` · ${preview.push.hazard.damage} terrain hazard damage on entry` : '') :
      preview.push ? ` · push blocked (${preview.push.reason})` : '';
    const threat = preview.criticalThreatMin
      ? ` · Improved Critical: ${preview.criticalThreatMin}–${NATURAL_CRITICAL} (${preview.criticalThreatMin} must hit)` : '';
    const specialization = preview.weaponSpecializationBonus
      ? ` · Includes Weapon Specialization: +${preview.weaponSpecializationBonus} damage on hit before critical and physical modifiers` : '';
    return `Hit ${chance}% · attack ${accuracy}${preview.proneArmorPenalty?' (Prone −4 melee AC)':''} · damage ${preview.damage}${physicalDamageLabel(preview.physical)} (${preview.criticalDamage} critical)${push} · ${preview.command.hasteStrike?'Haste strike gives up movement':'uses action'}${breakdown}${threat}${specialization}`;
  }
  if ('kind' in preview && preview.kind==='scorchingRay') {
    const {dice,sides,damageType}=preview.scorchingRay, {bonus,armorClass,bonusBreakdown}=preview.roll;
    const chance = hitPercent(bonus,armorClass);
    const breakdown = attackBonusText(bonusBreakdown, ' (consumed on roll)');
    return `Hit ${chance}% · attack ${signedAccuracy(bonus)} vs AC ${armorClass} · ${dice}d${sides} ${damageType} damage (double on critical) · uses action and 1 battle use${breakdown}`;
  }
  if ('missileCount' in preview) return preview.blockedMissiles
    ? `Shield blocks ${preview.blockedMissiles.length} of ${preview.missileCount} · ${preview.minDamage}–${preview.maxDamage} force damage per unblocked missile · uses action`
    : `Automatic hit · ${preview.missileCount} ${preview.missileCount===1?'missile':'missiles'} · ${preview.minDamage}–${preview.maxDamage} force damage each · uses action`;
  if ('healing' in preview) return `Heal ${preview.healing} HP · ${preview.hp} HP after healing · uses action${preview.kind === 'secondWind' ? ' and 1 battle use' : ''} · no roll`;
  if ('failedSaveFaces' in preview) return `Will save ${preview.savedFaces*5}% (${preview.savedFaces}/20 faces) · Weakened ${preview.failedSaveFaces*5}% (${preview.failedSaveFaces}/20 faces) · d20 + ${preview.modifier} vs DC ${preview.dc} · −2 accuracy until target ends its next turn or source/target defeat · uses action`;
  if ('kind' in preview && preview.kind === 'totalDefense') return `Total Defense · +${preview.dodgeBonus} dodge AC until your next turn · uses action · no roll`;
  if ('kind' in preview && preview.kind==='haste') return 'Haste · next two turns: +2 movement, +1 to attack rolls and AC · after a basic attack, trade unused movement for another basic attack · uses action and 1 battle use';
  if ('kind' in preview && preview.kind==='barkskin') return `Barkskin · +${preview.naturalArmorBonus} natural armor AC through this battle · uses action and 1 battle use · no roll`;
  if ('kind' in preview && preview.kind==='falseLife') return `False Life · 1d${preview.die} + ${preview.levelBonus} temporary HP · cannot be healed · uses action and 1 battle use`;
  if ('kind' in preview && preview.kind === 'mageShield') return `Shield · +${preview.shieldBonus} shield AC and blocks Magic Missile · uses action and 1 battle use · no roll`;
  if ('kind' in preview && preview.kind==='solidFog') {
    const tiles=preview.cells.map(({x,y})=>`(${x}, ${y})`).join(', ');
    return `Solid Fog · tiles ${tiles} · both sides: double movement cost to enter, blocks sight into, out of or across the cloud beyond adjacent tiles · until the caster's initiative two rounds later · no damage or save · uses action and 1 battle use`;
  }
  if ('kind' in preview && preview.kind==='dimensionDoor') return `Dimension Door · land at (${preview.to.x}, ${preview.to.y}) · Mage only · Ends the Mage’s turn · uses action and 1 battle use`+(preview.turnEndHazard ? ` · Warning: ${turnEndHazardText(preview.turnEndHazard,'teleport')}` : '');
  if ('kind' in preview && preview.kind==='coneOfCold') {
    const allies=preview.targets.some(target=>target.side==='player');
    const tiles=preview.cells.map(({x,y})=>`(${x}, ${y})`).join(', ');
    const targets=preview.targets.map(target=>`${displayName(target.defId)} #${target.unitId} (${target.side==='player'?'ally':'enemy'})`).join(', ');
    return `${allies?CONE_OF_COLD_WARNING:''}Cone of Cold · ${preview.direction} · tiles ${tiles} · ${targets||'No living targets'} · shared ${preview.damageDice}d${preview.damageDie} cold; Reflex DC ${preview.dc} halves damage · never hits the caster · uses action and 1 battle use`;
  }
  if ('kind' in preview && preview.kind==='iceStorm') {
    const allies=preview.targets.some(target=>target.side==='player');
    const tiles=preview.cells.map(({x,y})=>`(${x}, ${y})`).join(', ');
    const targets=preview.targets.map(target=>`${displayName(target.defId)} #${target.unitId} (${target.unitId===preview.command.unitId?'caster':target.side==='player'?'ally':'enemy'})`).join(', ');
    return `${allies?ICE_STORM_WARNING:''}Ice Storm · tiles ${tiles} · ${targets||'No living targets'} · 3d6 bludgeoning + 2d6 cold, no save; hits either side and caster · double entry cost until caster's next initiative slot, no repeat damage · uses action and 1 battle use`;
  }
  if ('kind' in preview && preview.kind==='fireball') {
    const allies=preview.targets.some(target=>target.side==='player');
    const tiles=preview.cells.map(({x,y})=>`(${x}, ${y})`).join(', ');
    const targets=preview.targets.map(target=>`${displayName(target.defId)} #${target.unitId}${target.unitId===preview.command.unitId?' (caster)':target.side==='player'?' (ally)':''}`).join(', ');
    return `${allies?FIREBALL_WARNING:''}Fireball · tiles ${tiles} · ${targets||'No living targets'} · ${preview.damageDice}d${preview.damageDie} fire; Dexterity save DC ${preview.dc} halves damage · uses action and 1 battle use`;
  }
  if ('kind' in preview && preview.kind==='spikeGrowth') {
    const tiles=preview.cells.map(({x,y})=>`(${x}, ${y})`).join(', ');
    return `Spike Growth · tiles ${tiles} · ${preview.duration} rounds · 1d${preview.die} piercing per tile entered, including allies or the caster; no damage to standing or pushed units · failed Dexterity save DC ${preview.dc} halves next move · uses action and 1 battle use`;
  }
  if ('kind' in preview && preview.kind==='entangle') {
    const tiles=preview.cells.map(({x,y})=>`(${x}, ${y})`).join(', ');
    const units=preview.targets.map(target=>`${displayName(target.defId)} #${target.unitId}${target.unitId===preview.command.unitId?' (self)':target.side==='player'?' (ally)':''}: ${target.failedSaveFaces*5}% restrained`).join('; ');
    return `Entangle · tiles ${tiles} · ${units} · Dexterity save DC ${preview.dc}; success halves movement · until each unit ends its turn · uses action and 1 battle use`;
  }
  if ('kind' in preview && preview.kind==='trippingStrike') return `Tripping Strike · d20 + ${preview.attackerPower} vs d20 + ${preview.defenderModifier}; ties resist · Prone: −4 AC vs melee until the target stands using its next move · no damage · uses action and 1 battle use`;
  if ('kind' in preview && preview.kind==='drivingBash') return `Driving Bash · d20 + ${preview.attackerPower} vs d20 + ${preview.defenderPower} · push to (${preview.push.to.x}, ${preview.push.to.y}) on a win`+
    (preview.push.hazard ? ` · no direct damage · on a win, ${preview.push.hazard.damage} terrain hazard damage on entry (before temporary HP absorption)` : ' · no damage')+` · uses action`;
  if ('kind' in preview && preview.kind === 'taunt') return `Taunt · only target Fighter #${preview.sourceId} until target ends its next turn · uses action · no roll`;
  if ('kind' in preview && preview.kind === 'markTarget') return 'Mark Target · next player attack roll gains +2 accuracy and consumes Mark, including a miss · uses action · no damage or roll';
  if ('kind' in preview && (preview.kind === 'pinningShot' || preview.kind === 'frostSnare'))
    return `${preview.kind === 'frostSnare' ? 'Frost Snare · Snared by Mage' : 'Pinning Shot · Pinned by Ranger'} #${preview.sourceId} · prevents movement until target ends its next turn or source/target defeat · uses action · no damage or roll`;
  return 'End this turn';
}
export function eventText(event: BattleEvent, name: (id:number)=>string): string {
  switch(event.type) {
    case 'turnStarted': return `Round ${event.round}: ${name(event.unitId)}'s turn`;
    case 'turnEnded': return `${name(event.unitId)} ${event.defeated?'ends turn after defeat':'waits'}`;
    case 'moveUndone': { const cell=event.path.at(-1)!; return `${name(event.unitId)} undoes movement to (${cell.x}, ${cell.y})`; }
    case 'moved': { const cell=event.path.at(-1)!; return `${name(event.unitId)} moves to (${cell.x}, ${cell.y})`; }
    case 'pushed': return `${name(event.unitId)} is pushed to (${event.path[1].x}, ${event.path[1].y})`;
    case 'abilityUsed':
      if (event.abilityId===CURE_LIGHT_WOUNDS.id && 'unitId' in event.target)
        return `${name(event.unitId)} casts Cure Light Wounds on ${name(event.target.unitId)}`;
      if (event.abilityId===HASTE.id && 'unitId' in event.target)
        return `${name(event.unitId)} casts Haste on ${name(event.target.unitId)}. Starts on the recipient’s next turn.`;
      return `${name(event.unitId)} uses ${displayName(event.abilityId)}`;
    case 'attackRolled': {
      const bonus = event.bonus < 0 ? `− ${Math.abs(event.bonus)}` : `+ ${event.bonus}`;
      return `${name(event.unitId)}: ${event.result} (${event.natural} ${bonus} vs AC ${event.armorClass}) against ${name(event.targetId)}${attackBonusText(event.bonusBreakdown)}`;
    }
    case 'saveRolled': return `${name(event.unitId)} ${event.saveKind==='reflex'?'Reflex':'Will'} save ${event.saved ? 'succeeds' : 'fails'} (${event.natural} + ${event.modifier} = ${event.total} vs DC ${event.dc} · ${saveFaceCounts(event.modifier,event.dc).savedFaces*5}% save chance)`;
    case 'pushContested': return `${name(event.targetId)} ${event.won?'is driven back':'resists Driving Bash'} (${event.attack} + ${event.attackerPower} vs ${event.defense} + ${event.defenderPower})`;
    case 'tripContested': return `${name(event.targetId)} ${event.won?'is Prone (−4 AC vs melee)':'resists Tripping Strike'} (${event.attack} + ${event.attackerPower} vs ${event.defense} + ${event.defenderModifier})`;
    case 'stoodFromProne': return `${name(event.unitId)} stands, using its move but keeping its action`;
    case 'weakened': return `${name(event.unitId)} Weakened by ${name(event.sourceId)} (−2 accuracy until its next turn ends or source/target defeat)`;
    case 'weakenedExpired': return `${name(event.unitId)} Weakened expires`;
    case 'temporaryHpGained': return `${name(event.unitId)} gains ${event.amount} temporary HP (False Life: ${event.natural} + ${event.levelBonus})`;
    case 'temporaryHpAbsorbed': return `${name(event.unitId)}’s False Life absorbs ${event.amount} damage · ${event.remaining} temporary HP left`;
    case 'damaged': return `${name(event.unitId)} takes ${event.damage}${event.damageType?` ${event.damageType}`:physicalDamageLabel(event.physical)} damage · ${event.hp} HP`;
    case 'defeated': return `${name(event.unitId)} defeated`;
    case 'bloodFrenzy': return `${name(event.unitId)} Blood Frenzy ${event.stacks}/3 (+${event.stacks} accuracy)`;
    case 'recklessExposure': return `${name(event.unitId)} Reckless Exposure (−2 AC until its next turn ends)`;
    case 'exposureExpired': return `${name(event.unitId)} Reckless Exposure expires`;
    case 'frenzyExpired': return `${name(event.unitId)} Blood Frenzy expires`;
    case 'guarded': return `${name(event.unitId)} Guarded (+2 AC)`;
    case 'guardExpired': return `${name(event.unitId)} Guarded expires`;
    case 'barkskinApplied': return `${name(event.unitId)} gains Barkskin (+${event.naturalArmorBonus} natural armor AC) through this battle`;
    case 'healed': return `${name(event.unitId)} heals ${event.healing} HP · ${event.hp} HP`;
    case 'taunted': return `${name(event.unitId)} taunted by ${name(event.sourceId)} until its next turn ends`;
    case 'tauntExpired': return `${name(event.unitId)} Taunt expires`;
    case 'marked': return `${name(event.unitId)} marked by ${name(event.sourceId)} (+2 on next player attack roll)`;
    case 'markConsumed': return `${name(event.unitId)} Mark consumed`;
    case 'markExpired': return `${name(event.unitId)} Mark expires`;
    case 'movementBlocked': return `${name(event.unitId)} ${event.abilityId === 'ability:frost_snare' ? 'Snared' : 'Pinned'} by ${name(event.sourceId)} until its next turn ends or source/target defeat · no damage or roll`;
    case 'iceStormBurst': return `${name(event.unitId)} casts Ice Storm: ${event.bludgeoning} bludgeoning and ${event.cold} cold before adjustments`;
    case 'solidFogCast': return 'Solid Fog appears';
    case 'solidFogExpired': return 'Solid Fog expires';
    case 'iceStormExpired': return 'Ice Storm expires';
    case 'dimensionDoorLanded': return `${name(event.unitId)} teleports to (${event.to.x}, ${event.to.y})`;
    case 'coneOfColdBurst': return `${name(event.unitId)} rolls ${event.damage} cold before saves`;
    case 'fireballBurst': return `${name(event.unitId)} rolls ${event.dice.join(' + ')} = ${event.damage} fire before saves`;
    case 'spikeGrowthCast': return `${name(event.unitId)} grows spikes on ${event.cells.length} tiles`;
    case 'spikeGrowthExpired': return 'Spike Growth expires';
    case 'terrainHazardTriggered': return `${name(event.unitId)} triggers terrain hazard at (${event.cell.x}, ${event.cell.y}) on ${event.trigger==='endOfTurn'?'turn end':event.trigger} · ${event.damage} damage before temporary HP absorption`;
    case 'spikeGrowthTriggered': return `${name(event.unitId)} enters Spike Growth at (${event.cell.x}, ${event.cell.y}) · ${event.natural} piercing before adjustments`;
    case 'spikeGrowthSlowed': return `${name(event.unitId)} is slowed by Spike Growth through its next turn`;
    case 'spikeGrowthSlowExpired': return `${name(event.unitId)} is no longer slowed by Spike Growth`;
    case 'entangled': return `${name(event.unitId)} is ${event.effect} by Entangle until its turn ends`;
    case 'entangleExpired': return `${name(event.unitId)} breaks free from Entangle`;
    case 'movementBlockExpired': return `${name(event.unitId)} ${event.abilityId === 'ability:frost_snare' ? 'Snare' : 'Pin'} expires`;
    case 'missileRolled': return `Missile ${event.missile}: ${event.damage} force damage to ${name(event.targetId)}`;
    case 'missileBlocked': return `Missile ${event.missile}: blocked by ${name(event.targetId)}’s Shield`;
    case 'battleEnded': return event.outcome==='playerWin'?'Victory':'Defeat';
    default: return '';
  }
}
/** A cast remains spent after the buff ends. Use the actual initiative, not time since the caster's turn. */
export function hasteBattleStatus(state:BattleState,catalog:BattleSession['catalog']) {
  const profile=scopedHasteProfile(catalog);
  if (!profile || state.outcome!=='ongoing') return '';
  const caster=state.units.find(u=>u.hasteCast);
  if (!caster?.hasteCast) return '';
  const target=state.units.find(u=>u.id===caster.hasteCast?.targetId);
  if (!target) return '';
  const who=`${displayName(target.defId)} #${target.id}`;
  if (target.hp===0) return `Haste ended when ${who} was defeated.`;
  const entered=hasteTurnsEntered(caster,state.initiative,state.round,state.activeIndex);
  if (entered===null) return '';
  if (entered<0) return `Haste on ${who} starts on their next turn.`;
  if (entered>=profile.turns) return `Haste expired on ${who}.`;
  return `Haste on ${who}: turn ${entered+1} of ${profile.turns}. +2 movement, +1 to attack rolls and AC.`;
}

export function unitFeedback(session:BattleSession, unit:UnitState) {
  const def=unit.side==='player'?session.catalog.heroes[unit.defId]:session.catalog.enemies[unit.defId];
  const guard=guardedEffect(unit)?GUARDED_STRIKE_TRADEOFF:null;
  const source=tauntSource(unit,session.state.units);
  const marker=markSource(unit,session.state.units), pinner=movementBlockSource(unit,session.state.units);
  const weakener=weakenedSource(unit,session.state.units);
  const formation=formationAccuracy(unit,session.state.units,session.catalog);
  const barkskin=barkskinArmor(unit,session.catalog);
  const haste=activeHaste(unit,session.catalog);
  const shield=session.state.outcome==='ongoing'?activeMageShield(unit,session.catalog):null;
  const defense=session.state.outcome==='ongoing'?activeTotalDefense(unit,session.catalog):null;
  const shieldExpiry=unit.mageShield?.remaining===2?'this unit’s second turn from now':'this unit’s next turn';
  const statuses=[
    ...(unit.frenzyStacks?[`Blood Frenzy ${unit.frenzyStacks}/3 (+${unit.frenzyStacks} accuracy)`]:[]),
    ...(unit.recklessExposure?['Reckless Exposure (−2 AC)']:[]),
    ...(shield?[`Shield (+${shield.shieldBonus} AC, blocks Magic Missile; expires at the start of ${shieldExpiry})`]:[]),
    ...(defense?[`Total Defense (+${defense.dodgeBonus} dodge AC; expires at the start of this unit’s next turn)`]:[]),
    ...(haste?[`Haste (+2 movement, +1 to attack rolls and AC)`]:[]),...(barkskin?[`Barkskin (+${barkskin} natural armor AC through this battle)`]:[]),...((unit.falseLifeHp??0)>0?[`False Life: ${unit.falseLifeHp} temporary HP`]:[]),...(formation?['Formation Fighting (+1 accuracy)']:[]),...(guard?[`Guarded (+${guard.armorClassBonus} AC, −${guard.attackPenalty} attack rolls; expires immediately before this unit’s next turn)`]:[]),
    ...(source?[`Taunted by ${displayName(source.defId)} #${source.id} (only offensive target; expires after this unit’s next turn ends)`]:[]),
    ...(marker?[`Marked by Ranger #${marker.id} (+2 on next player attack roll; consumed even on miss; expires on source/target defeat)`]:[]),
    ...(pinner?[`${unit.movementBlock!.abilityId === 'ability:frost_snare' ? 'Snared by Mage' : 'Pinned by Ranger'} #${pinner.id} (movement blocked; no damage or roll; expires after this unit’s next turn ends or source/target defeat)`]:[]),
    ...(unit.spikeSlowRound!==undefined?[unit.spikeSlowRound<session.state.round && session.active.id===unit.id
      ?'Spike Growth: half movement through this turn':'Spike Growth: half movement next turn']:[]),
    ...(unit.prone?['Prone (−4 AC vs melee; spends its next move to stand)']:[]),
    ...(unit.entangled?[`Entangle: ${unit.entangled.effect==='restrained'?'movement blocked':'half movement'} until this unit ends its turn. Ends early if this unit or the caster is defeated.`]:[]),
    ...(weakener?[`Weakened by Goblin Shaman #${weakener.id} (−2 accuracy; expires after this unit’s next turn ends or source/target defeat)`]:[]),
    ...(unit.defId==='fighter' && unit.hp>0 && session.state.outcome==='ongoing' && !unit.secondWindUsed &&
      Object.values(session.catalog.abilities).some(a=>a.kind==='secondWind' && a.owners.includes(unit.defId))
      ?['Second Wind 1/1 use this battle']:[])];
  const healCasts = unit.healGoblinRemaining === undefined ? '' :
    ` Heal Goblin: ${unit.healGoblinRemaining}/${HEAL_GOBLIN_CAST_LIMIT} casts remaining.`;
  const support = unit.defId === 'goblin_shaman' ? `Basic Attack range 1. Weakening Hex range 2–4, clear LOS: d20 + target Will vs DC ${10+def.stats.power}; −2 accuracy on failure until target turn end or source/target defeat. Will save chances: ${session.state.units.filter(u=>u.side!==unit.side&&u.hp>0).map(u=>{
    const target=u.side==='player'?session.catalog.heroes[u.defId]:session.catalog.enemies[u.defId];
    return `${displayName(u.defId)} #${u.id} ${weakenedImmune(u,session.catalog)?'immune to Weakened':`${saveFaceCounts(target.stats.will,10+def.stats.power).savedFaces*5}%`}`;
  }).join(', ')}. Heal Goblin range 1–4, clear LOS: injured living allied grunt, archer or Shaman, heal up to 4 HP, no revival/self heal, no roll. Each ability uses one action.${healCasts}` :
    unit.defId === 'orc_berserker' ? 'Reckless Charge moves at least 3 steps and strikes for 6 + Power. Reckless Exposure costs 2 AC even on a miss. Blood Frenzy gains 1 accuracy per damaging hit (max 3). Each lasts through the next Orc turn unless refreshed.' :
    unit.defId === 'hobgoblin_warrior' ? 'Shield Bash pushes a surviving target one tile directly away on a hit if the destination is clear. Formation Fighting grants +1 accuracy beside a living Hobgoblin.' : '';
  const traits = Object.entries(def.damageTraits ?? {}).map(([type, response]) =>
    response === 'resistant' ? `Takes half ${type} damage.` : `Takes double ${type} damage.`);
  if (def.immunities?.includes('weakened')) traits.push('Immune to Weakened.');
  if (def.immunities?.includes('debuff')) traits.push('Immune to debuff-tagged statuses.');
  if (unit.side==='player') for (const lesson of Object.values(lessonCatalog))
    if (session.catalog.heroes[unit.defId].tactics?.includes(lesson.tactic)) traits.push(`${lesson.label}: ${lesson.effect}`);
  const weapon = Object.values(session.catalog.abilities).find(a => a.kind === 'attack' && a.damageType && a.owners.includes(unit.defId));
  if (weapon?.kind === 'attack') traits.unshift(`${displayName(weapon.id)} deals ${weapon.damageType} damage at range ${weapon.rangeMin}–${weapon.rangeMax} with clear line of sight.`);
  const stats=combatStats(unit,session.catalog);
  return {def,name:displayName(unit.defId),...stats,accuracy:stats.accuracy+formation,support:[support,...traits].filter(Boolean).join(' '),
    status:unit.hp===0?'Defeated':statuses.join(' · ')||'No status effects'};
}
export function unitLabel(session:BattleSession, unit:UnitState) {
  const {def,name,status}=unitFeedback(session,unit);
  return `${name} #${unit.id} · HP ${unit.hp}/${def.stats.maxHp}${status==='No status effects'?'':` · ${status}`}`;
}

export function spikeGrowthNotice(state:BattleState, catalog:ContentCatalog, selected?:CellPosition) {
  const cells=activeSpikeGrowthCells(state,catalog);
  if (!cells.length || (selected && !cells.some(cell=>cell.x===selected.x && cell.y===selected.y))) return '';
  // A defeated Ranger's slot still expires the terrain; the cast record outlives it.
  const cast=state.units.find(unit=>spikeGrowthActive(state,unit))?.spikeGrowth;
  return cast ? `Spike Growth: entering harms either side until the Ranger’s initiative slot in round ${cast.castRound+SPIKE_GROWTH.duration}.` : '';
}

export function renderBattleTargetInfo(root:HTMLElement, s:BattleSession, action:Action|null,
  selected:CellPosition|null, skin:CombatSkin, presentationStart:BattleState|null=null) {
  const occupants=selected?s.state.units.filter(u=>u.cell.x===selected.x&&u.cell.y===selected.y):[];
  const target=occupants.find(u=>u.hp>0)??(action===null?occupants[0]:undefined);
  const targetSummary=target?`${action ? 'Target' : 'Inspecting'}: ${unitLabel(s,target)}`:'';
  const shownState=presentationStart??s.state;
  const icyTile=selected && activeIceStormCells(shownState,s.catalog).some(cell=>cell.x===selected.x && cell.y===selected.y);
  const fog=activeSolidFogCast(shownState,s.catalog);
  const fogTile=selected && fog && solidFogCells(s.catalog.maps[shownState.mapId],s.catalog,fog.center)
    .some(cell=>cell.x===selected.x && cell.y===selected.y);
  root.querySelector('#battle-target-info')!.textContent=[targetSummary,
    selected?spikeGrowthNotice(shownState,s.catalog,selected):'',
    icyTile?"Ice Storm: double movement cost to enter until the caster's next initiative slot.":'',
    fogTile?'Solid Fog: double entry cost and blocked sight beyond adjacent tiles, for both sides. No damage.':''].filter(Boolean).join(' · ');
  const inspect=root.querySelector<HTMLButtonElement>('#battle-inspect-target')!;
  inspect.hidden=skin==='radial'||!target;
  inspect.dataset.unitId=target?String(target.id):'';
}

/** Existing rail target controls consume the same preflight as board and radial selection. */
export function battleUnitTargetOptions(s:BattleSession, action:Action, planMove:Extract<Command,{type:'move'}> | null) {
  return actionTargets(s,action,planMove).map(unit=>{
    const command=actionCommand(s,action,unit.cell,planMove);
    const preview=command && (planMove && command.type==='useAbility'
      ? previewTacticalPlan(s.state,planMove,command,s.catalog) : s.preview(command));
    const reason=preview && !preview.ok ? ` · ${previewText(preview)}` : '';
    const ally=unit.side===s.active.side && unit.id!==s.active.id ? ' · Ally' : '';
    return new Option(`${unitLabel(s,unit)}${ally}${reason}`,`${unit.cell.x},${unit.cell.y}`);
  });
}

export function battlePreviewWarningParts(text:string,warning:string) {
  const inlineWarning=text.startsWith(warning)?warning:'';
  return {inlineWarning,body:text.slice(inlineWarning.length),railWarning:warning.trimEnd()};
}

export function battleGroundTargetOptions(s:BattleSession,action:Action,planMove:Extract<Command,{type:'move'}>|null,
  centers:readonly CellPosition[]) {
  return centers.flatMap(cell=>{
    const command=actionCommand(s,action,cell);
    if(command?.type!=='useAbility')return [];
    const preview=planMove?previewTacticalPlan(s.state,planMove,command,s.catalog):s.preview(command);
    const direction=action===CONE_OF_COLD.id?coneFacing(planMove?.to??s.active.cell,cell):undefined;
    const label=direction?`${direction[0].toUpperCase()}${direction.slice(1)} · Cone of Cold`:`(${cell.x}, ${cell.y}) · ${displayName(action)}`;
    return preview.ok?[new Option(label,`${cell.x},${cell.y}`)]:[];
  });
}

export class BattleHud {
  // Keep the breakpoint aligned with the desktop rules in style.css.
  private readonly desktop = matchMedia('(min-width:760px) and (min-height:501px) and (orientation:landscape) and (pointer:fine)');
  get desktopLayout(): boolean { return this.desktop.matches; }
  readonly root=document.querySelector<HTMLElement>('#battle-controls')!;
  readonly music: ReturnType<typeof mountMusic>;
  readonly target: HTMLSelectElement;
  readonly ability: HTMLSelectElement;
  private abilityKey="";
  private readonly abilityButtons=new Map<AbilityId, HTMLButtonElement>();
  private lastRender: readonly unknown[] = [];
  private openingEnemyTurn: boolean;
  private skin: CombatSkin = 'rail';
  private readonly actorRoot=document.querySelector<HTMLElement>('#battle-actor')!;
  private readonly stats: HTMLElement;
  private readonly planCancel: HTMLButtonElement;
  private readonly turnQueue: BattleTurnQueue;
  private readonly classGuidance: BattleClassGuidance;
  private readonly disposeGuidancePreferences: () => void;
  private readonly disposePacePreference: () => void;
  private readonly abort=new AbortController();
  private readonly updateSoundControls:ReturnType<typeof mountBattleSoundControls>;
  private readonly log: BattleLog;
  constructor(private readonly session:BattleSession, private readonly callbacks:{action:(a:Action)=>void;target:(c:CellPosition|null)=>void;confirm:()=>void;cancel:()=>void;wait:()=>void;sound:()=>void;retrySound:()=>void;inspect:(invoker:HTMLElement)=>void;inspectTarget:(id:number)=>void;danger:()=>void;plan:()=>void;undo:()=>void;springAttack:(invoker:HTMLElement)=>void;draught:()=>void;log:(snapshot:BattleLogSnapshot,invoker:HTMLElement)=>void}, guidance?:ClassGuidanceRun) {
    this.turnQueue = new BattleTurnQueue(this.actorRoot, session.catalog);
    this.openingEnemyTurn = !session.resumed && session.phase === 'enemy';
    // Snapshot construction has no command events. Establish the current turn
    // before appending any AI actions, including when continuing a saved battle.
    this.log = new BattleLog(session.state, session.resumed, displayName, eventText);
    this.actorRoot.hidden=false;
    this.actorRoot.innerHTML=`<p id="battle-active" aria-live="polite"></p><div class="battle-identity"><div id="battle-portraits"></div><div><h2 id="battle-actor-name" aria-live="polite"></h2><p id="battle-hp"></p><div class="battle-health" aria-hidden="true"><span></span></div><p id="battle-stats"></p><p id="battle-status"></p></div></div><p id="battle-budgets"></p>`;
    if (scopedHasteProfile(session.catalog)) {
      const status=document.createElement('p');
      status.id='battle-haste-status';status.hidden=true;
      status.setAttribute('aria-live','polite');status.setAttribute('aria-atomic','true');
      this.actorRoot.append(status);
    }
    this.stats = this.actorRoot.querySelector('#battle-stats')!;
    for(const unit of session.state.units.filter((u,i,all)=>all.findIndex(v=>v.defId===u.defId)===i)) {
      const info=unitFeedback(session,unit),img=document.createElement('img');
      img.src=publicAssetUrl(session.catalog.assets[info.def.portraitAssetId].runtimePath);img.alt=info.name+' portrait';
      img.className='battle-portrait';img.width=60;img.height=60;img.dataset.unitType=unit.defId;img.hidden=true;
      this.actorRoot.querySelector('#battle-portraits')!.append(img);
    }
    this.root.innerHTML=`<p class="battle-section-label">Choose your action</p><div class="battle-actions" aria-label="Acting unit actions">
      <button id="battle-move" data-action="move" aria-label="Move" aria-describedby="battle-availability"><strong>Move</strong><span>Uses movement</span></button>
      <button data-action="basic" aria-label="Basic attack" aria-describedby="battle-availability"><strong>Basic attack</strong><span>Uses action</span></button>
      <button id="battle-next" aria-label="Wait / End turn" aria-describedby="battle-availability"><strong>Wait / End turn</strong><span>Pass to the next unit</span></button></div>
      <label for="battle-ability">Ability</label><select id="battle-ability" aria-describedby="battle-ability-info battle-availability"></select><p id="battle-ability-info"></p><p id="battle-availability"></p><section class="battle-decision" aria-label="Target and action preview"><label for="battle-target">Target / destination</label><select id="battle-target"><option value="">Choose target</option></select><div class="battle-review-content"><p id="battle-selection">Select a tile</p><p id="battle-target-info"></p><button id="battle-inspect-target" hidden>Inspect target</button><p id="battle-preview" aria-live="polite"><span id="battle-preview-warning"></span><span id="battle-preview-text">Choose an action and target</span></p><div class="battle-commit"><p id="battle-friendly-warning" aria-live="polite"></p><button id="battle-review" aria-describedby="battle-friendly-warning" disabled>Confirm action</button><button id="battle-cancel" disabled>Cancel action</button></div></div></section>
      <nav class="battle-tools" aria-label="Secondary battle tools"><button id="battle-plan">Plan move + ability</button><button id="battle-undo">Undo move</button><button id="battle-party">Inspect party</button><button id="battle-danger" aria-pressed="false" aria-describedby="battle-danger-info">Show enemy danger</button><button id="battle-log-open">Battle log</button><button id="battle-sound" aria-pressed="false" aria-describedby="battle-sound-status">Enable effects</button><button id="battle-sound-retry" hidden>Retry sound</button><details id="battle-overflow"><summary>More</summary><div class="battle-secondary-controls"></div></details></nav><p id="battle-danger-info">Danger shows living heroes reachable by an enemy attack or Weakening Hex on its next turn, assuming current positions and statuses; it does not predict enemy choice.</p><p id="battle-danger-results" aria-live="polite" aria-atomic="true"></p><p id="battle-sound-status" aria-live="polite">Sound off</p>`;
    const signal=this.abort.signal;
    this.music = mountMusic(this.root.querySelector<HTMLElement>('.battle-secondary-controls')!, signal, 'battle');
    const help=document.createElement('details');help.id='battle-shortcuts';
    help.innerHTML=`<summary>Keyboard shortcuts</summary><p>${BATTLE_KEYS.move.toUpperCase()}: Move · ${BATTLE_KEYS.basic.toUpperCase()}: Basic attack · ${BATTLE_KEYS.ability.toUpperCase()}: selected ability (rail) or offered Special (radial) · 1–9: learned abilities · ${BATTLE_KEYS.wait.toUpperCase()}: Wait / End turn · ${BATTLE_KEYS.confirm.toUpperCase()}: confirm · ${BATTLE_KEYS.cancel}: cancel.</p><p>Rail: choose an action, then a target. Radial: choose a target with the board cursor first, then aim an action; confirm with C or activate its focused button. Arrow keys navigate the board; Enter/Space select a cell or activate a focused control. Tab moves focus. Shortcuts pause while editing, in dialogs, or while holding modifiers. Held keys never repeat actions.</p><ol aria-label="Learned ability shortcuts"></ol>`;
    this.root.querySelector('.battle-tools')!.append(help);
    if (ownsSpringAttackCatalog(session.catalog)) {
      const spring=document.createElement('button');
      spring.type='button';spring.id='battle-spring-attack';spring.hidden=true;
      spring.addEventListener('click',()=>callbacks.springAttack(spring),{signal:this.abort.signal});
      this.root.querySelector('.battle-tools')!.prepend(spring);
    }
    for(const [selector,key,label] of [
      ['#battle-move',BATTLE_KEYS.move,'Move'],['[data-action="basic"]',BATTLE_KEYS.basic,'Basic attack'],
      ['#battle-next',BATTLE_KEYS.wait,'End turn'],['#battle-review',BATTLE_KEYS.confirm,'Confirm action'],
      ['#battle-cancel',BATTLE_KEYS.cancel,'Cancel action'],
    ])shortcutHint(this.root.querySelector<HTMLElement>(selector)!,key,label);
    if (scopedHasteProfile(session.catalog)) {
      const trade=document.createElement('button');
      trade.id='battle-haste-strike';trade.type='button';trade.dataset.action='haste-strike';trade.hidden=true;
      trade.setAttribute('aria-describedby','battle-availability battle-haste-status');
      trade.innerHTML='<strong>Haste strike</strong><span>Gives up movement</span>';
      shortcutHint(trade,BATTLE_KEYS.hasteStrike,'Haste strike');
      this.root.querySelector('#battle-next')!.before(trade);
      const keys=document.createElement('p');
      keys.textContent='H: Haste strike, when available. Choose a target and confirm to give up movement.';
      help.append(keys);
    }
    const draught = document.createElement('button');
    draught.id = 'battle-draught'; draught.type = 'button'; draught.hidden = true;
    draught.addEventListener('click', callbacks.draught, { signal });
    this.root.querySelector('.battle-tools')!.prepend(draught);
    this.root.querySelector('#battle-sound')!.addEventListener('click',callbacks.sound,{signal});
    this.updateSoundControls=mountBattleSoundControls(
      this.root.querySelector<HTMLButtonElement>('#battle-sound')!,
      this.root.querySelector<HTMLButtonElement>('#battle-sound-retry')!,
      this.root.querySelector<HTMLElement>('#battle-sound-status')!,
      callbacks.retrySound,signal,
    );
    this.root.querySelector('#battle-plan')!.addEventListener('click',callbacks.plan,{signal});
    this.root.querySelector('#battle-undo')!.addEventListener('click',callbacks.undo,{signal});
    this.root.querySelector('#battle-danger')!.addEventListener('click',callbacks.danger,{signal});
    const party = this.root.querySelector<HTMLButtonElement>('#battle-party')!;
    party.addEventListener('click',()=>callbacks.inspect(party),{signal});
    this.root.querySelector('#battle-inspect-target')!.addEventListener('click',event=>{const id=(event.currentTarget as HTMLElement).dataset.unitId;if(id)callbacks.inspectTarget(Number(id));},{signal});
    const log = this.root.querySelector<HTMLButtonElement>('#battle-log-open')!;
    log.addEventListener('click',()=>callbacks.log(this.logSnapshot(),log),{signal});
    this.ability=this.root.querySelector('#battle-ability')!;
    this.ability.addEventListener('change',()=>{if(this.ability.value)callbacks.action(this.ability.value as Action);},{signal});
    this.root.querySelector('.battle-actions')!.addEventListener('click',event=>{
      const button=event.target instanceof Element?event.target.closest<HTMLButtonElement>('button[data-action]'):null;
      if(button && !button.disabled)callbacks.action(button.dataset.action as Action);
    },{signal});
    this.target=this.root.querySelector('#battle-target')!;
    this.target.addEventListener('change',()=>{if(this.target.value){const [x,y]=this.target.value.split(',').map(Number);callbacks.target({x,y});}else callbacks.target(null);},{signal});
    this.root.querySelector('#battle-review')!.addEventListener('click',callbacks.confirm,{signal});
    this.root.querySelector('#battle-cancel')!.addEventListener('click',callbacks.cancel,{signal});
    this.planCancel = document.createElement('button');
    this.planCancel.id = 'battle-plan-cancel';
    this.planCancel.type = 'button';
    this.planCancel.textContent = 'Cancel plan';
    this.planCancel.hidden = true;
    this.planCancel.addEventListener('click', callbacks.cancel, { signal });
    document.querySelector('#battle-dock')!.prepend(this.planCancel);
    this.root.querySelector('#battle-next')!.addEventListener('click',callbacks.wait,{signal});
    mountCombatControlsPreference(this.root.querySelector('#battle-overflow')!);
    this.disposePacePreference = mountCombatPacePreference(this.root.querySelector('#battle-overflow')!);
    this.disposeGuidancePreferences = mountClassGuidancePreferences(this.root.querySelector('#battle-overflow')!);
    this.classGuidance = new BattleClassGuidance(this.root, session, () => this.focusAction(), guidance);
    // Keep the action preview and confirmation together before supplemental details on desktop.
    const actions = this.root.querySelector('.battle-section-label')!;
    const dangerResults = this.root.querySelector('#battle-danger-results')!;
    const abilityInfo = this.root.querySelector('#battle-ability-info')!;
    const availability = this.root.querySelector('#battle-availability')!;
    const decision = this.root.querySelector('.battle-decision')!;
    const preview = this.root.querySelector('#battle-preview')!;
    const inspectTarget = this.root.querySelector<HTMLButtonElement>('#battle-inspect-target')!;
    const layout = () => {
      const focused = document.activeElement === inspectTarget;
      if (this.desktop.matches) {
        decision.append(inspectTarget);
        decision.after(abilityInfo);
      } else {
        preview.before(inspectTarget);
        availability.before(abilityInfo);
      }
      if (focused) inspectTarget.focus({preventScroll:true});
      this.classGuidance.place(this.root, this.desktop.matches ? dangerResults : actions);
      this.placeSecondaryControls();
      this.turnQueue.place(this.desktop.matches);
    };
    this.desktop.addEventListener('change', layout, {signal});
    if (this.desktop.matches) layout();
  }
  shortcut(key:string):boolean {
    if(/^[1-9]$/.test(key)) {
      const option=this.ability.options[Number(key)-1];
      if(this.ability.disabled || !option || option.disabled)return false;
      this.ability.value=option.value;
      this.callbacks.action(option.value as Action);
      return true;
    }
    const selector:Record<string,string>={
      [BATTLE_KEYS.move]:'#battle-move',[BATTLE_KEYS.basic]:'[data-action="basic"]',
      [BATTLE_KEYS.wait]:'#battle-next',[BATTLE_KEYS.hasteStrike]:'#battle-haste-strike',
      [BATTLE_KEYS.confirm]:'#battle-review',
    };
    const button=key===BATTLE_KEYS.ability?this.abilityButtons.get(this.ability.value as AbilityId)
      :selector[key]?this.root.querySelector<HTMLButtonElement>(selector[key]):null;
    if(!button || button.disabled || button.closest('[hidden]'))return false;
    button.click();return true;
  }
  applySkin(skin: CombatSkin) {
    this.lastRender = [];
    this.skin = skin;
    document.body.dataset.combatSkin = skin;
    document.body.classList.toggle('battle-skin-radial', skin === 'radial');
    document.body.classList.toggle('battle-skin-rail', skin === 'rail');
    const hide = skin === 'radial';
    for (const node of [
      this.root.querySelector('.battle-section-label'),
      ...this.root.querySelectorAll<HTMLElement>('[data-action]'),
      this.root.querySelector('label[for="battle-ability"]'),
      this.ability,
      this.root.querySelector('#battle-ability-info'),
      this.root.querySelector('#battle-availability'),
      this.root.querySelector('label[for="battle-target"]'),
      this.target,
      this.root.querySelector('#battle-selection'),
      this.root.querySelector('#battle-target-info'),
      this.root.querySelector('#battle-inspect-target'),
      this.root.querySelector('.battle-commit'),
      this.root.querySelector('#battle-plan'),
    ]) if (node instanceof HTMLElement) node.hidden = hide;
    const next = this.root.querySelector<HTMLElement>('#battle-next');
    if (next) {
      next.hidden = false;
      const radial = skin === 'radial';
      const label = next.querySelector('strong');
      if (label) label.textContent = radial ? 'End turn' : 'Wait / End turn';
      next.setAttribute('aria-label', radial ? 'End turn' : 'Wait / End turn');
    }
    this.placeSecondaryControls();
  }

  private placeSecondaryControls(): void {
    const desktop = this.desktop.matches;
    const overflow = this.root.querySelector<HTMLDetailsElement>('#battle-overflow')!;
    const summary = overflow.querySelector('summary')!;
    const group = overflow.querySelector('.battle-secondary-controls')!;
    const tools = this.root.querySelector('.battle-tools')!;
    const help = this.root.querySelector('#battle-shortcuts')!;
    const focused = document.activeElement;
    const title = desktop ? 'Battle tools' : 'More';
    if (summary.textContent !== title) summary.textContent = title;

    const move = (node: Element, parent: Element, before: Element | null = null) => {
      if (node.parentElement === parent) return;
      parent.insertBefore(node, before);
      if (focused instanceof HTMLElement && node.contains(focused)) {
        const focusTarget = parent === group && !overflow.open ? summary : focused;
        focusTarget.focus({preventScroll: true});
      }
    };
    for (const selector of ['#battle-draught', '#battle-party', '#battle-log-open', '#battle-sound', '#battle-sound-retry']) {
      const node = this.root.querySelector(selector)!;
      if (desktop || this.skin === 'radial') move(node, group);
      else move(node, tools, overflow);
    }
    if (desktop) {
      if (tools.firstElementChild !== overflow) tools.prepend(overflow);
      move(help, group);
      move(this.root.querySelector('#battle-danger-info')!, group);
      move(this.root.querySelector('#battle-sound-status')!, group);
    } else {
      move(help, tools);
      if (overflow.nextElementSibling !== help) tools.insertBefore(overflow, help);
      const results = this.root.querySelector('#battle-danger-results')!;
      move(this.root.querySelector('#battle-danger-info')!, this.root, results);
      move(this.root.querySelector('#battle-sound-status')!, this.root);
    }
    if (focused instanceof HTMLElement && overflow.contains(focused) && document.activeElement !== focused) {
      focused.focus({preventScroll: true});
    }
  }

  /** Escape dismisses open desktop tools before battle shortcuts can run. */
  handleSecondaryKey(event: KeyboardEvent): boolean {
    if (!this.desktop.matches) return false;
    const overflow = this.root.querySelector<HTMLDetailsElement>('#battle-overflow[open]');
    if (!overflow) return false;
    const target = event.target instanceof Element ? event.target : null;
    const inside = !!target && overflow.contains(target);
    if (event.key !== 'Escape') return inside;
    if (!event.repeat) {
      const details = (inside ? target.closest<HTMLDetailsElement>('details[open]') : null) ?? overflow;
      details.open = false;
      details.querySelector<HTMLElement>(':scope > summary')!.focus();
    }
    event.preventDefault();
    return true;
  }

  focusAction(){
    if (this.skin === 'radial') {
      this.root.querySelector<HTMLButtonElement>('#battle-next:not(:disabled)')?.focus();
      return;
    }
    this.root.querySelector<HTMLButtonElement>('#battle-move:not(:disabled), #battle-next:not(:disabled)')?.focus();
  }
  renderSound(snapshot:BattleAudioSnapshot) { this.updateSoundControls(snapshot); }
  render(action:Action|null, selected:CellPosition|null, message:string, danger=false, threats:readonly Threat[] | null=null, planWaiting=false, planMove:Extract<Command,{type:'move'}>|null=null, presentationStart:BattleState|null=null) {
    // Hover refreshes only change the board. Rebuilding the live controls during
    // a pointer gesture can disturb native select interaction and scroll anchoring.
    const inputs = [this.session.state, this.session.phase, presentationStart, this.session.pending, this.session.pendingPlan,
      this.session.error, action, selected?.x, selected?.y, message, danger, threats, planWaiting, planMove?.to.x, planMove?.to.y, this.skin];
    if (inputs.every((value, i) => Object.is(value, this.lastRender[i]))) return;
    this.lastRender = inputs;
    this.classGuidance.render(this.skin);
    const s=this.session, enabled=s.phase==='player', actor=s.active;
    const presenting=s.phase==='presenting';
    this.root.dataset.playerTurn=String(enabled);
    this.root.dataset.actionKind=action?.startsWith('ability:') ? 'ability' : action ?? 'idle';
    // The accepted state may already contain the next actor or a defeat. Keep
    // the queue aligned with the board and actor card until presentation finishes.
    this.turnQueue.render(presentationStart ?? s.state);
    this.planCancel.hidden = this.skin !== 'radial' || !planWaiting || !enabled;
    const movement=enabled?previewMovement(s.state,actor.id,s.catalog):null;
    const dangerButton=this.root.querySelector<HTMLButtonElement>('#battle-danger')!;
    dangerButton.disabled=!enabled; dangerButton.setAttribute('aria-pressed',String(danger));
    dangerButton.textContent=danger?'Hide enemy danger':'Show enemy danger';
    const label=(id:number)=>{const unit=s.state.units.find(u=>u.id===id)!;return `${displayName(unit.defId)} #${id}`;};
    const dangerText=!danger ? '' : !threats ? 'Danger information is unavailable.' : threats.length ? threats.map(t=>`${label(t.targetId)}: threatened by ${t.enemyIds.map(label).join(', ')}`).join('. ') + '.' : 'No living heroes are currently threatened.';
    const results=this.root.querySelector<HTMLElement>('#battle-danger-results')!;
    if(results.textContent!==dangerText)results.textContent=dangerText;
    this.root.querySelector<HTMLButtonElement>('#battle-plan')!.disabled=!enabled || actor.hasMoved || actor.hasActed || !movement?.ok;
    this.root.querySelector<HTMLButtonElement>('#battle-undo')!.disabled=!s.canUndoMove;
    const spring=this.root.querySelector<HTMLButtonElement>('#battle-spring-attack');
    if(spring){
      const reason=springAttackAvailability(s);
      spring.hidden=reason===null;
      spring.disabled=!enabled || reason!=='';
      spring.textContent=reason?`Spring Attack · ${reason}`:'Spring Attack';
    }
    const info=unitFeedback(s,actor);
    const draught = this.root.querySelector<HTMLButtonElement>('#battle-draught')!;
    const ledger = s.state.draughts;
    draught.hidden = !ledger;
    if (ledger) {
      const remaining = ledger.stock - draughtsSpent(ledger);
      const reason = !remaining ? 'None left' : !enabled ? 'Wait for your turn' : actor.hasActed ? 'Action spent' :
        actor.hp === info.def.stats.maxHp ? 'Full HP' : '';
      draught.disabled = !!reason;
      draught.textContent = `Healing Draught ×${remaining}${reason ? ` · ${reason}` : ''}`;
    }
    // End Turn commits the next actor and round before the board finishes the handoff.
    const displayActor = presentationStart
      ? s.state.units.find(unit=>unit.id===presentationStart.initiative[presentationStart.activeIndex])!
      : actor;
    const displayInfo = displayActor===actor ? info : unitFeedback(s,displayActor);
    const outcome = s.state.outcome==='ongoing'?'':s.state.outcome==='playerWin'?'Victory · ':'Defeat · ';
    if (enabled || s.state.outcome !== 'ongoing') this.openingEnemyTurn = false;
    const opening = this.openingEnemyTurn && displayActor.side === 'enemy';
    const turn = opening ? 'Enemy opening turn (initiative)' : actor.side === 'player' ? 'Your turn' : 'Enemy turn';
    const activeLine=this.actorRoot.querySelector('#battle-active')!;
    activeLine.textContent=presenting
      ? `Round ${presentationStart?.round ?? s.state.round} · ${opening ? turn + ' · ' : ''}Resolving action (Animating)`
      : `${outcome}Round ${s.state.round} · ${turn}${s.phase==='error'?' · Battle stopped':''}`;
    // Desktop shows the opening turn on one line: these details stay for assistive technology only.
    if(opening) activeLine.replaceChildren(...activeLine.textContent.split(/( \(initiative\)| action \(Animating\))/).map((text,i)=>{
      const part=document.createElement('span');part.textContent=text;part.className=i%2?'battle-turn-detail':'';return part;
    }));
    this.actorRoot.querySelector('#battle-actor-name')!.textContent=displayInfo.name;
    this.actorRoot.querySelector('#battle-hp')!.textContent=`HP ${displayActor.hp}/${displayInfo.def.stats.maxHp}`;
    this.actorRoot.querySelectorAll<HTMLImageElement>('.battle-portrait').forEach(img=>{img.hidden=img.dataset.unitType!==displayActor.defId;});
    (this.actorRoot.querySelector('.battle-health span') as HTMLElement).style.width=`${100*displayActor.hp/displayInfo.def.stats.maxHp}%`;
    this.stats.textContent=`AC ${displayInfo.armorClass} · Accuracy ${displayInfo.accuracy>=0?'+':''}${displayInfo.accuracy}`;
    this.actorRoot.querySelector('#battle-status')!.textContent=displayInfo.status;
    this.actorRoot.toggleAttribute('data-long-turn',presenting || opening);
    this.actorRoot.querySelector('#battle-budgets')!.textContent=presenting
      ? 'Move locked / Action locked'
      : `Move ${actor.hasMoved?'spent':'ready'} / Action ${actor.hasActed?'spent':'ready'}`;
    const locked=presenting?'Resolving action. Gameplay is locked until presentation finishes.':s.phase==='enemy'?'Enemy turn. Hero actions are unavailable.':s.phase==='ended'?'Battle complete. Gameplay is unavailable.':s.phase==='error'?'Battle stopped. Use recovery or restart.':'';
    const abilities=ownedAbilities(s,displayActor.defId),key=abilities.map(a=>a.id).join('|');
    const strike=this.root.querySelector<HTMLButtonElement>('#battle-haste-strike');
    if (strike) {
      const trade=enabled && legalHasteStrike(s);
      strike.hidden=this.skin==='radial' || !trade;
      strike.disabled=!trade;
    }
    const hasteStatus=this.actorRoot.querySelector<HTMLElement>('#battle-haste-status');
    if (hasteStatus) {
      const text=hasteBattleStatus(presentationStart??s.state,s.catalog);
      hasteStatus.hidden=!text;
      if (hasteStatus.textContent!==text) hasteStatus.textContent=text;
    }
    if(key!==this.abilityKey){
      this.abilityKey=key;this.ability.replaceChildren(...abilities.map(a=>new Option(displayName(a.id),a.id)));
      // Reconcile only when the learned set changes, preserving focus and scroll
      // while selection, previews and pointer hover refresh the HUD.
      for(const button of this.abilityButtons.values())button.remove();
      this.abilityButtons.clear();
      const next=this.root.querySelector('#battle-next')!;
      for(const [index,ability] of abilities.entries()){
        const button=document.createElement('button'),label=document.createElement('strong'),hint=document.createElement('span');
        button.type='button';button.dataset.action=ability.id;button.hidden=this.skin==='radial';
        label.textContent=displayName(ability.id);hint.id=`battle-ability-state-${index}`;
        button.setAttribute('aria-label',label.textContent);
        button.setAttribute('aria-describedby',`${hint.id} battle-availability`);
        button.append(label,hint);next.before(button);this.abilityButtons.set(ability.id,button);
      }
      this.root.querySelector('#battle-shortcuts ol')!.replaceChildren(...abilities.map((a,index)=>{
        const item=document.createElement('li');item.textContent=`${index<9?index+1:'Picker'}: ${displayName(a.id)}`;return item;
      }));
      this.ability.setAttribute('aria-keyshortcuts',abilities.slice(0,9).map((_,index)=>index+1).join(' '));
      this.ability.title='1–9: select a learned ability (outside editable controls)';
    }
    if(action?.startsWith('ability:'))this.ability.value=action;
    this.ability.disabled=!enabled || actor.hasActed || !abilities.length;
    const chosen=s.catalog.abilities[this.ability.value as AbilityId];
    for(const [index,ability] of abilities.entries()){
      const button=this.abilityButtons.get(ability.id)!;
      const keys=[...(index<9?[String(index+1)]:[]),...(ability.id===chosen?.id?[BATTLE_KEYS.ability]:[])];
      if(ability.kind==='cureLightWounds')this.ability.options[index].disabled=displayActor.cureLightWoundsCastRound!==undefined;
      if(ability.kind==='haste') this.ability.options[index].disabled=Boolean(displayActor.hasteCast);
      if(keys.length)shortcutHint(button,keys.join(' '),displayName(ability.id));
      else {button.removeAttribute('aria-keyshortcuts');button.removeAttribute('title');}
    }
    const progressionHints=battleAbilityProgressionHints(s.catalog,displayActor,abilities,chosen);
    this.root.querySelector('#battle-ability-info')!.textContent=(chosen
      ? `${!enabled?locked+' ':displayActor.hasActed?'Action spent. ':''}${chosen.kind==='coneOfCold'?'Choose a cardinal direction':`Range ${chosen.rangeMin}–${chosen.rangeMax}${farShotNote(s.catalog,chosen)}`} · ${chosen.kind==='weakeningHex'?`Hostile target · Will save vs DC ${10+displayInfo.def.stats.power} · −2 accuracy on failure until target turn end or source/target defeat`:chosen.kind==='healGoblin'?'Living injured goblin ally · heal up to 4 HP · no self heal or revival · no roll':chosen.kind==='secondWind'?`Self only · heal up to ${chosen.healBase+displayInfo.def.stats.power} HP · ${displayActor.secondWindUsed?'0':'1'}/1 use this battle · no roll`:chosen.kind==='taunt'?'Hostile target · forced target until its next turn ends · no roll':chosen.kind==='markTarget'?'Hostile target · +2 on next player attack roll, consumed even on miss · no damage or roll':chosen.kind==='pinningShot'||chosen.kind==='frostSnare'?'Hostile target · blocks movement until its next turn ends or source/target defeat · no damage or roll':chosen.kind==='totalDefense'&&isUiSelfTarget(s.catalog,chosen.id)?`Self only · +${chosen.dodgeBonus} dodge AC until your next turn`:chosen.kind==='mageShield'&&isUiSelfTarget(s.catalog,chosen.id)?`Self only · +${chosen.shieldBonus} AC and blocks Magic Missile · ${displayActor.mageShield?'0':'1'}/1 cast this battle`:chosen.kind==='falseLife'?`Self only · separate temporary HP · ${displayActor.falseLifeHp===undefined?'1':'0'}/1 use this battle`:chosen.kind==='haste'?`Self or one living ally in sight · +2 movement, +1 to attack rolls and AC for the next two turns · ${displayActor.hasteCast?'0':'1'}/1 cast this battle`:chosen.kind==='cureLightWounds'?`Wounded self or one adjacent ally · Heal 1d${chosen.die} + ${chosen.bonus} HP, up to max · ${displayActor.cureLightWoundsCastRound===undefined?'1':'0'}/1 cast this battle`:chosen.kind==='barkskin'?`Self or one adjacent living ally · +2 natural armor AC through this battle · ${displayActor.barkskinCastRound===undefined?'1':'0'}/1 use this battle`:chosen.kind==='solidFog'?`Clipped cloud · hinders sight and movement for both sides · no damage · ${displayActor.solidFog?'0':'1'}/1 cast this battle`:chosen.kind==='dimensionDoor'?`Visible empty landing tile · Mage only · Ends the Mage’s turn · ${displayActor.dimensionDoorCastRound===undefined?'1':'0'}/1 cast this battle`:chosen.kind==='coneOfCold'?`Terrain-clipped cone up to 3 rows · hits allies and enemies, not caster · ${displayActor.coneOfColdCastRound===undefined?'1':'0'}/1 cast this battle`:chosen.kind==='iceStorm'?`Visible tile · clipped cross · hits either side and caster · ${displayActor.iceStorm?'0':'1'}/1 cast this battle`:chosen.kind==='fireball'?`Visible tile · radius ${chosen.radius}, blocked by walls · ${chosen.damageDice}d${chosen.damageDie} fire to both sides · Dexterity DC ${chosen.dc} for half · ${displayActor.fireballCastRound===undefined?'1':'0'}/1 cast this battle`:chosen.kind==='spikeGrowth'?`Vegetated ground · hazardous to both sides · ${displayActor.spikeGrowth?'0':'1'}/1 cast this battle`:chosen.kind==='magicMissile'?'Living target, including allies · automatic force damage':chosen.kind==='guardedAttack'?'Hostile target · −2 attack / +2 AC until next turn':chosen.kind==='rapidShot'?'Two rolls against one enemy · Mark applies to arrow 1 only':'Hostile target · attack roll'}${progressionHints.level} · uses ${chosen.kind==='rapidShot'?'movement and action':'action'}`
      : 'No owned abilities')+progressionHints.progression;
    if(chosen?.kind==='secondWind')this.root.querySelector('#battle-ability-info')!.textContent+=displayActor.secondWindUsed?' · Use exhausted':displayActor.hp===displayInfo.def.stats.maxHp?' · Full health':'';
    this.root.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(b=>{
      if (b===strike) {
        b.setAttribute('aria-pressed',String(action==='haste-strike'));
        return;
      }
      const spent=b.dataset.action==='move'?actor.hasMoved:actor.hasActed;
      const ability=b.dataset.action?.startsWith('ability:')?s.catalog.abilities[b.dataset.action as AbilityId]:null;
      const useReason=ability?.kind==='cureLightWounds' && displayActor.cureLightWoundsCastRound!==undefined?'Use exhausted':ability?.kind==='haste' && displayActor.hasteCast?'Use exhausted':ability?.kind==='solidFog' && displayActor.solidFog?'Use exhausted':ability?.kind==='dimensionDoor' && displayActor.dimensionDoorCastRound!==undefined?'Use exhausted':ability?.kind==='coneOfCold' && displayActor.coneOfColdCastRound!==undefined?'Use exhausted':ability?.kind==='iceStorm' && displayActor.iceStorm?'Use exhausted':ability?.kind==='fireball' && displayActor.fireballCastRound!==undefined?'Use exhausted':ability?.kind==='secondWind'?(displayActor.secondWindUsed?'Use exhausted':displayActor.hp===displayInfo.def.stats.maxHp?'Full health':''):'';
      const needsMove=ability?.kind==='rapidShot';
      const reason=!enabled?'Unavailable':spent?'Spent':needsMove && actor.hasMoved?'Movement spent':useReason || (b.dataset.action==='move' && !movement?.ok?'Unavailable':'');
      b.disabled=!!reason;
      b.setAttribute('aria-pressed',String(b.dataset.action===action));
      b.querySelector('span')!.textContent=reason || (b.dataset.action==='move'?'Uses movement':needsMove?'Uses movement and action':'Uses action');
    });
    this.root.querySelector('#battle-availability')!.textContent=locked || `${actor.hasMoved?'Movement spent. ':''}${actor.hasActed?'Action spent. ':''}Choose an action, then a target. Wait asks for confirmation if you can still move, have an unspent action, or will take terrain hazard damage.`;
    (this.root.querySelector('#battle-next') as HTMLButtonElement).disabled=!enabled;
    const review=this.root.querySelector<HTMLButtonElement>('#battle-review')!;
    review.disabled=!enabled || (!s.pending && !s.pendingPlan);
    const strikeReview=s.pending?.type==='useAbility' && s.pending.hasteStrike;
    const reviewLabel=strikeReview?'Review Haste strike':'Confirm action';
    if (review.textContent!==reviewLabel) { review.textContent=reviewLabel;shortcutHint(review,BATTLE_KEYS.confirm,reviewLabel); }
    (this.root.querySelector('#battle-cancel') as HTMLButtonElement).disabled=!enabled || !action;
    const selectionLabel=this.root.querySelector<HTMLElement>('#battle-selection')!;
    selectionLabel.dataset.selected=String(!!selected);
    selectionLabel.textContent=selected?`Selected (${selected.x}, ${selected.y})`:'Select a tile';
    renderBattleTargetInfo(this.root,s,action,selected,this.skin,presentationStart);
    const selectedTile = selected && s.catalog.maps[s.state.mapId].cells.find(cell => cell.x === selected.x && cell.y === selected.y);
    const terrainNote = selectedTile?.terrainId === 'rock' && (!action || action === 'move')
      ? 'Rocky ground blocks movement and line of sight' : message;
    const previewTextContent = s.error ? `${s.phase==='error'?'Battle stopped':'Unavailable'}: ${s.error}` : terrainNote;
    const prepared = s.pendingPlan?.ability ?? s.pending;
    const warning = enabled && prepared ? friendlyFire(s, prepared) : '';
    const previewParts=battlePreviewWarningParts(previewTextContent,warning);
    this.root.querySelector('#battle-preview-warning')!.textContent = previewParts.inlineWarning;
    this.root.querySelector('#battle-preview-text')!.textContent = previewParts.body;
    this.root.querySelector('#battle-friendly-warning')!.textContent = previewParts.railWarning;
    const targetOptions: HTMLOptionElement[]=[];
    const ground=enabled&&action?groundSpellCenters(s,action,planMove?.to):null;
    if(enabled && action==='move') {if(movement?.ok) for(const c of movement.cells.filter(c=>c.cost>0)) targetOptions.push(new Option(`(${c.cell.x}, ${c.cell.y}) · cost ${c.cost}`,`${c.cell.x},${c.cell.y}`));}
    else if(enabled && action) {
      if (ground) targetOptions.push(...battleGroundTargetOptions(s,action,planMove,ground));
      else targetOptions.push(...battleUnitTargetOptions(s,action,planMove));
    }
    const selectedValue=selected?`${selected.x},${selected.y}`:'';
    // Board inspection may select an illegal destination. Keep it visible with
    // its authoritative rejection instead of leaving the dropdown blank.
    if(selected && !targetOptions.some(o=>o.value===selectedValue)) {
      const command=action==='move'?{type:'move' as const,unitId:actor.id,to:selected}
        : action && ground ? actionCommand(s,action,selected) : null;
      const preview=command ? ground && planMove && command.type==='useAbility'
        ? previewTacticalPlan(s.state,planMove,command,s.catalog) : s.preview(command) : null;
      const reason=preview && !preview.ok?previewText(preview):'Unavailable target';
      const option=new Option(`(${selected.x}, ${selected.y}) · ${reason}`,selectedValue);
      option.disabled=true;targetOptions.push(option);
    }
    this.target.replaceChildren(new Option(action===CONE_OF_COLD.id?'Choose direction':action===DIMENSION_DOOR.id?'Choose landing tile':'Choose target',''),...targetOptions);
    this.target.value=selected?`${selected.x},${selected.y}`:'';this.target.disabled=!enabled || !action;
  }
  logSnapshot(): BattleLogSnapshot {
    return this.log.snapshot();
  }

  append(before: BattleState, events: readonly BattleEvent[]) {
    this.log.append(before, events);
  }
  dispose(){this.abort.abort();this.classGuidance.dispose();this.disposePacePreference();this.disposeGuidancePreferences();this.turnQueue.dispose();this.planCancel.remove();this.root.replaceChildren();this.actorRoot.replaceChildren();this.actorRoot.hidden=true;}
}
