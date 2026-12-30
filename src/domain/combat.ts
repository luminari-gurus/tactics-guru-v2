import { previewTurnEndHazard } from './terrainHazards';
import { planDimensionDoor, scopedDimensionDoorProfile } from './dimensionDoor';
import { CONE_OF_COLD_RULES, coneFacing, planConeOfCold, rollConeOfCold, scopedConeOfColdProfile } from './coneOfCold';
import { scopedCureLightWoundsProfile } from './cureLightWounds';
import { recklessCharge } from '../content/abilities';
import { moveUnit, previewMove, previewMovement, type MovePreview } from './grid';
import { activeHaste, scopedHasteProfile } from './haste';
import { planSpringAttack } from './springAttack';
import { improvedCriticalThreatMin } from './improvedCritical';
import { activeSolidFogCells, planSolidFog, scopedSolidFogProfile, solidFogBlocksSight } from './solidFog';
import { planIceStorm, rollIceStorm, scopedIceStormProfile } from './iceStorm';
import { fireballCells, scopedFireballProfile } from './fireball';
import { advanceBattleTurn } from './turnTransition';
import { absorbDamage, appendDamage, releaseTerminalScopedEffects } from './battleDamage';
import { scopedSpikeGrowthProfile, spikeGrowthCells } from './spikeGrowth';
import { scopedBarkskinProfile } from './barkskin';
import { afterBerserkerStrike, frenzyAccuracy, attackAccuracyModifiers, clearDefeatedDefenses, clearDefeatedTaunts, clearDefeatedControlEffects, combatStats, formationAccuracy, grantGuard, markSource, openingAccuracy, removeMark, tauntSource, weakenedImmune } from './effects';
import type { CellPosition, ContentCatalog } from '../content/types';
import { HEAL_GOBLIN_IDS, MAGIC_MISSILE } from '../content/constants';
import { previewCommand, readBattleState } from './battle';
import { canCleave, CLEAVE } from './cleave';
import { CRITICAL_DAMAGE_MULTIPLIER, D20_SIDES, HEIGHT_ATTACK_MODIFIER, MIN_HIT_DAMAGE, NATURAL_AUTO_MISS, NATURAL_CRITICAL } from './constants';
import { entangleCells, isEntangleVegetation, scopedEntangleProfile } from './entangle';
import { scopedDrivingBashProfile } from './drivingBash';
import { FALSE_LIFE, scopedFalseLifeBonus } from './falseLife';
import { applyPush, previewPush } from './forcedMovement';
import { MANYSHOT, scopedManyshotProfile } from './manyshot';
import { activeMageShield, scopedMageShieldProfile } from './mageShield';
import { POWER_ATTACK, isScopedPowerAttack } from './powerAttack';
import { pointBlankShotBonus } from './pointBlankShot';
import { rollDie } from './rng';
import { RAPID_SHOT } from './rapidShot';
import { SCORCHING_RAY, scopedScorchingRayProfile } from './scorchingRay';
import { battleLineOfSightBlocked } from './battleTerrain';
import { manhattanDistance } from './targeting';
import { proneMeleePenalty, scopedTrippingStrikeProfile, trippingStrikeImmune } from './trippingStrike';
import { scopedTotalDefenseProfile } from './totalDefense';
import { weaponSpecializationDamage } from './weaponSpecialization';
import type { AttackBonusBreakdown, AttackModifier, BattleEvent, BattleState, Command, CommandResult, Entangled, PhysicalDamage, Rejection, UnitState } from './types';

const stats = (catalog: ContentCatalog, u: UnitState) => u.side === 'player' ? catalog.heroes[u.defId].stats : catalog.enemies[u.defId].stats;
const elevation = (catalog: ContentCatalog, state: BattleState, u: UnitState) =>
  catalog.maps[state.mapId].cells.find(c => c.x === u.cell.x && c.y === u.cell.y)!.elevation;
type AttackPreviewBase = { readonly ok: true; readonly command: Extract<Command, { type: 'useAbility' }>; readonly targetId: number;
  readonly charge?: MovePreview;
  readonly exposed?: true;
  readonly bonus: number; readonly armorClass: number; readonly markBonus?: number;
  readonly proneArmorPenalty?:4; readonly formationBonus?: number; readonly bonusBreakdown?: AttackBonusBreakdown; readonly push?: ReturnType<typeof previewPush> };
export type AttackPreview = AttackPreviewBase & { readonly damage: number; readonly criticalDamage: number; readonly criticalThreatMin?:19;
  readonly physical?: PhysicalDamage;
  readonly weaponSpecializationBonus?: 2;
  readonly rapidShot?: { readonly shots:2; readonly followUpBonus:number };
  readonly manyshot?: { readonly arrows:2 } };
type ScorchingRayPreview = AttackPreviewBase & { readonly scorchingRay: { readonly dice:4; readonly sides:6; readonly damageType:'fire' } };
type HostileAttackPreview = AttackPreview | ScorchingRayPreview;
/** Fixed-damage attack preview for weapon consumers (including enemy AI). */
export function previewAttack(state: unknown, input: unknown, catalog: ContentCatalog): AttackPreview | Rejection {
  const preview=previewHostileAttack(state,input,catalog);
  return preview.ok && 'scorchingRay' in preview ? {ok:false,reason:'wrongTargetKind'} : preview;
}

/** Common legality and attack-roll math; no RNG access. */
function previewHostileAttack(state: unknown, input: unknown, catalog: ContentCatalog): HostileAttackPreview | Rejection {
  const intent = previewCommand(state, input, catalog); if (!intent.ok) return intent;
  if (intent.command.type !== 'useAbility') return { ok: false, reason: 'malformedCommand' };
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  return previewValidatedAttack(checked.state,intent.command,catalog);
}
function previewValidatedAttack(snapshot: BattleState, command: AttackPreview['command'], catalog: ContentCatalog): HostileAttackPreview | Rejection {
  const actor = snapshot.units.find(u => u.id === command.unitId)!;
  if (command.hasteStrike) {
    if (actor.haste!=='strikeReady' || !actor.hasActed || actor.hasMoved || !activeHaste(actor,catalog))
      return {ok:false,reason:'useExhausted'};
  } else if (actor.hasActed) return { ok: false, reason: 'alreadyActed' };
  if (!Object.hasOwn(catalog.abilities, command.abilityId)) return { ok: false, reason: 'unknownAbility' };
  const profile = catalog.abilities[command.abilityId];
  if (profile.kind !== 'attack' && profile.kind !== 'guardedAttack' && profile.kind !== 'shieldBash' && profile.kind !== 'recklessCharge' && profile.kind !== 'powerAttack' && profile.kind !== 'rapidShot' && profile.kind !== 'manyshot' && profile.kind !== 'scorchingRay')
    return { ok: false, reason: 'wrongTargetKind' };
  if (profile.kind === 'powerAttack' && (command.abilityId !== POWER_ATTACK.id || !isScopedPowerAttack(catalog, profile)))
    return { ok: false, reason: 'unknownAbility' };
  if (profile.kind === 'manyshot' && (command.abilityId !== MANYSHOT.id || profile !== scopedManyshotProfile(catalog)))
    return {ok:false,reason:'unknownAbility'};
  if (profile.kind === 'rapidShot' && command.abilityId !== RAPID_SHOT.id) return {ok:false,reason:'unknownAbility'};
  if (profile.kind === 'scorchingRay' && (command.abilityId !== SCORCHING_RAY.id || profile !== scopedScorchingRayProfile(catalog)))
    return {ok:false,reason:'unknownAbility'};
  if (!profile.owners.includes(actor.defId)) return { ok: false, reason: 'abilityNotOwned' };
  if (profile.kind === 'scorchingRay' && actor.scorchingRayUsed) return {ok:false,reason:'useExhausted'};
  if (profile.kind === 'rapidShot' && actor.hasMoved) return {ok:false,reason:'alreadyMoved'};
  if (!('unitId' in command.target)) return { ok: false, reason: 'wrongTargetKind' };
  const targetId = command.target.unitId;
  const target = snapshot.units.find(u => u.id === targetId);
  if (!target) return { ok: false, reason: 'missingTarget' };
  if (target.hp === 0) return { ok: false, reason: 'targetDefeated' };
  if (target.side === actor.side) return { ok: false, reason: 'sameSide' };
  const source = tauntSource(actor, snapshot.units);
  if (source && target.id !== source.id) return { ok: false, reason: 'tauntedTargetRequired' };
  let charge: MovePreview | undefined;
  if (profile.kind === 'recklessCharge') {
    if (command.abilityId !== recklessCharge.id || actor.defId !== 'orc_berserker')
      return {ok:false,reason:'unknownAbility'};
    const reach = previewMovement(snapshot,actor.id,catalog);
    if (!reach.ok) return reach;
    // Commit to the cheapest contact cell (grid tie-breaks y, x). Don't pad a
    // short approach by picking a more distant endpoint or counting terrain cost.
    const contact = reach.cells.find(({cell}) => manhattanDistance(cell,target.cell) === 1);
    if (!contact) return {ok:false,reason:'unreachable'};
    if (!contact.cost) return {ok:false,reason:'outOfRange'};
    const route = previewMove(snapshot,{type:'move',unitId:actor.id,to:contact.cell},catalog);
    if (!route.ok) return route;
    if (route.path.length - 1 < profile.minSteps) return {ok:false,reason:'outOfRange'};
    charge = route;
  }
  const origin = charge ? {...actor,cell:charge.command.to} : actor;
  const distance = manhattanDistance(origin.cell, target.cell);
  if (distance < profile.rangeMin || distance > profile.rangeMax) return { ok: false, reason: 'outOfRange' };
  if (battleLineOfSightBlocked(catalog,snapshot,origin.cell, target.cell)) return { ok: false, reason: 'blockedLos' };
  const rise = elevation(catalog, snapshot, origin) - elevation(catalog, snapshot, target);
  const height = rise > 0 ? HEIGHT_ATTACK_MODIFIER : rise < 0 ? -HEIGHT_ATTACK_MODIFIER : 0;
  const trade = profile.kind === 'powerAttack' ? profile.trade : 0;
  const closeShot = pointBlankShotBonus(catalog, actor, command.abilityId, profile, distance);
  const { accuracy: baseAccuracy, power } = stats(catalog, actor);
  const marker = actor.side === 'player' ? markSource(target, snapshot.units) : undefined;
  const markProfile = marker && Object.values(catalog.abilities).find(a => a.kind === 'markTarget' && a.owners.includes(marker.defId));
  const markBonus = markProfile?.kind === 'markTarget' ? markProfile.accuracyBonus : 0;
  const formationBonus = formationAccuracy(actor, snapshot.units, catalog);
  const { guardedStrike, weakened } = attackAccuracyModifiers(actor, profile.kind === 'guardedAttack');
  const adjustments: AttackModifier[] = [
    { kind: 'guardedStrike', amount: guardedStrike },
    { kind: 'weakened', amount: weakened },
    { kind: 'elevation', amount: height },
    { kind: 'mark', amount: markBonus },
    { kind: 'formation', amount: formationBonus },
    { kind: 'opening', amount: openingAccuracy(actor, target, snapshot.units, catalog) },
    { kind: 'bloodFrenzy', amount: frenzyAccuracy(actor) },
    { kind: 'powerAttack', amount: -trade },
    { kind: 'pointBlankShot', amount: closeShot },
  ];
  const haste=activeHaste(actor,catalog);
  if (haste) adjustments.push({kind:'haste',amount:haste.attackBonus});
  if (profile.kind === 'rapidShot' || profile.kind === 'manyshot') adjustments.push({kind:profile.kind,amount:-profile.attackPenalty});
  const modifiers = adjustments.filter(modifier => modifier.amount !== 0);
  const bonus = modifiers.reduce((total, modifier) => total + modifier.amount, baseAccuracy);
  const proneArmorPenalty=proneMeleePenalty(target,profile,catalog);
  const common = {ok:true as const,command,targetId,bonus,
    ...(target.recklessExposure ? {exposed:true as const} : {}),
    ...(proneArmorPenalty ? {proneArmorPenalty} : {}),
    ...(modifiers.length ? { bonusBreakdown: { baseAccuracy, modifiers } } : {}),
    ...(formationBonus ? {formationBonus} : {}), ...(markBonus ? {markBonus} : {}),
    armorClass:combatStats(target,catalog).armorClass-proneArmorPenalty};
  if (profile.kind==='scorchingRay') return {...common,
    scorchingRay:{dice:profile.damageDice,sides:profile.damageDie,damageType:profile.damageType}};
  const criticalThreatMin=improvedCriticalThreatMin(catalog,actor,command.abilityId,profile);
  const specialization = weaponSpecializationDamage(catalog,actor,command.abilityId,profile);
  const base = profile.baseDamage + power + (rise > 0 ? profile.uphillDamage : 0) + trade + closeShot + specialization;
  const defender = target.side === 'player' ? catalog.heroes[target.defId] : catalog.enemies[target.defId];
  const response = profile.damageType && defender.damageTraits?.[profile.damageType];
  const multiplier = response === 'resistant' ? 0.5 : response === 'vulnerable' ? 2 : 1;
  // Legacy weapons applied their minimum before doubling a critical. Typed packets apply it last.
  const packet = (critical: number) => profile.damageType
    ? Math.max(MIN_HIT_DAMAGE, Math.floor(base * critical * multiplier))
    : Math.max(MIN_HIT_DAMAGE, base) * critical;
  return { ...common,
    ...(charge ? {charge} : {}),
    ...(criticalThreatMin ? {criticalThreatMin} : {}),
    ...(specialization ? {weaponSpecializationBonus:specialization} : {}),
    ...(profile.kind === 'manyshot' ? {manyshot:{arrows:profile.arrows}} : {}),
    ...(profile.kind === 'rapidShot' ? { rapidShot:{shots:2 as const,followUpBonus:bonus-markBonus} } : {}),
    ...(profile.kind === 'shieldBash' ? { push: previewPush(snapshot, actor, target, catalog) } : {}),
    ...(profile.damageType ? { physical: { type: profile.damageType, ...(response ? { response } : {}) } } : {}),
    damage: packet(1), criticalDamage: packet(CRITICAL_DAMAGE_MULTIPLIER) };
}

function attackResult(natural:number,total:number,armorClass:number,criticalThreatMin=NATURAL_CRITICAL): 'critical' | 'hit' | 'miss' {
  if (natural===NATURAL_CRITICAL) return 'critical';
  if (natural===NATURAL_AUTO_MISS || total<armorClass) return 'miss';
  return natural>=criticalThreatMin ? 'critical' : 'hit';
}

function rollStrike(snapshot: BattleState, preview: HostileAttackPreview, rng: BattleState['rng']) {
  const roll=rollDie(rng,D20_SIDES), total=roll.value+preview.bonus;
  const result=attackResult(roll.value,total,preview.armorClass,
    'criticalThreatMin' in preview ? preview.criticalThreatMin : undefined);
  let damage=0, nextRng=roll.rng;
  if (result!=='miss') {
    if ('scorchingRay' in preview) {
      for (let i=0;i<preview.scorchingRay.dice;i++) {
        const die=rollDie(nextRng,preview.scorchingRay.sides); damage+=die.value; nextRng=die.rng;
      }
      if (result==='critical') damage*=CRITICAL_DAMAGE_MULTIPLIER;
    } else damage=result==='critical'?preview.criticalDamage:preview.damage;
  }
  const packet=absorbDamage(snapshot.units.find(unit=>unit.id===preview.targetId)!,damage);
  return {preview,roll,total,result,damage,packet,hp:packet.health.hp,rng:nextRng};
}

/** Commit both planned legs and exactly one sword roll as one accepted intent. */
export function resolveSpringAttack(state:unknown,input:unknown,catalog:ContentCatalog):CommandResult {
  const intent=previewCommand(state,input,catalog);
  if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='springAttack') return {ok:false,reason:'malformedCommand'};
  const checked=readBattleState(state,catalog);
  if (!checked.ok) return checked;
  const snapshot=checked.state, actor=snapshot.units.find(u=>u.id===command.unitId)!;
  const plan=planSpringAttack(snapshot,command,catalog,actor.springAttackUsed===true);
  if (!plan.ok) return plan;
  let strike:ReturnType<typeof rollStrike>;
  try {strike=rollStrike(snapshot,plan.strike,snapshot.rng);}
  catch {return {ok:false,reason:'invalidState'};}
  const {unitId,retreat,targetId}=command;
  const {roll,total,result,packet,hp,preview:{bonus,armorClass,bonusBreakdown,markBonus}}=strike;
  const events:BattleEvent[]=[
    {type:'moved',unitId,path:plan.approach.path},
    {type:'abilityUsed',unitId,abilityId:plan.strike.command.abilityId,target:{unitId:targetId}},
    {type:'attackRolled',unitId,targetId,natural:roll.value,bonus,total,armorClass,result,
      ...(bonusBreakdown ? {bonusBreakdown} : {})},
  ];
  let units=snapshot.units.map(unit=>{
    if (unit.id===unitId) return {...unit,cell:retreat,hasMoved:true,hasActed:true,springAttackUsed:true as const};
    if (unit.id!==targetId) return unit;
    const updated=clearDefeatedDefenses({...unit,...packet.health});
    return markBonus ? removeMark(updated) : updated;
  });
  if (markBonus) events.push({type:'markConsumed',unitId:targetId,sourceId:snapshot.units.find(unit=>unit.id===targetId)!.markedBy!});
  appendDamage(events,plan.strike,packet);
  if (hp===0) events.push({type:'defeated',unitId:targetId});
  units=clearDefeatedControlEffects(clearDefeatedTaunts(units,events),events);
  events.push({type:'moved',unitId,path:plan.retreat.path});
  const outcome=units.some(u=>u.side==='enemy' && u.hp>0) ? 'ongoing' : 'playerWin';
  if (outcome!=='ongoing') events.push({type:'battleEnded',outcome});
  return {ok:true,state:{...snapshot,units:releaseTerminalScopedEffects(units,outcome),rng:strike.rng,
    outcome,commandCount:snapshot.commandCount+1},events};
}

/** Ordinary attacks never end a turn. Scoped Ray damage or a Cleave follow-up is staged before committing. */
export function resolveAttack(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const intent = previewCommand(state, input, catalog);
  if (!intent.ok) return intent;
  if (intent.command.type === 'useAbility' && catalog.abilities[intent.command.abilityId]?.kind === 'magicMissile')
    return resolveMagicMissile(state, input, catalog);
  if (intent.command.type === 'useAbility' && catalog.abilities[intent.command.abilityId]?.kind === 'totalDefense')
    return resolveTotalDefense(state, input, catalog);
  if (intent.command.type === 'useAbility' && catalog.abilities[intent.command.abilityId]?.kind === 'falseLife')
    return resolveFalseLife(state,input,catalog);
  if (intent.command.type==='useAbility' && catalog.abilities[intent.command.abilityId]?.kind==='haste')
    return resolveHaste(state,input,catalog);
  if (intent.command.type==='useAbility' && catalog.abilities[intent.command.abilityId]?.kind==='fireball')
    return resolveFireball(state,input,catalog);
  if (intent.command.type==='useAbility' && catalog.abilities[intent.command.abilityId]?.kind==='dimensionDoor')
    return resolveDimensionDoor(state,input,catalog);
  if (intent.command.type==='useAbility' && catalog.abilities[intent.command.abilityId]?.kind==='coneOfCold')
    return resolveConeOfCold(state,input,catalog);
  if (intent.command.type==='useAbility' && catalog.abilities[intent.command.abilityId]?.kind==='iceStorm')
    return resolveIceStorm(state,input,catalog);
  if (intent.command.type==='useAbility' && catalog.abilities[intent.command.abilityId]?.kind==='solidFog')
    return resolveSolidFog(state,input,catalog);
  if (intent.command.type === 'useAbility' && catalog.abilities[intent.command.abilityId]?.kind === 'spikeGrowth')
    return resolveSpikeGrowth(state,input,catalog);
  if (intent.command.type==='useAbility' && catalog.abilities[intent.command.abilityId]?.kind==='cureLightWounds')
    return resolveCureLightWounds(state,input,catalog);
  if (intent.command.type === 'useAbility' && catalog.abilities[intent.command.abilityId]?.kind === 'barkskin')
    return resolveBarkskin(state,input,catalog);
  if (intent.command.type === 'useAbility' && catalog.abilities[intent.command.abilityId]?.kind === 'mageShield')
    return resolveMageShield(state, input, catalog);
  if (intent.command.type === 'useAbility' && catalog.abilities[intent.command.abilityId]?.kind === 'entangle')
    return resolveEntangle(state, input, catalog);
  if (intent.command.type === 'useAbility' && catalog.abilities[intent.command.abilityId]?.kind === 'trippingStrike')
    return resolveTrippingStrike(state,input,catalog);
  if (intent.command.type === 'useAbility' && catalog.abilities[intent.command.abilityId]?.kind === 'drivingBash')
    return resolveDrivingBash(state, input, catalog);
  if (intent.command.type === 'useAbility' && ['secondWind','taunt'].includes(catalog.abilities[intent.command.abilityId]?.kind))
    return resolveFighterAbility(state, input, catalog);
  if (intent.command.type === 'useAbility' && ['markTarget','pinningShot','frostSnare'].includes(catalog.abilities[intent.command.abilityId]?.kind))
    return resolveControlAbility(state, input, catalog);
  if (intent.command.type === 'useAbility' && ['weakeningHex','healGoblin'].includes(catalog.abilities[intent.command.abilityId]?.kind))
    return resolveSupportAbility(state, input, catalog);
  const preview = previewHostileAttack(state, input, catalog); if (!preview.ok) return preview;
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  let snapshot = checked.state;
  const { command, charge } = preview;
  const events: BattleEvent[] = [];
  if (charge) {
    // Stage the ordinary crossing (including any hazard rolls) inside this
    // command. A lethal crossing already charged the command and ended the turn.
    const moved = moveUnit(snapshot,charge.command,catalog);
    if (!moved.ok || !moved.state.units.find(u=>u.id===command.unitId)!.hp) return moved;
    snapshot = moved.state;
    events.push(...moved.events);
  }
  if ('damage' in preview) {
    if (preview.manyshot) return resolveManyshot(snapshot,preview);
    if (preview.rapidShot) return resolveRapidShot(snapshot,preview,preview.rapidShot.followUpBonus);
  }
  let first: ReturnType<typeof rollStrike>, followUp: ReturnType<typeof rollStrike> | undefined;
  // An exhausted damage or follow-up draw rejects the whole command, even
  // when its attack die has already been staged.
  try {
    first=rollStrike(snapshot,preview,snapshot.rng);
    const actor=first.hp===0 ? snapshot.units.find(unit=>unit.id===command.unitId) : undefined;
    if (actor && !command.hasteStrike && canCleave(catalog,actor,command.abilityId)) {
      // Preview the same weapon against the board after the first defeat, so
      // effects from the felled foe (for example Weakened) cannot still apply.
      // Leave the real state's action/RNG/events untouched until both rolls fit.
      const postDefeat = snapshot.units.map(unit => unit.id===preview.targetId
        ? clearDefeatedDefenses({...unit,...first.packet.health}) : unit);
      const betweenStrikes = { ...snapshot, units: clearDefeatedControlEffects(postDefeat,[]) };
      // Validated units are in ascending ID order. The new target supplies its
      // own AC/terrain/Mark.
      for (const target of betweenStrikes.units) {
        if (target.id===preview.targetId || target.side===actor.side || target.hp===0 ||
            manhattanDistance(actor.cell,target.cell)!==CLEAVE.range) continue;
        const next=previewValidatedAttack(betweenStrikes,{...command,target:{unitId:target.id}},catalog);
        if (!next.ok) continue;
        followUp=rollStrike(betweenStrikes,next,first.rng);
        break; // Even a second kill cannot chain.
      }
    }
  } catch { return { ok: false, reason: 'invalidState' }; }

  const grantsGuard = catalog.abilities[command.abilityId].kind === 'guardedAttack';
  let units = snapshot.units.map(u => clearDefeatedDefenses(u.id === command.unitId
    ? (grantsGuard ? grantGuard({ ...u, hasActed: true }) : { ...u, hasActed: true,
      ...(command.hasteStrike ? {hasMoved:true,haste:'active' as const}
        : command.abilityId==='ability:basic_attack' && u.haste==='active' && !u.hasMoved
          ? {haste:'strikeReady' as const} : {}),
      ...('scorchingRay' in preview ? {scorchingRayUsed:true as const} : {}) })
    : u.id===preview.targetId ? {...u,...first.packet.health} : u));
  events.push({ type: 'abilityUsed', unitId: command.unitId, abilityId: command.abilityId, target: command.target });
  for (const strike of followUp?[first,followUp]:[first]) {
    const {preview:{targetId,bonus,armorClass,markBonus,push,bonusBreakdown},roll,total,result,damage,hp,packet}=strike;
    events.push({ type:'attackRolled',unitId:command.unitId,targetId,natural:roll.value,bonus,total,armorClass,result,
      ...(bonusBreakdown ? { bonusBreakdown } : {}) });
    if (strike!==first) units=units.map(unit=>unit.id===targetId?clearDefeatedDefenses({...unit,...packet.health}):unit);
    if (markBonus) {
      events.push({ type:'markConsumed',unitId:targetId,sourceId:snapshot.units.find(unit=>unit.id===targetId)!.markedBy! });
      units=units.map(unit=>unit.id===targetId?removeMark(unit):unit);
    }
    appendDamage(events,strike.preview,packet);
    if (hp===0) events.push({type:'defeated',unitId:targetId});
    if (strike===first && followUp) {
      units=clearDefeatedTaunts(units,events);
      units=clearDefeatedControlEffects(units,events);
    }
    if (damage>0 && hp>0 && push?.ok) units=applyPush(units,events,targetId,push);
  }
  const outcome = !units.some(u => u.side === 'player' && u.hp > 0) ? 'playerLoss' : !units.some(u => u.side === 'enemy' && u.hp > 0) ? 'playerWin' : 'ongoing';
  if (grantsGuard) events.push({ type: 'guarded', unitId: command.unitId });
  const attacker = units.find(unit=>unit.id===command.unitId)!;
  if (outcome==='ongoing' && attacker.defId==='orc_berserker') {
    const updated=afterBerserkerStrike(attacker,snapshot.round,first.packet.damage,!!charge);
    if (charge) events.push({type:'recklessExposure',unitId:attacker.id});
    if (first.packet.damage>0 && updated.frenzyStacks)
      events.push({type:'bloodFrenzy',unitId:attacker.id,stacks:updated.frenzyStacks});
    units=units.map(unit=>unit===attacker?updated:unit);
  }
  units = clearDefeatedTaunts(units, events);
  units = clearDefeatedControlEffects(units, events);
  units = releaseTerminalScopedEffects(units,outcome);
  if (outcome !== 'ongoing') events.push({ type: 'battleEnded', outcome });
  return { ok: true, state: { ...snapshot, rng: (followUp??first).rng, units, outcome, commandCount: checked.state.commandCount + 1 }, events };
}

/** Simultaneous arrows share one roll; only the first packet can use critical damage. */
function resolveManyshot(snapshot: BattleState, preview: AttackPreview): CommandResult {
  let first: ReturnType<typeof rollStrike>;
  try { first=rollStrike(snapshot,preview,snapshot.rng); }
  catch { return {ok:false,reason:'invalidState'}; }
  const {command,targetId,bonus,armorClass,bonusBreakdown}=preview, {roll,total,result}=first;
  const events:BattleEvent[]=[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},
    {type:'attackRolled',unitId:command.unitId,targetId,natural:roll.value,bonus,total,armorClass,result,manyshot:true,
      ...(bonusBreakdown ? { bonusBreakdown } : {})},
  ];
  let target=snapshot.units.find(unit=>unit.id===targetId)!;
  if (preview.markBonus) {
    events.push({type:'markConsumed',unitId:targetId,sourceId:target.markedBy!});
    target=removeMark(target);
  }
  if (result!=='miss') {
    // Both arrows were released at the same target. The second packet does
    // not roll again, critical, retarget, or get cancelled by the first.
    target={...target,...first.packet.health};
    const second=absorbDamage(target,preview.damage);
    appendDamage(events,preview,first.packet);
    appendDamage(events,preview,second);
    target={...target,...second.health};
    if (target.hp===0) events.push({type:'defeated',unitId:targetId});
  }
  let units=snapshot.units.map(unit=>clearDefeatedDefenses(unit.id===command.unitId
    ? {...unit,hasActed:true} : unit.id===targetId?target:unit));
  units=clearDefeatedControlEffects(clearDefeatedTaunts(units,events),events);
  const outcome=units.some(unit=>unit.side==='enemy' && unit.hp>0)?'ongoing':'playerWin';
  units=releaseTerminalScopedEffects(units,outcome);
  if (outcome!=='ongoing') events.push({type:'battleEnded',outcome});
  return {ok:true,state:{...snapshot,units,outcome,rng:roll.rng,commandCount:snapshot.commandCount+1},events};
}

/** Reserve both rolls before spending anything; never redirect an unused second arrow. */
function resolveRapidShot(snapshot:BattleState, preview:AttackPreview, followUpBonus:number): CommandResult {
  let first:ReturnType<typeof rollDie>, second:ReturnType<typeof rollDie>;
  try { first=rollDie(snapshot.rng,D20_SIDES); second=rollDie(first.rng,D20_SIDES); }
  catch { return {ok:false,reason:'invalidState'}; }
  const {command,targetId,armorClass}=preview;
  const events:BattleEvent[]=[{type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target}];
  let target=snapshot.units.find(unit=>unit.id===targetId)!;
  for (const [index,roll] of [first,second].entries()) {
    if (target.hp===0) break;
    const bonus=index===0?preview.bonus:followUpBonus, total=roll.value+bonus;
    const result=attackResult(roll.value,total,armorClass);
    const firstBreakdown = preview.bonusBreakdown;
    const bonusBreakdown = index > 0 && preview.markBonus && firstBreakdown
      ? { ...firstBreakdown, modifiers: firstBreakdown.modifiers.filter(modifier => modifier.kind !== 'mark') }
      : firstBreakdown;
    events.push({type:'attackRolled',unitId:command.unitId,targetId,natural:roll.value,bonus,total,armorClass,result,
      ...(bonusBreakdown?.modifiers.length ? { bonusBreakdown } : {})});
    if (index===0 && preview.markBonus) {
      events.push({type:'markConsumed',unitId:targetId,sourceId:target.markedBy!});
      target=removeMark(target);
    }
    const damage=result==='critical'?preview.criticalDamage:result==='hit'?preview.damage:0;
    if (damage>0) {
      const packet=absorbDamage(target,damage);
      target={...target,...packet.health};
      appendDamage(events,preview,packet);
      if (target.hp===0) events.push({type:'defeated',unitId:targetId});
    }
  }
  let units=snapshot.units.map(unit=>clearDefeatedDefenses(unit.id===command.unitId
    ? {...unit,hasActed:true,hasMoved:true} : unit.id===target.id?target:unit));
  units=clearDefeatedControlEffects(clearDefeatedTaunts(units,events),events);
  const outcome=units.some(unit=>unit.side==='enemy' && unit.hp>0)?'ongoing':'playerWin';
  units=releaseTerminalScopedEffects(units,outcome);
  if (outcome!=='ongoing') events.push({type:'battleEnded',outcome});
  return {ok:true,state:{...snapshot,units,outcome,rng:second.rng,commandCount:snapshot.commandCount+1},events};
}

export type MagicMissilePreview = { readonly ok: true; readonly command: Extract<Command, { type: 'useAbility' }>;
  readonly targetIds: readonly number[]; readonly missileCount: number; readonly minDamage: 2; readonly maxDamage: 5;
  /** One-based assignments negated by an already active scoped Shield, if any. */
  readonly blockedMissiles?: readonly number[] };
/** Assign every missile before drawing damage. An automatic hit still requires a living creature and clear line of effect. */
export function previewMagicMissile(state: unknown, input: unknown, catalog: ContentCatalog): MagicMissilePreview | Rejection {
  const intent = previewCommand(state, input, catalog); if (!intent.ok) return intent;
  if (intent.command.type !== 'useAbility') return { ok: false, reason: 'malformedCommand' };
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  const snapshot = checked.state, command = intent.command;
  const actor = snapshot.units.find(u => u.id === command.unitId)!;
  if (actor.hasActed) return { ok: false, reason: 'alreadyActed' };
  if (!Object.hasOwn(catalog.abilities, command.abilityId)) return { ok: false, reason: 'unknownAbility' };
  const profile = catalog.abilities[command.abilityId];
  if (profile.kind !== 'magicMissile') return { ok: false, reason: 'wrongTargetKind' };
  if (!profile.owners.includes(actor.defId)) return { ok: false, reason: 'abilityNotOwned' };
  const missileCount = Math.min(MAGIC_MISSILE.maxMissiles, Math.floor((profile.casterLevel + 1) / 2));
  const targetIds = 'missileTargets' in command.target ? command.target.missileTargets :
    'unitId' in command.target ? Array<number>(missileCount).fill(command.target.unitId) : undefined;
  if (!targetIds) return { ok: false, reason: 'wrongTargetKind' };
  if (targetIds.length !== missileCount) return { ok: false, reason: 'wrongMissileCount' };
  const targets: UnitState[] = [];
  for (const id of targetIds) {
    const target = snapshot.units.find(u => u.id === id);
    if (!target) return { ok: false, reason: 'missingTarget' };
    if (target.hp === 0) return { ok: false, reason: 'targetDefeated' };
    const source = tauntSource(actor, snapshot.units);
    if (source && target.id !== source.id) return { ok: false, reason: 'tauntedTargetRequired' };
    const distance = manhattanDistance(actor.cell, target.cell);
    if (distance < profile.rangeMin || distance > profile.rangeMax)
      return { ok: false, reason: 'outOfRange' };
    if (battleLineOfSightBlocked(catalog,snapshot,actor.cell, target.cell)) return { ok: false, reason: 'blockedLos' };
    if (targets.some(other => manhattanDistance(other.cell, target.cell) > MAGIC_MISSILE.targetSpread))
      return { ok: false, reason: 'targetsTooFarApart' };
    targets.push(target);
  }
  const blockedMissiles = targets.flatMap((target,index)=>activeMageShield(target,catalog)?[index+1]:[]);
  return { ok: true, command, targetIds, missileCount, minDamage: 2, maxDamage: 5,
    ...(blockedMissiles.length ? {blockedMissiles} : {}) };
}
export function resolveMagicMissile(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview = previewMagicMissile(state, input, catalog); if (!preview.ok) return preview;
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  const snapshot = checked.state;
  let rng = snapshot.rng;
  const rolls: ReturnType<typeof rollDie>[] = [];
  // Reserve one die per assignment even when negated. Unblocked missile slots
  // and later commands retain the same seeded rolls, and overflow is atomic.
  try { for (let i = 0; i < preview.missileCount; i++) { const roll = rollDie(rng, MAGIC_MISSILE.damageDie); rolls.push(roll); rng = roll.rng; } }
  catch { return { ok: false, reason: 'invalidState' }; }
  let units = snapshot.units.map(u => clearDefeatedDefenses(u.id === preview.command.unitId ? { ...u, hasActed: true } : u));
  const events: BattleEvent[] = [{ type: 'abilityUsed', unitId: preview.command.unitId,
    abilityId: preview.command.abilityId, target: preview.command.target }];
  rolls.forEach((roll, i) => {
    const targetId = preview.targetIds[i], target = units.find(u => u.id === targetId)!;
    if (preview.blockedMissiles?.includes(i+1)) {
      events.push({type:'missileBlocked',unitId:preview.command.unitId,targetId,missile:i+1});
      return;
    }
    const damage = roll.value + MAGIC_MISSILE.damageBonus;
    events.push({ type: 'missileRolled', unitId: preview.command.unitId, targetId, missile: i + 1, natural: roll.value, damage });
    if (target.hp > 0) {
      const packet=absorbDamage(target,damage);
      units = units.map(u => u.id === targetId ? clearDefeatedDefenses({ ...u,...packet.health }) : u);
      appendDamage(events,{targetId},packet);
      if (packet.health.hp === 0) events.push({ type: 'defeated', unitId: targetId });
    }
  });
  units = clearDefeatedTaunts(units, events);
  units = clearDefeatedControlEffects(units, events);
  const outcome = !units.some(u => u.side === 'player' && u.hp > 0) ? 'playerLoss' :
    !units.some(u => u.side === 'enemy' && u.hp > 0) ? 'playerWin' : 'ongoing';
  units = releaseTerminalScopedEffects(units,outcome);
  if (outcome !== 'ongoing') events.push({ type: 'battleEnded', outcome });
  return { ok: true, state: { ...snapshot, units, rng, outcome, commandCount: snapshot.commandCount + 1 }, events };
}



export type FighterPreview = { readonly ok: true; readonly command: Extract<Command,{type:'useAbility'}>; readonly targetId: number } & (
  | { readonly kind: 'secondWind'; readonly healing: number; readonly hp: number }
  | { readonly kind: 'taunt'; readonly sourceId: number }
);
/** Both effects preflight fully without rolls; resolution adopts HP, action and use/status together. */
export function previewFighterAbility(state: unknown, input: unknown, catalog: ContentCatalog): FighterPreview | Rejection {
  const intent=previewCommand(state,input,catalog);if(!intent.ok)return intent;
  if(intent.command.type!=='useAbility')return {ok:false,reason:'malformedCommand'};
  const checked=readBattleState(state,catalog);if(!checked.ok)return checked;
  const snapshot=checked.state,command=intent.command,actor=snapshot.units.find(u=>u.id===command.unitId)!;
  if(actor.hasActed)return {ok:false,reason:'alreadyActed'};
  const profile=Object.hasOwn(catalog.abilities,command.abilityId)?catalog.abilities[command.abilityId]:undefined;
  if(!profile)return {ok:false,reason:'unknownAbility'};
  if(profile.kind!=='secondWind' && profile.kind!=='taunt')return {ok:false,reason:'wrongTargetKind'};
  if(!profile.owners.includes(actor.defId))return {ok:false,reason:'abilityNotOwned'};
  if(!('unitId' in command.target))return {ok:false,reason:'wrongTargetKind'};
  const targetId=command.target.unitId;
  const target=snapshot.units.find(u=>u.id===targetId);
  if(!target)return {ok:false,reason:'missingTarget'};
  if(target.hp===0)return {ok:false,reason:'targetDefeated'};
  if(profile.kind==='secondWind') {
    if(target.id!==actor.id)return {ok:false,reason:'selfTargetRequired'};
    if(actor.secondWindUsed)return {ok:false,reason:'useExhausted'};
    const maxHp=stats(catalog,actor).maxHp;
    if(actor.hp===maxHp)return {ok:false,reason:'fullHealth'};
    const healing=Math.min(maxHp-actor.hp,profile.healBase+stats(catalog,actor).power);
    return {ok:true,kind:'secondWind',command,targetId:target.id,healing,hp:actor.hp+healing};
  }
  if(target.side===actor.side)return {ok:false,reason:'sameSide'};
  if(manhattanDistance(actor.cell,target.cell)!==profile.rangeMax)return {ok:false,reason:'outOfRange'};
  if(battleLineOfSightBlocked(catalog,snapshot,actor.cell,target.cell))return {ok:false,reason:'blockedLos'};
  return {ok:true,kind:'taunt',command,targetId:target.id,sourceId:actor.id};
}
export type TotalDefensePreview = { readonly ok: true; readonly kind: 'totalDefense'; readonly dodgeBonus: 4;
  readonly command: Extract<Command, { type:'useAbility' }> };

/** A standard action, self only. The scoped profile cannot be supplied by command data. */
export function previewTotalDefense(state: unknown, input: unknown, catalog: ContentCatalog): TotalDefensePreview | Rejection {
  const intent = previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const { command } = intent;
  if (command.type !== 'useAbility') return { ok:false,reason:'malformedCommand' };
  const checked = readBattleState(state,catalog); if (!checked.ok) return checked;
  const actor = checked.state.units.find(unit=>unit.id===command.unitId)!;
  if (actor.hasActed) return { ok:false,reason:'alreadyActed' };
  const profile = scopedTotalDefenseProfile(catalog);
  if (!profile || command.abilityId !== profile.id) return { ok:false,reason:'unknownAbility' };
  if (actor.side !== 'player' || actor.defId !== 'fighter') return { ok:false,reason:'abilityNotOwned' };
  if (!('unitId' in command.target)) return { ok:false,reason:'wrongTargetKind' };
  if (command.target.unitId !== actor.id) return { ok:false,reason:'selfTargetRequired' };
  if (actor.guarded || actor.totalDefense) return { ok:false,reason:'invalidState' };
  return { ok:true,kind:'totalDefense',dodgeBonus:profile.dodgeBonus,command };
}

function resolveTotalDefense(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview = previewTotalDefense(state,input,catalog); if (!preview.ok) return preview;
  const checked = readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot = checked.state, { command } = preview;
  return { ok:true, state:{ ...snapshot, commandCount:snapshot.commandCount+1, units:snapshot.units.map(unit=>unit.id===command.unitId
    ? { ...unit, hasActed:true, totalDefense:true } : unit) }, events:[
    { type:'abilityUsed', unitId:command.unitId, abilityId:command.abilityId, target:command.target },
  ] };
}

function alliedTarget(snapshot:BattleState,caster:UnitState,command:AttackPreview['command'],
  profile:{rangeMin:number;rangeMax:number},catalog:ContentCatalog):UnitState|Rejection {
  if (!('unitId' in command.target)) return {ok:false,reason:'wrongTargetKind'};
  const {unitId}=command.target;
  const target=snapshot.units.find(unit=>unit.id===unitId);
  if (!target) return {ok:false,reason:'missingTarget'};
  if (target.hp===0) return {ok:false,reason:'targetDefeated'};
  if (target.side!==caster.side) return {ok:false,reason:'ineligibleAlly'};
  const distance=manhattanDistance(caster.cell,target.cell);
  if (distance<profile.rangeMin || distance>profile.rangeMax) return {ok:false,reason:'outOfRange'};
  if (battleLineOfSightBlocked(catalog,snapshot,caster.cell,target.cell)) return {ok:false,reason:'blockedLos'};
  return target;
}

type HastePreview = { readonly ok:true; readonly kind:'haste'; readonly command:AttackPreview['command']; readonly targetId:number };

export function previewHaste(state:unknown,input:unknown,catalog:ContentCatalog):HastePreview | Rejection {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'};
  const profile=scopedHasteProfile(catalog);
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'};
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, caster=snapshot.units.find(unit=>unit.id===command.unitId)!;
  if (caster.side!=='player' || caster.defId!=='mage') return {ok:false,reason:'abilityNotOwned'};
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'};
  if (caster.hasteCast) return {ok:false,reason:'useExhausted'};
  const target=alliedTarget(snapshot,caster,command,profile,catalog);
  if ('ok' in target) return target;
  return {ok:true,kind:'haste',command,targetId:target.id};
}

function resolveHaste(state:unknown,input:unknown,catalog:ContentCatalog):CommandResult {
  const preview=previewHaste(state,input,catalog); if (!preview.ok) return preview;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state,{command,targetId}=preview;
  const units=snapshot.units.map(unit=>unit.id===command.unitId
    ? {...unit,hasActed:true,hasteCast:{castRound:snapshot.round,targetId}} : unit);
  return {ok:true,state:{...snapshot,units,commandCount:snapshot.commandCount+1},events:[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},
  ]};
}

type BarkskinPreview = { readonly ok:true; readonly kind:'barkskin'; readonly command:AttackPreview['command'];
  readonly targetId:number; readonly naturalArmorBonus:2 };

/** One known Ranger action: personal/adjacent friendly target, no rolls. */
export function previewBarkskin(state: unknown, input: unknown, catalog: ContentCatalog): BarkskinPreview | Rejection {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'};
  const profile=scopedBarkskinProfile(catalog);
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'};
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, caster=snapshot.units.find(unit=>unit.id===command.unitId)!;
  if (caster.side!=='player' || caster.defId!=='ranger') return {ok:false,reason:'abilityNotOwned'};
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'};
  if (caster.barkskinCastRound!==undefined) return {ok:false,reason:'useExhausted'};
  const target=alliedTarget(snapshot,caster,command,profile,catalog);
  if ('ok' in target) return target;
  return {ok:true,kind:'barkskin',command,targetId:target.id,naturalArmorBonus:profile.naturalArmorBonus};
}

function resolveBarkskin(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview=previewBarkskin(state,input,catalog); if (!preview.ok) return preview;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state,{command,targetId,naturalArmorBonus}=preview,sourceId=command.unitId;
  const units=snapshot.units.map(unit=>unit.id===sourceId || unit.id===targetId ? {
    ...unit,...(unit.id===sourceId?{hasActed:true,barkskinCastRound:snapshot.round}:{}),
    ...(unit.id===targetId?{barkskinFrom:sourceId}:{}),
  } : unit);
  return {ok:true,state:{...snapshot,units,commandCount:snapshot.commandCount+1},events:[
    {type:'abilityUsed',unitId:sourceId,abilityId:command.abilityId,target:command.target},
    {type:'barkskinApplied',unitId:targetId,sourceId,naturalArmorBonus},
  ]};
}

type MageShieldPreview = { readonly ok:true; readonly kind:'mageShield'; readonly shieldBonus:4;
  readonly turns:2; readonly command:Extract<Command,{type:'useAbility'}> };
export function previewMageShield(state: unknown, input: unknown, catalog: ContentCatalog): MageShieldPreview | Rejection {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const { command }=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'};
  const profile=scopedMageShieldProfile(catalog);
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'};
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const caster=checked.state.units.find(unit=>unit.id===command.unitId)!;
  if (caster.side!=='player' || caster.defId!=='mage') return {ok:false,reason:'abilityNotOwned'};
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'};
  if (!('unitId' in command.target)) return {ok:false,reason:'wrongTargetKind'};
  if (command.target.unitId!==caster.id) return {ok:false,reason:'selfTargetRequired'};
  if (caster.mageShield) return {ok:false,reason:'useExhausted'};
  return {ok:true,kind:'mageShield',shieldBonus:profile.shieldBonus,turns:profile.turns,command};
}

function resolveMageShield(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview=previewMageShield(state,input,catalog); if (!preview.ok) return preview;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, {command,turns}=preview;
  return {ok:true,state:{...snapshot,commandCount:snapshot.commandCount+1,units:snapshot.units.map(unit=>unit.id===command.unitId
    ? {...unit,hasActed:true,mageShield:{castRound:snapshot.round,remaining:turns}} : unit)},events:[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},
  ]};
}

type FalseLifePreview = { readonly ok:true; readonly kind:'falseLife'; readonly die:10; readonly levelBonus:number;
  readonly command:Extract<Command,{type:'useAbility'}> };
function previewFalseLife(state: unknown, input: unknown, catalog: ContentCatalog): FalseLifePreview | Rejection {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'};
  const levelBonus=scopedFalseLifeBonus(catalog);
  if (levelBonus===undefined || command.abilityId!==FALSE_LIFE.id) return {ok:false,reason:'unknownAbility'};
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const caster=checked.state.units.find(unit=>unit.id===command.unitId)!;
  if (caster.side!=='player' || caster.defId!=='mage') return {ok:false,reason:'abilityNotOwned'};
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'};
  if (!('unitId' in command.target)) return {ok:false,reason:'wrongTargetKind'};
  if (command.target.unitId!==caster.id) return {ok:false,reason:'selfTargetRequired'};
  if (caster.falseLifeHp!==undefined) return {ok:false,reason:'useExhausted'};
  return {ok:true,kind:'falseLife',die:FALSE_LIFE.die,levelBonus,command};
}

function resolveFalseLife(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview=previewFalseLife(state,input,catalog); if (!preview.ok) return preview;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, {command,die,levelBonus}=preview;
  let roll:ReturnType<typeof rollDie>;
  try {roll=rollDie(snapshot.rng,die);} catch {return {ok:false,reason:'invalidState'};}
  const amount=roll.value+levelBonus;
  return {ok:true,state:{...snapshot,rng:roll.rng,commandCount:snapshot.commandCount+1,units:snapshot.units.map(unit=>unit.id===command.unitId
    ? {...unit,hasActed:true,falseLifeHp:amount} : unit)},events:[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},
    {type:'temporaryHpGained',unitId:command.unitId,amount,natural:roll.value,levelBonus},
  ]};
}

type DrivingBashPreview = { readonly ok:true; readonly kind:'drivingBash'; readonly command:AttackPreview['command'];
  readonly targetId:number; readonly attackerPower:number; readonly defenderPower:number;
  readonly push:Extract<ReturnType<typeof previewPush>,{ok:true}> };
const blockedDriveReason = {direction:'outOfRange',edge:'outOfBounds',terrain:'notWalkable',occupied:'occupied',elevation:'unsafePushElevation'} as const;

/** Prepare the whole non-damaging push; illegal geometry consumes no action or RNG. */
export function previewDrivingBash(state: unknown, input: unknown, catalog: ContentCatalog): DrivingBashPreview | Rejection {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'};
  const profile=scopedDrivingBashProfile(catalog);
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'};
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, actor=snapshot.units.find(unit=>unit.id===command.unitId)!;
  if (actor.side!=='player' || actor.defId!=='fighter') return {ok:false,reason:'abilityNotOwned'};
  if (actor.hasActed) return {ok:false,reason:'alreadyActed'};
  if (!('unitId' in command.target)) return {ok:false,reason:'wrongTargetKind'};
  const {unitId:targetId}=command.target;
  const target=snapshot.units.find(unit=>unit.id===targetId);
  if (!target) return {ok:false,reason:'missingTarget'};
  if (target.hp===0) return {ok:false,reason:'targetDefeated'};
  if (target.side===actor.side) return {ok:false,reason:'sameSide'};
  if (manhattanDistance(actor.cell,target.cell)!==profile.rangeMax) return {ok:false,reason:'outOfRange'};
  if (battleLineOfSightBlocked(catalog,snapshot,actor.cell,target.cell)) return {ok:false,reason:'blockedLos'};
  const push=previewPush(snapshot,actor,target,catalog);
  if (!push.ok) return {ok:false,reason:blockedDriveReason[push.reason]};
  return {ok:true,kind:'drivingBash',command,targetId:target.id,
    attackerPower:stats(catalog,actor).power,defenderPower:stats(catalog,target).power,push};
}

function resolveDrivingBash(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview=previewDrivingBash(state,input,catalog); if (!preview.ok) return preview;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, {command,targetId,attackerPower,defenderPower,push}=preview;
  let attack: ReturnType<typeof rollDie>, defense: ReturnType<typeof rollDie>;
  try { attack=rollDie(snapshot.rng,D20_SIDES); defense=rollDie(attack.rng,D20_SIDES); }
  catch { return {ok:false,reason:'invalidState'}; }
  const won=attack.value+attackerPower>defense.value+defenderPower; // Ties resist; no attack-roll criticals.
  const events:BattleEvent[]=[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},
    {type:'pushContested',unitId:command.unitId,targetId,attack:attack.value,defense:defense.value,attackerPower,defenderPower,won},
  ];
  let units=snapshot.units.map(unit=>unit.id===command.unitId?{...unit,hasActed:true}:unit);
  if (won) units=applyPush(units,events,targetId,push);
  const driven=units.find(unit=>unit.id===targetId)!;
  if (driven.hp>0) return {ok:true,state:{...snapshot,rng:defense.rng,commandCount:snapshot.commandCount+1,units},events};
  // A hazard on the driven-back tile can end the battle; settle defeat like every damage path.
  units=clearDefeatedTaunts(units,events);
  units=clearDefeatedControlEffects(units,events);
  const outcome=!units.some(unit=>unit.side==='player'&&unit.hp>0)?'playerLoss':!units.some(unit=>unit.side==='enemy'&&unit.hp>0)?'playerWin':'ongoing';
  units=releaseTerminalScopedEffects(units,outcome);
  if (outcome!=='ongoing') events.push({type:'battleEnded',outcome});
  return {ok:true,state:{...snapshot,rng:defense.rng,commandCount:snapshot.commandCount+1,units,outcome},events};
}

type TrippingStrikePreview = { readonly ok:true; readonly kind:'trippingStrike'; readonly command:AttackPreview['command'];
  readonly targetId:number; readonly attackerPower:number; readonly defenderModifier:number };

/** A hostile adjacent control check, not an attack roll or damage packet. */
export function previewTrippingStrike(state: unknown, input: unknown, catalog: ContentCatalog): TrippingStrikePreview | Rejection {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'};
  const profile=scopedTrippingStrikeProfile(catalog);
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'};
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, actor=snapshot.units.find(unit=>unit.id===command.unitId)!;
  if (actor.side!=='player' || actor.defId!=='fighter') return {ok:false,reason:'abilityNotOwned'};
  if (actor.hasActed) return {ok:false,reason:'alreadyActed'};
  if (!('unitId' in command.target)) return {ok:false,reason:'wrongTargetKind'};
  const {unitId:targetId}=command.target;
  const target=snapshot.units.find(unit=>unit.id===targetId);
  if (!target) return {ok:false,reason:'missingTarget'};
  if (target.hp===0) return {ok:false,reason:'targetDefeated'};
  if (target.side===actor.side) return {ok:false,reason:'sameSide'};
  if (manhattanDistance(actor.cell,target.cell)!==profile.rangeMax) return {ok:false,reason:'outOfRange'};
  if (battleLineOfSightBlocked(catalog,snapshot,actor.cell,target.cell)) return {ok:false,reason:'blockedLos'};
  if (trippingStrikeImmune(target,catalog)) return {ok:false,reason:'immune'};
  if (target.prone) return {ok:false,reason:'alreadyProne'};
  if (actor.trippingStrikeUsed) return {ok:false,reason:'useExhausted'};
  const defender=stats(catalog,target);
  return {ok:true,kind:'trippingStrike',command,targetId:target.id,attackerPower:stats(catalog,actor).power,
    defenderModifier:Math.max(defender.power,defender.dexterity)};
}

function resolveTrippingStrike(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview=previewTrippingStrike(state,input,catalog); if (!preview.ok) return preview;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, {command,targetId,attackerPower,defenderModifier}=preview;
  let attack: ReturnType<typeof rollDie>, defense: ReturnType<typeof rollDie>;
  try { attack=rollDie(snapshot.rng,D20_SIDES); defense=rollDie(attack.rng,D20_SIDES); }
  catch { return {ok:false,reason:'invalidState'}; }
  const won=attack.value+attackerPower>defense.value+defenderModifier;
  return {ok:true,state:{...snapshot,rng:defense.rng,commandCount:snapshot.commandCount+1,
    units:snapshot.units.map(unit=>unit.id===command.unitId?{...unit,hasActed:true,trippingStrikeUsed:true}
      : won && unit.id===targetId?{...unit,prone:{sourceId:command.unitId,castRound:snapshot.round}}:unit)},events:[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},
    {type:'tripContested',unitId:command.unitId,targetId,attack:attack.value,defense:defense.value,attackerPower,defenderModifier,won},
  ]};
}

/** Validate the exact wounded target before drawing a die or spending the action. */
export function previewCureLightWounds(state:unknown,input:unknown,catalog:ContentCatalog) {
  const intent=previewCommand(state,input,catalog);if(!intent.ok)return intent;
  const {command}=intent;
  if(command.type!=='useAbility')return {ok:false,reason:'malformedCommand'} as const;
  const profile=scopedCureLightWoundsProfile(catalog);
  if(!profile || command.abilityId!==profile.id)return {ok:false,reason:'unknownAbility'} as const;
  const checked=readBattleState(state,catalog);if(!checked.ok)return checked;
  const snapshot=checked.state,actor=snapshot.units.find(unit=>unit.id===command.unitId)!;
  if(actor.side!=='player' || actor.defId!=='ranger')return {ok:false,reason:'abilityNotOwned'} as const;
  if(actor.hasActed)return {ok:false,reason:'alreadyActed'} as const;
  if(actor.cureLightWoundsCastRound!==undefined)return {ok:false,reason:'useExhausted'} as const;
  if(!('unitId' in command.target))return {ok:false,reason:'wrongTargetKind'} as const;
  const {unitId:targetId}=command.target;
  const target=snapshot.units.find(unit=>unit.id===targetId);
  if(!target)return {ok:false,reason:'missingTarget'} as const;
  if(target.side!==actor.side)return {ok:false,reason:'ineligibleAlly'} as const;
  if(target.hp===0)return {ok:false,reason:'targetDefeated'} as const;
  if(manhattanDistance(actor.cell,target.cell)>profile.rangeMax)return {ok:false,reason:'outOfRange'} as const;
  if(battleLineOfSightBlocked(catalog,snapshot,actor.cell,target.cell))return {ok:false,reason:'blockedLos'} as const;
  const missing=stats(catalog,target).maxHp-target.hp;
  if(!missing)return {ok:false,reason:'fullHealth'} as const;
  return {ok:true,kind:'cureLightWounds',command,targetId:target.id,missing,die:profile.die,healBonus:profile.bonus,
    minimumHealing:Math.min(missing,1+profile.bonus),maximumHealing:Math.min(missing,profile.die+profile.bonus)} as const;
}

function resolveCureLightWounds(state:unknown,input:unknown,catalog:ContentCatalog):CommandResult {
  const preview=previewCureLightWounds(state,input,catalog);if(!preview.ok)return preview;
  const checked=readBattleState(state,catalog);if(!checked.ok)return checked;
  const snapshot=checked.state,{command,targetId,die,healBonus,missing}=preview;
  let roll:ReturnType<typeof rollDie>;
  try {roll=rollDie(snapshot.rng,die);} catch {return {ok:false,reason:'invalidState'};}
  const healing=Math.min(missing,roll.value+healBonus);
  const units=snapshot.units.map(unit=>{
    const target=unit.id===targetId?{...unit,hp:unit.hp+healing}:unit;
    return unit.id===command.unitId?{...target,hasActed:true,cureLightWoundsCastRound:snapshot.round}:target;
  });
  return {ok:true,state:{...snapshot,units,rng:roll.rng,commandCount:snapshot.commandCount+1},events:[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},
    {type:'healed',unitId:targetId,healing,hp:units.find(unit=>unit.id===targetId)!.hp},
  ]};
}

/** One terrain-clipped area for preview and resolution; no initiative or dice consumed here. */
export function previewFireball(state:unknown,input:unknown,catalog:ContentCatalog) {
  const intent=previewCommand(state,input,catalog); if(!intent.ok)return intent;
  const {command}=intent;
  if(command.type!=='useAbility')return {ok:false,reason:'malformedCommand'} as const;
  const profile=scopedFireballProfile(catalog);
  if(!profile || command.abilityId!==profile.id)return {ok:false,reason:'unknownAbility'} as const;
  const checked=readBattleState(state,catalog); if(!checked.ok)return checked;
  const snapshot=checked.state,caster=snapshot.units.find(u=>u.id===command.unitId)!;
  if(caster.side!=='player' || caster.defId!=='mage')return {ok:false,reason:'abilityNotOwned'} as const;
  if(caster.hasActed)return {ok:false,reason:'alreadyActed'} as const;
  if(caster.fireballCastRound!==undefined)return {ok:false,reason:'useExhausted'} as const;
  if(!('cell' in command.target))return {ok:false,reason:'wrongTargetKind'} as const;
  const {cell:center}=command.target,map=catalog.maps[snapshot.mapId];
  if(center.x>=map.width || center.y>=map.height)return {ok:false,reason:'outOfBounds'} as const;
  const range=manhattanDistance(caster.cell,center);
  if(range<profile.rangeMin || range>profile.rangeMax)return {ok:false,reason:'outOfRange'} as const;
  if(battleLineOfSightBlocked(catalog,snapshot,caster.cell,center))return {ok:false,reason:'blockedLos'} as const;
  const cells=fireballCells(map,catalog,center);
  if(!cells.length)return {ok:false,reason:'blockedBlastCenter'} as const;
  const {dc,damageDice,damageDie,damageType}=profile;
  const targets=snapshot.units.filter(unit=>unit.hp>0 && cells.some(cell=>manhattanDistance(cell,unit.cell)===0))
    .map(unit=>{
      const modifier=stats(catalog,unit).dexterity;
      return {unitId:unit.id,side:unit.side,defId:unit.defId,modifier,...saveFaceCounts(modifier,dc)};
    });
  return {ok:true,kind:'fireball',command,cells,targets,dc,damageDice,damageDie,damageType} as const;
}

function resolveFireball(state:unknown,input:unknown,catalog:ContentCatalog):CommandResult {
  const preview=previewFireball(state,input,catalog); if(!preview.ok)return preview;
  const checked=readBattleState(state,catalog); if(!checked.ok)return checked;
  const snapshot=checked.state, {command,cells,targets,dc,damageDice,damageDie,damageType}=preview, casterId=command.unitId;
  const events:BattleEvent[]=[{type:'abilityUsed',unitId:casterId,abilityId:command.abilityId,target:command.target}];
  const hits=new Map<number,ReturnType<typeof absorbDamage>>();
  let rng=snapshot.rng;
  try {
    const dice:number[]=[];
    for(let i=0;i<damageDice;i++){
      const roll=rollDie(rng,damageDie);rng=roll.rng;dice.push(roll.value);
    }
    const damage=dice.reduce((sum,value)=>sum+value,0);
    events.push({type:'fireballBurst',unitId:casterId,cells,dice,damage});
    // Stable validated IDs. Even a lethal caster packet cannot cancel the other targets.
    for(const {unitId,modifier} of targets){
      const roll=rollDie(rng,D20_SIDES);rng=roll.rng;
      const total=roll.value+modifier,saved=total>=dc;
      const target=snapshot.units.find(unit=>unit.id===unitId)!;
      const packet=absorbDamage(target,saved?Math.floor(damage/2):damage);
      hits.set(unitId,packet);
      events.push({type:'saveRolled',saveKind:'reflex',unitId,natural:roll.value,modifier,total,dc,saved});
      appendDamage(events,{targetId:unitId,damageType},packet);
      if(packet.health.hp===0)events.push({type:'defeated',unitId});
    }
  } catch {return {ok:false,reason:'invalidState'};}
  let units=snapshot.units.map(unit=>{
    const actor=unit.id===casterId?{...unit,hasActed:true,fireballCastRound:snapshot.round}:unit;
    const damage=hits.get(unit.id);
    return damage?clearDefeatedDefenses({...actor,...damage.health}):actor;
  });
  units=clearDefeatedControlEffects(clearDefeatedTaunts(units,events),events);
  const outcome=!units.some(unit=>unit.hp>0 && unit.side==='player')?'playerLoss':
    !units.some(unit=>unit.hp>0 && unit.side==='enemy')?'playerWin':'ongoing';
  const settled={...snapshot,units:releaseTerminalScopedEffects(units,outcome),rng,outcome,commandCount:snapshot.commandCount+1} as const;
  if(outcome!=='ongoing')return {ok:true,state:settled,events:[...events,{type:'battleEnded',outcome}]};
  if(units.find(unit=>unit.id===casterId)!.hp>0)return {ok:true,state:settled,events};
  const next=advanceBattleTurn(settled,casterId,settled.commandCount,catalog);
  return next.ok?{ok:true,state:next.state,events:[...events,...next.events]}:next;
}

function checkedDimensionDoor(state:unknown,input:unknown,catalog:ContentCatalog) {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent, profile=scopedDimensionDoorProfile(catalog);
  if (command.type!=='useAbility' || !('cell' in command.target)) return {ok:false,reason:'malformedCommand'} as const;
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'} as const;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, caster=snapshot.units.find(unit=>unit.id===command.unitId)!;
  const plan=planDimensionDoor(snapshot,catalog,caster.id,command.target.cell,caster.dimensionDoorCastRound!==undefined);
  return plan.ok ? {ok:true,snapshot,command,plan} as const : plan;
}

export function previewDimensionDoor(state:unknown,input:unknown,catalog:ContentCatalog) {
  const checked=checkedDimensionDoor(state,input,catalog); if (!checked.ok) return checked;
  const {command,plan,snapshot}=checked;
  const caster=snapshot.units.find(u=>u.id===command.unitId)!;
  const turnEndHazard=previewTurnEndHazard(caster,plan.to,catalog.maps[snapshot.mapId],catalog);
  return {...plan,kind:'dimensionDoor',command,...(turnEndHazard?{turnEndHazard}:{})} as const;
}

function resolveDimensionDoor(state:unknown,input:unknown,catalog:ContentCatalog):CommandResult {
  const checked=checkedDimensionDoor(state,input,catalog); if (!checked.ok) return checked;
  const {snapshot,command,plan}=checked, {casterId,from,to}=plan;
  const units=snapshot.units.map(unit=>unit.id===casterId
    ? {...unit,...plan.action,cell:to,dimensionDoorCastRound:snapshot.round}:unit);
  const next=advanceBattleTurn({...snapshot,units},casterId,snapshot.commandCount+1,catalog);
  if (!next.ok) return next;
  return {...next,events:[
    {type:'abilityUsed',unitId:casterId,abilityId:command.abilityId,target:command.target},
    {type:'dimensionDoorLanded',unitId:casterId,from,to},...next.events,
  ]};
}

function checkedConeOfCold(state:unknown,input:unknown,catalog:ContentCatalog) {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent, profile=scopedConeOfColdProfile(catalog);
  if (command.type!=='useAbility' || !('cell' in command.target)) return {ok:false,reason:'malformedCommand'} as const;
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'} as const;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, caster=snapshot.units.find(unit=>unit.id===command.unitId)!;
  const direction=coneFacing(caster.cell,command.target.cell);
  if (!direction) return {ok:false,reason:'outOfRange'} as const;
  const fog=activeSolidFogCells(snapshot,catalog);
  const plan=planConeOfCold(snapshot,catalog,caster,direction,caster.coneOfColdCastRound!==undefined,
    cell=>solidFogBlocksSight(caster.cell,cell,fog));
  return plan.ok ? {ok:true,snapshot,command,plan,direction} as const : plan;
}

export function previewConeOfCold(state:unknown,input:unknown,catalog:ContentCatalog) {
  const checked=checkedConeOfCold(state,input,catalog); if (!checked.ok) return checked;
  const {command,plan,direction}=checked, {dc,damageDice,damageDie,damageType}=CONE_OF_COLD_RULES;
  return {ok:true,kind:'coneOfCold',command,direction,cells:plan.cells,dc,damageDice,damageDie,damageType,
    targets:plan.targets.map(({target,modifier})=>({unitId:target.id,side:target.side,defId:target.defId,
      modifier,...saveFaceCounts(modifier,dc)}))} as const;
}

function resolveConeOfCold(state:unknown,input:unknown,catalog:ContentCatalog):CommandResult {
  const checked=checkedConeOfCold(state,input,catalog); if (!checked.ok) return checked;
  const {snapshot,command,plan}=checked, casterId=command.unitId;
  let burst:ReturnType<typeof rollConeOfCold>;
  try { burst=rollConeOfCold(plan,snapshot.rng); }
  catch { return {ok:false,reason:'invalidState'}; }
  const {dice,damage,damageType,hits,rng}=burst;
  const events:BattleEvent[]=[
    {type:'abilityUsed',unitId:casterId,abilityId:command.abilityId,target:command.target},
    {type:'coneOfColdBurst',unitId:casterId,cells:plan.cells,dice,damage},
  ];
  for (const {unitId,save,packet} of hits) {
    const {kind:saveKind,...result}=save;
    events.push({type:'saveRolled',saveKind,unitId,...result});
    appendDamage(events,{targetId:unitId,damageType},packet);
    if (packet.health.hp===0) events.push({type:'defeated',unitId});
  }
  const packets=new Map(hits.map(hit=>[hit.unitId,hit.packet]));
  let units=snapshot.units.map(unit=>{
    const actor=unit.id===casterId ? {...unit,...plan.action,coneOfColdCastRound:snapshot.round} : unit;
    const packet=packets.get(unit.id);
    return packet ? clearDefeatedDefenses({...actor,...packet.health}) : actor;
  });
  units=clearDefeatedControlEffects(clearDefeatedTaunts(units,events),events);
  const outcome=units.some(unit=>unit.hp>0 && unit.side==='enemy') ? 'ongoing' : 'playerWin';
  const settled={...snapshot,units:releaseTerminalScopedEffects(units,outcome),rng,outcome,commandCount:snapshot.commandCount+1} as const;
  return {ok:true,state:settled,events:outcome==='ongoing'?events:[...events,{type:'battleEnded',outcome}]};
}

function checkedIceStorm(state:unknown,input:unknown,catalog:ContentCatalog) {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'} as const;
  const profile=scopedIceStormProfile(catalog);
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'} as const;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, caster=snapshot.units.find(unit=>unit.id===command.unitId)!;
  if (caster.side!=='player' || caster.defId!=='mage') return {ok:false,reason:'abilityNotOwned'} as const;
  if (!('cell' in command.target)) return {ok:false,reason:'wrongTargetKind'} as const;
  const plan=planIceStorm(snapshot,catalog,caster,command.target.cell,caster.iceStorm);
  if (plan.ok && battleLineOfSightBlocked(catalog,snapshot,caster.cell,command.target.cell))
    return {ok:false,reason:'blockedLos'} as const;
  return plan.ok ? {ok:true,snapshot,command,plan} as const : plan;
}

export function previewIceStorm(state:unknown,input:unknown,catalog:ContentCatalog) {
  const checked=checkedIceStorm(state,input,catalog); if (!checked.ok) return checked;
  const {command,plan}=checked;
  return {ok:true,kind:'iceStorm',command,cells:plan.cells,
    targets:plan.targets.map(unit=>({unitId:unit.id,side:unit.side,defId:unit.defId}))} as const;
}

function resolveIceStorm(state:unknown,input:unknown,catalog:ContentCatalog):CommandResult {
  const checked=checkedIceStorm(state,input,catalog); if (!checked.ok) return checked;
  const {snapshot,command,plan}=checked, casterId=command.unitId;
  let burst:ReturnType<typeof rollIceStorm>;
  try { burst=rollIceStorm(plan,catalog,snapshot.rng); }
  catch { return {ok:false,reason:'invalidState'}; }
  const {dice,bludgeoning,cold,hits,rng}=burst;
  const events:BattleEvent[]=[
    {type:'abilityUsed',unitId:casterId,abilityId:command.abilityId,target:command.target},
    {type:'iceStormBurst',unitId:casterId,cells:plan.cells,dice,bludgeoning,cold},
  ];
  for (const {unitId,packet} of hits) {
    appendDamage(events,{targetId:unitId},packet);
    if (packet.health.hp===0) events.push({type:'defeated',unitId});
  }
  const packets=new Map(hits.map(hit=>[hit.unitId,hit.packet]));
  let units=snapshot.units.map(unit=>{
    const actor=unit.id===casterId ? {...unit,...plan.action,iceStorm:plan.cast} : unit;
    const packet=packets.get(unit.id);
    return packet ? clearDefeatedDefenses({...actor,...packet.health}) : actor;
  });
  units=clearDefeatedControlEffects(clearDefeatedTaunts(units,events),events);
  const outcome=!units.some(unit=>unit.hp>0 && unit.side==='player') ? 'playerLoss' :
    !units.some(unit=>unit.hp>0 && unit.side==='enemy') ? 'playerWin' : 'ongoing';
  const settled={...snapshot,units:releaseTerminalScopedEffects(units,outcome),rng,outcome,commandCount:snapshot.commandCount+1} as const;
  if (outcome!=='ongoing') return {ok:true,state:settled,events:[...events,{type:'battleEnded',outcome}]};
  if (units.find(unit=>unit.id===casterId)!.hp>0) return {ok:true,state:settled,events};
  const next=advanceBattleTurn(settled,casterId,settled.commandCount,catalog);
  return next.ok ? {ok:true,state:next.state,events:[...events,...next.events]} : next;
}

function checkedSolidFog(state:unknown,input:unknown,catalog:ContentCatalog) {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'} as const;
  const profile=scopedSolidFogProfile(catalog);
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'} as const;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, caster=snapshot.units.find(unit=>unit.id===command.unitId)!;
  if (caster.side!=='player' || caster.defId!=='mage') return {ok:false,reason:'abilityNotOwned'} as const;
  if (!('cell' in command.target)) return {ok:false,reason:'wrongTargetKind'} as const;
  const plan=planSolidFog(snapshot,catalog,caster,command.target.cell,caster.solidFog);
  if (plan.ok && battleLineOfSightBlocked(catalog,snapshot,caster.cell,command.target.cell))
    return {ok:false,reason:'blockedLos'} as const;
  return plan.ok ? {ok:true,snapshot,command,plan} as const : plan;
}

export function previewSolidFog(state:unknown,input:unknown,catalog:ContentCatalog) {
  const checked=checkedSolidFog(state,input,catalog); if (!checked.ok) return checked;
  return {ok:true,kind:'solidFog',command:checked.command,cells:checked.plan.cells} as const;
}

function resolveSolidFog(state:unknown,input:unknown,catalog:ContentCatalog):CommandResult {
  const checked=checkedSolidFog(state,input,catalog); if (!checked.ok) return checked;
  const {snapshot,command,plan}=checked;
  const units=snapshot.units.map(unit=>unit.id===command.unitId ? {...unit,...plan.action,solidFog:plan.cast} : unit);
  return {ok:true,state:{...snapshot,units,commandCount:snapshot.commandCount+1},events:[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},
    {type:'solidFogCast',unitId:command.unitId,cells:plan.cells},
  ]};
}

export function previewSpikeGrowth(state:unknown,input:unknown,catalog:ContentCatalog) {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'} as const;
  const profile=scopedSpikeGrowthProfile(catalog);
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'} as const;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, caster=snapshot.units.find(unit=>unit.id===command.unitId)!;
  if (caster.side!=='player' || caster.defId!=='ranger') return {ok:false,reason:'abilityNotOwned'} as const;
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'} as const;
  if (caster.spikeGrowth) return {ok:false,reason:'useExhausted'} as const;
  if (!('cell' in command.target)) return {ok:false,reason:'wrongTargetKind'} as const;
  const {cell:center}=command.target, map=catalog.maps[snapshot.mapId];
  if (center.x>=map.width || center.y>=map.height) return {ok:false,reason:'outOfBounds'} as const;
  const range=manhattanDistance(caster.cell,center);
  if (range<profile.rangeMin || range>profile.rangeMax) return {ok:false,reason:'outOfRange'} as const;
  if (battleLineOfSightBlocked(catalog,snapshot,caster.cell,center)) return {ok:false,reason:'blockedLos'} as const;
  const cells=spikeGrowthCells(map,catalog,center);
  return cells.length ? {ok:true,kind:'spikeGrowth',command,center,cells,die:profile.die,dc:profile.dc,duration:profile.duration} as const
    : {ok:false,reason:'noVegetation'} as const;
}

function resolveSpikeGrowth(state:unknown,input:unknown,catalog:ContentCatalog):CommandResult {
  const preview=previewSpikeGrowth(state,input,catalog); if (!preview.ok) return preview;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, {command,center,cells}=preview;
  return {ok:true,state:{...snapshot,commandCount:snapshot.commandCount+1,units:snapshot.units.map(unit=>
    unit.id===command.unitId?{...unit,hasActed:true,spikeGrowth:{center,castRound:snapshot.round}}:unit)},events:[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},
    {type:'spikeGrowthCast',unitId:command.unitId,cells},
  ]};
}

type EntanglePreview = { readonly ok:true; readonly kind:'entangle'; readonly command:AttackPreview['command'];
  readonly cells:readonly CellPosition[]; readonly dc:number; readonly targets:readonly {
    readonly unitId:number; readonly defId:UnitState['defId']; readonly side:UnitState['side'];
    readonly modifier:number; readonly savedFaces:number; readonly failedSaveFaces:number;
  }[] };

/** Legal foliage and affected occupants at this checkpoint; no dice or mutation. */
export function previewEntangle(state: unknown, input: unknown, catalog: ContentCatalog): EntanglePreview | Rejection {
  const intent=previewCommand(state,input,catalog); if (!intent.ok) return intent;
  const {command}=intent;
  if (command.type!=='useAbility') return {ok:false,reason:'malformedCommand'};
  const profile=scopedEntangleProfile(catalog);
  if (!profile || command.abilityId!==profile.id) return {ok:false,reason:'unknownAbility'};
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, caster=snapshot.units.find(unit=>unit.id===command.unitId)!;
  if (caster.side!=='player' || caster.defId!=='ranger') return {ok:false,reason:'abilityNotOwned'};
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'};
  if (caster.entangleUsed) return {ok:false,reason:'useExhausted'};
  if (!('cell' in command.target)) return {ok:false,reason:'wrongTargetKind'};
  const {cell}=command.target, map=catalog.maps[snapshot.mapId];
  const center=map.cells.find(tile=>tile.x===cell.x && tile.y===cell.y);
  if (!center) return {ok:false,reason:'outOfBounds'};
  const range=manhattanDistance(caster.cell,cell);
  if (range<profile.rangeMin || range>profile.rangeMax) return {ok:false,reason:'outOfRange'};
  if (battleLineOfSightBlocked(catalog,snapshot,caster.cell,cell)) return {ok:false,reason:'blockedLos'};
  if (!isEntangleVegetation(center.terrainId)) return {ok:false,reason:'noVegetation'};
  const cells=entangleCells(map,cell), {dc}=profile;
  const targets=snapshot.units.filter(unit=>unit.hp>0 && cells.some(tile=>manhattanDistance(tile,unit.cell)===0))
    .map(unit=>{
      const modifier=stats(catalog,unit).dexterity;
      return {unitId:unit.id,defId:unit.defId,side:unit.side,modifier,...saveFaceCounts(modifier,dc)};
    });
  return targets.length ? {ok:true,kind:'entangle',command,cells,dc,targets} : {ok:false,reason:'noEntangleTargets'};
}

function resolveEntangle(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview=previewEntangle(state,input,catalog); if (!preview.ok) return preview;
  const checked=readBattleState(state,catalog); if (!checked.ok) return checked;
  const snapshot=checked.state, {command,dc,targets}=preview, sourceId=command.unitId;
  const affected=new Map<number,Entangled>();
  const events:BattleEvent[]=[{type:'abilityUsed',unitId:sourceId,abilityId:command.abilityId,target:command.target}];
  let rng=snapshot.rng;
  // Unit IDs are sorted by the shared reader. Stage every result before
  // changing action/use/status/board state, even if the final draw fails.
  try {
    for (const {unitId,modifier} of targets) {
      const roll=rollDie(rng,D20_SIDES), total=roll.value+modifier, saved=total>=dc;
      rng=roll.rng;
      const status:Entangled={sourceId,effect:saved?'slowed':'restrained'};
      affected.set(unitId,status);
      events.push({type:'saveRolled',saveKind:'reflex',unitId,natural:roll.value,modifier,total,dc,saved},
        {type:'entangled',unitId,...status});
    }
  } catch { return {ok:false,reason:'invalidState'}; }
  const units=snapshot.units.map((unit):UnitState=>{
    const entangled=affected.get(unit.id);
    return unit.id===sourceId ? {...unit,...(entangled?{entangled}:{}),hasActed:true,entangleUsed:true}
      : entangled ? {...unit,entangled} : unit;
  });
  return {ok:true,state:{...snapshot,units,rng,commandCount:snapshot.commandCount+1},events};
}

function previewScorchingRay(state: unknown,input: Command,catalog: ContentCatalog) {
  const preview=previewHostileAttack(state,input,catalog);
  if (!preview.ok) return preview;
  if (!('scorchingRay' in preview)) return {ok:false,reason:'wrongTargetKind'} as const;
  const {command,targetId,bonus,armorClass,markBonus,formationBonus,bonusBreakdown,scorchingRay}=preview;
  return {ok:true,kind:'scorchingRay',command,targetId,scorchingRay,roll:{bonus,armorClass,markBonus,formationBonus,bonusBreakdown}} as const;
}

export function previewAbility(state: unknown, input: Command, catalog: ContentCatalog) {
  const kind=input.type==='useAbility'?catalog.abilities[input.abilityId]?.kind:undefined;
  return kind==='magicMissile'?previewMagicMissile(state,input,catalog):
    kind==='scorchingRay'?previewScorchingRay(state,input,catalog):
    kind==='entangle'?previewEntangle(state,input,catalog):
    kind==='haste'?previewHaste(state,input,catalog):
    kind==='fireball'?previewFireball(state,input,catalog):
    kind==='dimensionDoor'?previewDimensionDoor(state,input,catalog):
    kind==='coneOfCold'?previewConeOfCold(state,input,catalog):
    kind==='iceStorm'?previewIceStorm(state,input,catalog):
    kind==='solidFog'?previewSolidFog(state,input,catalog):
    kind==='spikeGrowth'?previewSpikeGrowth(state,input,catalog):
    kind==='cureLightWounds'?previewCureLightWounds(state,input,catalog):
    kind==='barkskin'?previewBarkskin(state,input,catalog):
    kind==='drivingBash'?previewDrivingBash(state,input,catalog):
    kind==='trippingStrike'?previewTrippingStrike(state,input,catalog):
    kind==='mageShield'?previewMageShield(state,input,catalog):
    kind==='falseLife'?previewFalseLife(state,input,catalog):
    kind==='totalDefense'?previewTotalDefense(state,input,catalog):
    kind==='secondWind'||kind==='taunt'?previewFighterAbility(state,input,catalog):
    kind==='weakeningHex'||kind==='healGoblin'?previewSupportAbility(state,input,catalog):
    kind==='markTarget'||kind==='pinningShot'||kind==='frostSnare'?previewControlAbility(state,input,catalog):previewAttack(state,input,catalog);
}

export type SupportPreview = { readonly ok: true; readonly command: Extract<Command, {type:'useAbility'}>;
  readonly sourceId: number; readonly targetId: number } & (
  | { readonly kind: 'weakeningHex'; readonly modifier: number; readonly dc: number; readonly savedFaces: number; readonly failedSaveFaces: number }
  | { readonly kind: 'healGoblin'; readonly healing: number; readonly hp: number }
);
/** Saves have no automatic natural outcomes; equality succeeds. Shared with result presentation. */
export function saveFaceCounts(modifier: number, dc: number) {
  const savedFaces = Math.max(0, Math.min(D20_SIDES, D20_SIDES + 1 + modifier - dc));
  return { savedFaces, failedSaveFaces: D20_SIDES - savedFaces };
}
/** Complete legal preflight; every candidate reads the same projected stats without drawing dice. */
export function previewSupportAbility(state: unknown, input: unknown, catalog: ContentCatalog): SupportPreview | Rejection {
  const intent = previewCommand(state, input, catalog); if (!intent.ok) return intent;
  if (intent.command.type !== 'useAbility') return { ok: false, reason: 'malformedCommand' };
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  const snapshot = checked.state, command = intent.command, actor = snapshot.units.find(u => u.id === command.unitId)!;
  if (actor.hasActed) return { ok: false, reason: 'alreadyActed' };
  const profile = Object.hasOwn(catalog.abilities, command.abilityId) ? catalog.abilities[command.abilityId] : undefined;
  if (!profile) return { ok: false, reason: 'unknownAbility' };
  if (profile.kind !== 'weakeningHex' && profile.kind !== 'healGoblin') return { ok: false, reason: 'wrongTargetKind' };
  if (!profile.owners.includes(actor.defId)) return { ok: false, reason: 'abilityNotOwned' };
  if (!('unitId' in command.target)) return { ok: false, reason: 'wrongTargetKind' };
  const targetId = command.target.unitId;
  const target = snapshot.units.find(u => u.id === targetId);
  if (!target) return { ok: false, reason: 'missingTarget' };
  if (target.hp === 0) return { ok: false, reason: 'targetDefeated' };
  if (profile.kind === 'healGoblin') {
    if (actor.healGoblinRemaining === 0) return { ok: false, reason: 'useExhausted' };
    if (target.side !== actor.side || target.side !== 'enemy' || !HEAL_GOBLIN_IDS.some(id => id === target.defId))
      return { ok: false, reason: 'ineligibleAlly' };
    if (target.hp === stats(catalog, target).maxHp) return { ok: false, reason: 'fullHealth' };
  } else {
    if (target.side === actor.side) return { ok: false, reason: 'sameSide' };
    const source = tauntSource(actor, snapshot.units);
    if (source && target.id !== source.id) return { ok: false, reason: 'tauntedTargetRequired' };
    if (weakenedImmune(target, catalog)) return { ok: false, reason: 'immune' };
  }
  const distance = manhattanDistance(actor.cell, target.cell);
  if (distance < profile.rangeMin || distance > profile.rangeMax) return { ok: false, reason: 'outOfRange' };
  if (battleLineOfSightBlocked(catalog,snapshot,actor.cell, target.cell)) return { ok: false, reason: 'blockedLos' };
  const base = { ok: true as const, command, sourceId: actor.id, targetId: target.id };
  if (profile.kind === 'healGoblin') {
    const healing = Math.min(profile.healAmount, stats(catalog, target).maxHp - target.hp);
    return { ...base, kind: 'healGoblin', healing, hp: target.hp + healing };
  }
  const modifier = stats(catalog, target).will, dc = 10 + stats(catalog, actor).power;
  return { ...base, kind: 'weakeningHex', modifier, dc, ...saveFaceCounts(modifier, dc) };
}
function resolveSupportAbility(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview = previewSupportAbility(state, input, catalog); if (!preview.ok) return preview;
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  const snapshot = checked.state;
  let rng = snapshot.rng, saved = false;
  const events: BattleEvent[] = [{ type: 'abilityUsed', unitId: preview.sourceId,
    abilityId: preview.command.abilityId, target: preview.command.target }];
  if (preview.kind === 'weakeningHex') {
    let roll: ReturnType<typeof rollDie>;
    try { roll = rollDie(rng, D20_SIDES); } catch { return { ok: false, reason: 'invalidState' }; }
    rng = roll.rng;
    const total = roll.value + preview.modifier;
    saved = total >= preview.dc;
    events.push({ type: 'saveRolled', unitId: preview.targetId, natural: roll.value,
      modifier: preview.modifier, total, dc: preview.dc, saved });
    if (!saved) events.push({ type: 'weakened', unitId: preview.targetId, sourceId: preview.sourceId });
  } else events.push({ type: 'healed', unitId: preview.targetId, healing: preview.healing, hp: preview.hp });
  const units = snapshot.units.map((unit): UnitState => {
    if (unit.id === preview.sourceId) {
      const remaining = unit.healGoblinRemaining;
      if (preview.kind === 'healGoblin' && remaining !== undefined)
        return { ...unit, hasActed: true, healGoblinRemaining: remaining - 1 };
      return { ...unit, hasActed: true };
    }
    if (unit.id !== preview.targetId) return unit;
    if (preview.kind === 'healGoblin') return { ...unit, hp: preview.hp };
    return saved ? unit : { ...unit, weakenedBy: preview.sourceId };
  });
  return { ok: true, state: { ...snapshot, units, rng, commandCount: snapshot.commandCount + 1 }, events };
}
export type ControlPreview = { readonly ok: true; readonly command: Extract<Command,{type:'useAbility'}>;
  readonly targetId: number; readonly sourceId: number; readonly kind: 'markTarget' | 'pinningShot' | 'frostSnare' };
/** Effect-only controls share hostile targeting, with no damage or die roll. */
export function previewControlAbility(state: unknown, input: unknown, catalog: ContentCatalog): ControlPreview | Rejection {
  const intent = previewCommand(state, input, catalog); if (!intent.ok) return intent;
  if (intent.command.type !== 'useAbility') return { ok: false, reason: 'malformedCommand' };
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  const snapshot = checked.state, command = intent.command, actor = snapshot.units.find(u => u.id === command.unitId)!;
  if (actor.hasActed) return { ok: false, reason: 'alreadyActed' };
  const profile = Object.hasOwn(catalog.abilities, command.abilityId) ? catalog.abilities[command.abilityId] : undefined;
  if (!profile) return { ok: false, reason: 'unknownAbility' };
  if (profile.kind !== 'markTarget' && profile.kind !== 'pinningShot' && profile.kind !== 'frostSnare') return { ok: false, reason: 'wrongTargetKind' };
  if (!profile.owners.includes(actor.defId)) return { ok: false, reason: 'abilityNotOwned' };
  if (!('unitId' in command.target)) return { ok: false, reason: 'wrongTargetKind' };
  const targetId = command.target.unitId;
  const target = snapshot.units.find(u => u.id === targetId);
  if (!target) return { ok: false, reason: 'missingTarget' };
  if (target.hp === 0) return { ok: false, reason: 'targetDefeated' };
  if (target.side === actor.side) return { ok: false, reason: 'sameSide' };
  const distance = manhattanDistance(actor.cell, target.cell);
  if (distance < profile.rangeMin || distance > profile.rangeMax) return { ok: false, reason: 'outOfRange' };
  if (battleLineOfSightBlocked(catalog,snapshot,actor.cell, target.cell)) return { ok: false, reason: 'blockedLos' };
  if (profile.kind !== 'markTarget' && target.movementBlock !== undefined) return { ok: false, reason: 'alreadyImmobilized' };
  return { ok: true, command, targetId: target.id, sourceId: actor.id, kind: profile.kind };
}
function resolveControlAbility(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview = previewControlAbility(state, input, catalog); if (!preview.ok) return preview;
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  const abilityId = preview.kind === 'pinningShot' ? 'ability:pinning_shot' : 'ability:frost_snare';
  const units = checked.state.units.map((u): UnitState => u.id === preview.command.unitId ? { ...u, hasActed: true } :
    u.id === preview.targetId ? preview.kind === 'markTarget' ? { ...u, markedBy: preview.sourceId } :
      { ...u, movementBlock: { sourceId: preview.sourceId, abilityId } } : u);
  return { ok: true, state: { ...checked.state, units, commandCount: checked.state.commandCount + 1 }, events: [
    { type: 'abilityUsed', unitId: preview.command.unitId, abilityId: preview.command.abilityId, target: preview.command.target },
    preview.kind === 'markTarget' ? { type: 'marked', unitId: preview.targetId, sourceId: preview.sourceId } :
      { type: 'movementBlocked', unitId: preview.targetId, sourceId: preview.sourceId, abilityId },
  ] };
}
function resolveFighterAbility(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const preview=previewFighterAbility(state,input,catalog);if(!preview.ok)return preview;
  const checked=readBattleState(state,catalog);if(!checked.ok)return checked;
  const snapshot=checked.state,command=preview.command;
  const units=snapshot.units.map(u=>{
    if(preview.kind==='secondWind' && u.id===command.unitId)return {...u,hp:preview.hp,hasActed:true,secondWindUsed:true as const};
    if(u.id===command.unitId)return {...u,hasActed:true};
    return preview.kind==='taunt' && u.id===preview.targetId?{...u,tauntedBy:preview.sourceId}:u;
  });
  const event:BattleEvent=preview.kind==='secondWind'?{type:'healed',unitId:command.unitId,healing:preview.healing,hp:preview.hp}:
    {type:'taunted',unitId:preview.targetId,sourceId:preview.sourceId};
  return {ok:true,state:{...snapshot,units,commandCount:snapshot.commandCount+1},events:[
    {type:'abilityUsed',unitId:command.unitId,abilityId:command.abilityId,target:command.target},event]};
}
