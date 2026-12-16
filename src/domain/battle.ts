import { L10_PLAYTEST_BATTLE_SCOPE, ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import { DIMENSION_DOOR, scopedDimensionDoorProfile } from './dimensionDoor.ts';
import { CONE_OF_COLD, scopedConeOfColdProfile } from './coneOfCold.ts';
import { hasUnissuedFarShot, scopedFarShotHighShot } from './farShot.ts';
import { CURE_LIGHT_WOUNDS, scopedCureLightWoundsProfile } from './cureLightWounds.ts';
import { ownsSpringAttackCatalog } from './springAttackScope.ts';
import { ownsImprovedCriticalCatalog } from './improvedCritical.ts';
import { HASTE, hasteInEffect, scopedHasteProfile } from './haste.ts';
import { SOLID_FOG, scopedSolidFogProfile, solidFogCells } from './solidFog.ts';
import { ICE_STORM, iceStormCells, scopedIceStormProfile } from './iceStorm.ts';
import { FIREBALL, scopedFireballProfile } from './fireball.ts';
import { SPIKE_GROWTH, scopedSpikeGrowthProfile, spikeGrowthCells } from './spikeGrowth.ts';
import { BARKSKIN, scopedBarkskinProfile } from './barkskin.ts';
import { CONTENT_BOUNDS, ENEMY_IDS, HERO_IDS } from '../content/constants.ts';
import type { ContentCatalog } from '../content/types.ts';
import { RNG_VERSION, RNG_WARMUP_DRAWS, RULES_VERSION, RULE_BOUNDS, STATE_FORMAT_VERSION, BASE_REPLAY_FORMAT_VERSION, REPLAY_FORMAT_VERSION, DRAUGHT_REPLAY_FORMAT_VERSION, HEAL_GOBLIN_CAST_LIMIT, UINT32_RANGE } from './constants.ts';
import { isIntegerIn, isRngState } from './rng.ts';
import type { BattleState, Command, CommandPreview, Replay, UnitState, Versions } from './types.ts';
import { hashJson, rulesContent } from './contentIdentity.ts';
import { movementBlockSource, weakenedImmune, weakenedSource } from './effects.ts';
import { isDraughtLedger } from './draughts.ts';
import { FALSE_LIFE, scopedFalseLifeBonus } from './falseLife.ts';
import { MAGE_SHIELD, mageShieldRemaining, scopedMageShieldProfile } from './mageShield.ts';
import { ownsCleaveCatalog } from './cleave.ts';
import { DRIVING_BASH, scopedDrivingBashProfile } from './drivingBash.ts';
import { MANYSHOT, scopedManyshotProfile } from './manyshot.ts';
import { ENTANGLE, entangleSource, scopedEntangleProfile } from './entangle.ts';
import { ownsScopedPointBlankShot } from './pointBlankShot.ts';
import { ownsScopedRapidShot, RAPID_SHOT } from './rapidShot.ts';
import { scopedTotalDefenseProfile } from './totalDefense.ts';
import { SCORCHING_RAY, scopedScorchingRayProfile } from './scorchingRay.ts';
import { TRIPPING_STRIKE, scopedTrippingStrikeProfile, trippingStrikeImmune } from './trippingStrike.ts';
import { ownsWeaponSpecializationCatalog } from './weaponSpecialization.ts';

import { hasShape as shape, isDenseArray } from './validation.ts';
function cell(v: unknown): v is { x: number; y: number } {
  return shape(v, ['x','y']) && isIntegerIn(v.x, CONTENT_BOUNDS.coordinate) && isIntegerIn(v.y, CONTENT_BOUNDS.coordinate);
}
const unitId = (v: unknown): v is number => isIntegerIn(v, CONTENT_BOUNDS.spawnId);
const prefixedId = (v: unknown, prefix: string): v is string => typeof v === 'string' && new RegExp(`^${prefix}:[a-z][a-z0-9]*(?:_[a-z0-9]+)*$`).test(v);
const hashed = new WeakMap<ContentCatalog, string>();
/**
 * Hash an already validated catalog; this is not the content validator owned by #28. Every snapshot check needs it, so each
 * catalog object is hashed once. Catalogs are immutable: to change content, build a new catalog. Art is not hashed.
 */
export function contentVersion(catalog: ContentCatalog): string {
  let version = hashed.get(catalog);
  if (version === undefined) { version = hashJson(rulesContent(catalog)); hashed.set(catalog, version); }
  return version;
}
function versions(v: unknown, content: string): v is Versions {
  return shape(v, ['rules','rng','content']) && v.rules === RULES_VERSION && v.rng === RNG_VERSION && v.content === content;
}
function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
export type StateRead = { readonly ok: true; readonly state: BattleState } | { readonly ok: false; readonly reason: 'invalidState' };
export function hasHealGoblinCap(units: readonly UnitState[]): boolean {
  return units.some(unit => unit.healGoblinRemaining !== undefined);
}
/** Untrusted snapshot validation, using only runtime-relevant references in a trusted catalog. */
export function readBattleState(input: unknown, catalog: ContentCatalog): StateRead {
  const bad = { ok: false, reason: 'invalidState' } as const;
  const proofScope=(catalog as ContentCatalog & {readonly classFeatBattle?:{readonly version?:unknown}}).classFeatBattle;
  if ((Object.hasOwn(catalog,'classFeatL10Playtest') || proofScope?.version===L10_PLAYTEST_BATTLE_SCOPE) &&
      !ownsL10PlaytestCatalog(catalog)) return bad;
  // A passive cannot silently disappear when a copied scope has the same hash.
  if (Object.hasOwn(catalog,'classFeatPassive') && !ownsScopedPointBlankShot(catalog)) return bad;
  if (Object.hasOwn(catalog,'classFeatCleave') && !ownsCleaveCatalog(catalog)) return bad;
  if (Object.hasOwn(catalog,'classFeatWeaponSpecialization') && !ownsWeaponSpecializationCatalog(catalog)) return bad;
  const springAttack=ownsSpringAttackCatalog(catalog);
  if (Object.hasOwn(catalog,'classFeatSpringAttack') && !springAttack) return bad;
  const improvedCritical=Object.hasOwn(catalog,'classFeatImprovedCritical');
  if (improvedCritical && !ownsImprovedCriticalCatalog(catalog)) return bad;
  if (catalog.abilities[DRIVING_BASH.id]?.kind==='drivingBash' && !scopedDrivingBashProfile(catalog)) return bad;
  if (catalog.abilities[MANYSHOT.id]?.kind === 'manyshot' && !scopedManyshotProfile(catalog)) return bad;
  if (catalog.abilities[RAPID_SHOT.id]?.kind === 'rapidShot' && !ownsScopedRapidShot(catalog)) return bad;
  const trip = scopedTrippingStrikeProfile(catalog);
  if (!trip && (Object.hasOwn(catalog,'classFeatTrippingStrike') || catalog.abilities[TRIPPING_STRIKE.id]?.kind==='trippingStrike')) return bad;
  const entangle = scopedEntangleProfile(catalog);
  if (catalog.abilities[ENTANGLE.id]?.kind==='entangle' && !entangle) return bad;
  const farShot=scopedFarShotHighShot(catalog);
  if (hasUnissuedFarShot(catalog)) return bad;
  const cure=scopedCureLightWoundsProfile(catalog);
  if (!cure && (Object.hasOwn(catalog,'classFeatCureLightWounds') || Object.hasOwn(catalog.abilities,CURE_LIGHT_WOUNDS.id))) return bad;
  const barkskin = scopedBarkskinProfile(catalog);
  if (!barkskin && (Object.hasOwn(catalog,'classFeatBarkskin') || catalog.abilities[BARKSKIN.id]?.kind==='barkskin')) return bad;
  const spikes=scopedSpikeGrowthProfile(catalog);
  if (!spikes && (Object.hasOwn(catalog,'classFeatSpikeGrowth') || catalog.abilities[SPIKE_GROWTH.id]?.kind==='spikeGrowth')) return bad;
  const haste=scopedHasteProfile(catalog);
  if (!haste && (Object.hasOwn(catalog,'classFeatHaste') || catalog.abilities[HASTE.id]?.kind==='haste')) return bad;
  const solidFog=scopedSolidFogProfile(catalog);
  if (!solidFog && (Object.hasOwn(catalog,'classFeatSolidFogWitness') || Object.hasOwn(catalog.abilities,SOLID_FOG.id))) return bad;
  const door=scopedDimensionDoorProfile(catalog);
  if (!door && (Object.hasOwn(catalog,'classFeatDimensionDoor') || Object.hasOwn(catalog.abilities,DIMENSION_DOOR.id))) return bad;
  const cone=scopedConeOfColdProfile(catalog);
  if (!cone && (Object.hasOwn(catalog,'classFeatConeOfCold') || Object.hasOwn(catalog.abilities,CONE_OF_COLD.id))) return bad;
  const iceStorm=scopedIceStormProfile(catalog);
  if (!iceStorm && (Object.hasOwn(catalog,'classFeatIceStormWitness') ||
      Object.hasOwn(catalog.abilities,ICE_STORM.id))) return bad;
  const fireball=scopedFireballProfile(catalog);
  if(!fireball && (Object.hasOwn(catalog,'classFeatFireball') || catalog.abilities[FIREBALL.id]?.kind==='fireball')) return bad;
  const shieldProfile = scopedMageShieldProfile(catalog);
  if (catalog.abilities[MAGE_SHIELD.id]?.kind==='mageShield' && !shieldProfile) return bad;
  const scorchingRay = scopedScorchingRayProfile(catalog);
  if (catalog.abilities[SCORCHING_RAY.id]?.kind==='scorchingRay' && !scorchingRay) return bad;
  const falseLifeBonus=scopedFalseLifeBonus(catalog);
  if (catalog.abilities[FALSE_LIFE.id]?.kind==='falseLife' && falseLifeBonus===undefined) return bad;
  if (Object.hasOwn(catalog,'classFeatMageL4') && !scorchingRay && falseLifeBonus===undefined) return bad;
  const keys = ['format','versions','seed','rng','mapId','units','initiative','activeIndex','round','outcome','commandCount'];
  if (input !== null && typeof input === 'object' && Object.hasOwn(input, 'draughts')) keys.push('draughts');
  if (!shape(input, keys) ||
    input.format !== STATE_FORMAT_VERSION || !versions(input.versions, contentVersion(catalog)) ||
    !isIntegerIn(input.seed, RULE_BOUNDS.uint32) || !isRngState(input.rng) ||
    input.rng.words[3] !== (input.rng.cursor % UINT32_RANGE + RNG_WARMUP_DRAWS + 1) % UINT32_RANGE ||
    !prefixedId(input.mapId, 'map') || !Object.hasOwn(catalog.maps, input.mapId) ||
    !isDenseArray(input.units, CONTENT_BOUNDS.spawnId.max) || input.units.length < 1 ||
    !isDenseArray(input.initiative, CONTENT_BOUNDS.spawnId.max) || input.initiative.length !== input.units.length ||
    !isIntegerIn(input.activeIndex, { min: 0, max: input.units.length - 1 }) ||
    !isIntegerIn(input.round, RULE_BOUNDS.round) || !isIntegerIn(input.commandCount, RULE_BOUNDS.commandCount) ||
    !['ongoing','playerWin','playerLoss'].includes(input.outcome as string)) return bad;
  const map = catalog.maps[input.mapId as keyof typeof catalog.maps];
  if ((haste || fireball || iceStorm || cone || door || solidFog || shieldProfile || scorchingRay || falseLifeBonus!==undefined) && map.spawns.filter(spawn=>spawn.side==='heroes' && spawn.unitId==='mage').length > 1) return bad;
  if ((trip || improvedCritical || springAttack) && map.spawns.filter(spawn=>spawn.side==='heroes' && spawn.unitId==='fighter').length > 1) return bad;
  if ((entangle || barkskin || spikes || cure || farShot) && map.spawns.filter(spawn=>spawn.side==='heroes' && spawn.unitId==='ranger').length > 1) return bad;
  if (input.units.length !== map.spawns.length) return bad;
  const ids = new Set<number>(); const occupied = new Set<string>();
  let previous = 0;
  const units: UnitState[] = [];
  for (const u of input.units) {
    const unitKeys = ['id','defId','side','cell','hp','hasMoved','hasActed'];
    if (u !== null && typeof u === 'object' && Object.hasOwn(u, 'guarded')) unitKeys.push('guarded');
    if (u !== null && typeof u === 'object' && Object.hasOwn(u, 'secondWindUsed')) unitKeys.push('secondWindUsed');
    if (u !== null && typeof u === 'object' && Object.hasOwn(u, 'tauntedBy')) unitKeys.push('tauntedBy');
    for (const field of ['frenzyStacks','frenzyRound','recklessExposure','markedBy','movementBlock','weakenedBy','healGoblinRemaining','totalDefense','mageShield','entangled','entangleUsed','scorchingRayUsed','hasteCast','haste','fireballCastRound','coneOfColdCastRound','dimensionDoorCastRound','iceStorm','solidFog','falseLifeHp','trippingStrikeUsed','springAttackUsed','prone','barkskinCastRound','barkskinFrom','cureLightWoundsCastRound','spikeGrowth','spikeSlowRound']) if (u !== null && typeof u === 'object' && Object.hasOwn(u, field)) unitKeys.push(field);
    if (!shape(u, unitKeys) || (Object.hasOwn(u, 'guarded') && (u.guarded !== true || u.side !== 'player' || u.defId !== 'fighter')) ||
      (Object.hasOwn(u, 'totalDefense') && (u.totalDefense !== true || u.side !== 'player' || u.defId !== 'fighter' ||
        u.hp === 0 || u.hasActed !== true || u.guarded === true || input.commandCount === 0 || !scopedTotalDefenseProfile(catalog))) ||
      (Object.hasOwn(u,'mageShield') && (!shieldProfile || u.side!=='player' || u.defId!=='mage' ||
        input.outcome!=='ongoing' || input.commandCount===0 || !shape(u.mageShield,['castRound','remaining']) ||
        !isIntegerIn(u.mageShield.castRound,{min:RULE_BOUNDS.round.min,max:input.round}) ||
        (u.mageShield.remaining!==0 && u.mageShield.remaining!==1 && u.mageShield.remaining!==2))) ||
      (Object.hasOwn(u,'cureLightWoundsCastRound') && (!cure || u.side!=='player' || u.defId!=='ranger' ||
        input.outcome!=='ongoing' || input.commandCount===0 || !isIntegerIn(u.cureLightWoundsCastRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'barkskinCastRound') && (!barkskin || u.side!=='player' || u.defId!=='ranger' ||
        input.outcome!=='ongoing' || input.commandCount===0 || !isIntegerIn(u.barkskinCastRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'barkskinFrom') && (!barkskin || u.side!=='player' || u.hp===0 ||
        input.outcome!=='ongoing' || !unitId(u.barkskinFrom))) ||
      (Object.hasOwn(u,'spikeGrowth') && (!spikes || u.side!=='player' || u.defId!=='ranger' ||
        input.outcome!=='ongoing' || input.commandCount===0 || !shape(u.spikeGrowth,['center','castRound']) ||
        !cell(u.spikeGrowth.center) || !spikeGrowthCells(map,catalog,u.spikeGrowth.center).length ||
        !isIntegerIn(u.spikeGrowth.castRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'spikeSlowRound') && (!spikes || u.hp===0 || input.outcome!=='ongoing' ||
        !isIntegerIn(u.spikeSlowRound,{min:Math.max(RULE_BOUNDS.round.min,input.round-1),max:input.round}))) ||
      (Object.hasOwn(u,'hasteCast') && (!haste || u.side!=='player' || u.defId!=='mage' ||
        input.outcome!=='ongoing' || input.commandCount===0 || !shape(u.hasteCast,['castRound','targetId']) ||
        !unitId(u.hasteCast.targetId) || !isIntegerIn(u.hasteCast.castRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'haste') && (!haste || u.side!=='player' || u.hp===0 || input.outcome!=='ongoing' ||
        (u.haste!=='active' && u.haste!=='strikeReady') || (u.haste==='strikeReady' &&
          (!u.hasActed || u.hasMoved || u.guarded || u.totalDefense || u.id!==input.initiative[input.activeIndex])))) ||
      (Object.hasOwn(u,'solidFog') && (!solidFog || u.side!=='player' || u.defId!=='mage' ||
        input.outcome!=='ongoing' || input.commandCount===0 || !shape(u.solidFog,['center','castRound','casterId']) ||
        !cell(u.solidFog.center) || !solidFogCells(map,catalog,u.solidFog.center).length || u.solidFog.casterId!==u.id ||
        !isIntegerIn(u.solidFog.castRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'dimensionDoorCastRound') && (!door || u.side!=='player' || u.defId!=='mage' ||
        input.outcome!=='ongoing' || input.commandCount===0 || !isIntegerIn(u.dimensionDoorCastRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'coneOfColdCastRound') && (!cone || u.side!=='player' || u.defId!=='mage' ||
        input.outcome!=='ongoing' || input.commandCount===0 || !isIntegerIn(u.coneOfColdCastRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'iceStorm') && (!iceStorm || u.side!=='player' || u.defId!=='mage' ||
        input.outcome!=='ongoing' || input.commandCount===0 || !shape(u.iceStorm,['center','castRound','casterId']) ||
        !cell(u.iceStorm.center) || !iceStormCells(map,catalog,u.iceStorm.center).length || u.iceStorm.casterId!==u.id ||
        !isIntegerIn(u.iceStorm.castRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'fireballCastRound') && (!fireball || u.side!=='player' || u.defId!=='mage' ||
        input.outcome!=='ongoing' || input.commandCount===0 ||
        !isIntegerIn(u.fireballCastRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'scorchingRayUsed') && (!scorchingRay || u.scorchingRayUsed!==true || u.side!=='player' || u.defId!=='mage' || input.commandCount===0)) ||
      (Object.hasOwn(u,'falseLifeHp') && (falseLifeBonus===undefined || u.side!=='player' || u.defId!=='mage' ||
        input.commandCount===0 || input.outcome!=='ongoing' || !isIntegerIn(u.falseLifeHp,{min:0,max:FALSE_LIFE.die+falseLifeBonus}) ||
        (u.hp===0 && u.falseLifeHp!==0))) ||
      (Object.hasOwn(u,'entangleUsed') && (!entangle || u.entangleUsed!==true || u.side!=='player' || u.defId!=='ranger' || input.commandCount===0)) ||
      (Object.hasOwn(u,'springAttackUsed') && (!springAttack || u.springAttackUsed!==true ||
        input.outcome!=='ongoing' || u.side!=='player' || u.defId!=='fighter' || input.commandCount===0)) ||
      (Object.hasOwn(u,'trippingStrikeUsed') && (!trip || u.trippingStrikeUsed!==true || input.outcome!=='ongoing' ||
        u.side!=='player' || u.defId!=='fighter' || input.commandCount===0)) ||
      (Object.hasOwn(u,'prone') && (!trip || input.outcome!=='ongoing' || u.side!=='enemy' ||
        u.hp===0 || input.commandCount===0 || !shape(u.prone,['sourceId','castRound']) || !unitId(u.prone.sourceId) ||
        !isIntegerIn(u.prone.castRound,{min:RULE_BOUNDS.round.min,max:input.round}))) ||
      (Object.hasOwn(u,'entangled') && (!entangle || input.outcome!=='ongoing' || u.hp===0 || input.commandCount===0 ||
        !shape(u.entangled,['sourceId','effect']) || !unitId(u.entangled.sourceId) ||
        (u.entangled.effect!=='restrained' && u.entangled.effect!=='slowed'))) ||
      (Object.hasOwn(u, 'secondWindUsed') && (u.secondWindUsed !== true || u.side !== 'player' || u.defId !== 'fighter' ||
        !Object.values(catalog.abilities).some(a=>a.kind==='secondWind' && a.owners.includes('fighter')))) ||
      (Object.hasOwn(u, 'healGoblinRemaining') && (u.side !== 'enemy' || u.defId !== 'goblin_shaman' ||
        catalog.abilities['ability:heal_goblin']?.kind !== 'healGoblin' ||
        !isIntegerIn(u.healGoblinRemaining, { min: 0, max: HEAL_GOBLIN_CAST_LIMIT }) ||
        (input.commandCount === 0 && u.healGoblinRemaining !== HEAL_GOBLIN_CAST_LIMIT))) ||
      (Object.hasOwn(u, 'tauntedBy') && (!unitId(u.tauntedBy) || u.side !== 'enemy' || u.hp === 0)) ||
      (Object.hasOwn(u, 'markedBy') && (!unitId(u.markedBy) || u.side !== 'enemy' || u.hp === 0)) ||
      (Object.hasOwn(u, 'weakenedBy') && (!unitId(u.weakenedBy) || u.side !== 'player' || u.hp === 0)) ||
      (Object.hasOwn(u, 'movementBlock') && (!shape(u.movementBlock, ['sourceId','abilityId']) || !unitId(u.movementBlock.sourceId) ||
        !['ability:pinning_shot','ability:frost_snare'].includes(u.movementBlock.abilityId as string))) ||
      !unitId(u.id) || u.id <= previous ||
      !cell(u.cell) || u.cell.x >= map.width || u.cell.y >= map.height ||
      typeof u.hasMoved !== 'boolean' || typeof u.hasActed !== 'boolean') return bad;
    const definition = u.side === 'player' && HERO_IDS.some(id => id === u.defId) ? catalog.heroes[u.defId as keyof typeof catalog.heroes] :
      u.side === 'enemy' && ENEMY_IDS.some(id => id === u.defId) ? catalog.enemies[u.defId as keyof typeof catalog.enemies] : undefined;
    const spawn = map.spawns.find(s => s.id === u.id);
    if (!definition || !spawn || spawn.unitId !== u.defId || (spawn.side === 'heroes' ? 'player' : 'enemy') !== u.side ||
      !isIntegerIn(u.hp, { min: RULE_BOUNDS.hp.min, max: definition.stats.maxHp })) return bad;
    if (Object.hasOwn(u,'frenzyStacks') || Object.hasOwn(u,'frenzyRound') || Object.hasOwn(u,'recklessExposure')) {
      if (u.defId !== 'orc_berserker' || !u.hp || input.outcome !== 'ongoing' || !input.commandCount) return bad;
      const round = input.round, active = input.activeIndex, index = input.initiative.indexOf(u.id);
      const timing = (applied:unknown): applied is number => isIntegerIn(applied,{ min:1, max:round }) &&
        (applied === round ? u.hasActed === true && index <= active : applied === round - 1 && active <= index);
      if ((Object.hasOwn(u,'frenzyStacks') || Object.hasOwn(u,'frenzyRound')) &&
          (!timing(u.frenzyRound) || !isIntegerIn(u.frenzyStacks, {min:1,max:Math.min(3, input.commandCount, u.frenzyRound)}))) return bad;
      if (Object.hasOwn(u,'recklessExposure') && (!timing(u.recklessExposure) ||
          (u.recklessExposure === round && !u.hasMoved))) return bad;
    }
    const position = u.cell;
    const tile = map.cells.find(c => c.x === position.x && c.y === position.y);
    if (!tile || (u.hp > 0 && !catalog.terrains[tile.terrainId].walkable)) return bad;
    const key = `${u.cell.x},${u.cell.y}`;
    if (u.hp > 0 && occupied.has(key)) return bad;
    if (u.hp > 0) occupied.add(key);
    ids.add(u.id); previous = u.id;
    units.push(u as unknown as UnitState);
  }
  if (hasHealGoblinCap(units) && units.some(unit => unit.defId === 'goblin_shaman' &&
    unit.healGoblinRemaining === undefined)) return bad;
  for (const u of units) if (u.tauntedBy !== undefined) {
    const source = units.find(s=>s.id===u.tauntedBy);
    if (!source || source.hp===0 || source.side!=='player' || source.defId!=='fighter' ||
      !Object.values(catalog.abilities).some(a=>a.kind==='taunt' && a.owners.includes(source.defId))) return bad;
  }
  for (const u of units) if (u.markedBy !== undefined) {
    const source = units.find(s => s.id === u.markedBy);
    if (!source || source.hp === 0 || source.side !== 'player' || source.defId !== 'ranger' ||
      !Object.values(catalog.abilities).some(a => a.kind === 'markTarget' && a.owners.includes(source.defId))) return bad;
  }
  for (const u of units) if (u.movementBlock !== undefined) {
    const source = movementBlockSource(u, units);
    const profile = Object.hasOwn(catalog.abilities, u.movementBlock.abilityId) ? catalog.abilities[u.movementBlock.abilityId] : undefined;
    const kind = u.movementBlock.abilityId === 'ability:pinning_shot' ? 'pinningShot' : 'frostSnare';
    if (!source || !profile || profile.id !== u.movementBlock.abilityId || profile.kind !== kind || !profile.owners.includes(source.defId)) return bad;
  }
  if (entangle) {
    const entangled=units.filter(u=>u.entangled);
    if (entangled.length>1+4*entangle.radius || entangled.some(u=>!entangleSource(u,units))) return bad;
  }
  for (const u of units) if (u.weakenedBy !== undefined) {
    const source = weakenedSource(u, units);
    if (!source || weakenedImmune(u, catalog) || !Object.values(catalog.abilities).some(a =>
      a.kind === 'weakeningHex' && a.owners.includes(source.defId))) return bad;
  }
  if (input.initiative.some(id => !unitId(id) || !ids.has(id)) || new Set(input.initiative).size !== ids.size) return bad;
  const { initiative, activeIndex } = input;
  if (haste) {
    const caster=units.find(unit=>unit.hasteCast);
    const recipient=units.find(unit=>unit.id===caster?.hasteCast?.targetId);
    if (caster && (recipient?.side!=='player' || (caster.hasteCast?.castRound===input.round &&
        (!caster.hasActed || initiative.indexOf(caster.id)>activeIndex)))) return bad;
    const expected=caster && recipient?.hp && hasteInEffect(caster,initiative,input.round,activeIndex) ? recipient : undefined;
    for (const unit of units) {
      if (Boolean(unit.haste)!==(unit===expected)) return bad;
      if (unit.haste==='strikeReady' && (unit.mageShield?.castRound===input.round ||
          unit.barkskinCastRound===input.round || unit.cureLightWoundsCastRound===input.round || unit.spikeGrowth?.castRound===input.round || unit.coneOfColdCastRound===input.round || unit.dimensionDoorCastRound===input.round || unit.iceStorm?.castRound===input.round || unit.solidFog?.castRound===input.round)) return bad;
    }
  }
  if (cure && units.some(unit=>unit.cureLightWoundsCastRound===input.round &&
    (!unit.hasActed || initiative.indexOf(unit.id)>activeIndex))) return bad;
  if (solidFog && units.some(unit=>unit.solidFog?.castRound===input.round &&
    (!unit.hasActed || initiative.indexOf(unit.id)>activeIndex))) return bad;
  if (door && units.some(unit=>unit.dimensionDoorCastRound===input.round &&
    (!unit.hasActed || initiative.indexOf(unit.id)>=activeIndex))) return bad;
  if (cone && units.some(unit=>unit.coneOfColdCastRound===input.round &&
    (!unit.hasActed || initiative.indexOf(unit.id)>activeIndex))) return bad;
  if (iceStorm && units.some(unit=>unit.iceStorm?.castRound===input.round &&
    (!unit.hasActed || initiative.indexOf(unit.id)>activeIndex))) return bad;
  if (fireball && units.some(unit=>unit.fireballCastRound===input.round &&
    (!unit.hasActed || initiative.indexOf(unit.id)>activeIndex))) return bad;
  if (spikes) {
    const caster=units.find(unit=>unit.spikeGrowth);
    if (caster?.spikeGrowth?.castRound===input.round && (!caster.hasActed || initiative.indexOf(caster.id)>activeIndex)) return bad;
    for (const unit of units) if (unit.spikeSlowRound!==undefined) {
      if (!caster?.spikeGrowth || unit.spikeSlowRound<caster.spikeGrowth.castRound ||
        unit.spikeSlowRound>caster.spikeGrowth.castRound+spikes.duration) return bad;
      const unitIndex=initiative.indexOf(unit.id), casterIndex=initiative.indexOf(caster.id);
      if (unit.spikeSlowRound===caster.spikeGrowth.castRound && unitIndex<casterIndex ||
        unit.spikeSlowRound===caster.spikeGrowth.castRound+spikes.duration && unitIndex>=casterIndex ||
        (unit.spikeSlowRound===input.round ? unitIndex>activeIndex || !unit.hasMoved : unitIndex<activeIndex)) return bad;
    }
  }
  if (barkskin) {
    const caster=units.find(unit=>unit.barkskinCastRound!==undefined);
    const recipients=units.filter(unit=>unit.barkskinFrom!==undefined);
    if (recipients.length>1 || recipients.some(unit=>unit.barkskinFrom!==caster?.id) ||
        caster && !recipients.length && !units.some(unit=>unit.side==='player' && unit.hp===0) ||
        caster?.barkskinCastRound===input.round && (!caster.hasActed || input.initiative.indexOf(caster.id)>input.activeIndex)) return bad;
  }
  // Neither scoped effect can exist before its owner has acted.
  if (input.round === RULE_BOUNDS.round.min && units.some(unit =>
    ((unit.totalDefense || unit.scorchingRayUsed || unit.falseLifeHp!==undefined) && initiative.indexOf(unit.id) > activeIndex) ||
    ((unit.scorchingRayUsed || unit.falseLifeHp!==undefined) && !unit.hasActed))) return bad;
  if (trip) {
    const sources=units.filter(unit=>unit.trippingStrikeUsed), prone=units.filter(unit=>unit.prone);
    if (prone.length>1 || (prone.length && sources.length!==1)) return bad;
    for (const source of sources) {
      const sourceIndex=initiative.indexOf(source.id);
      if (input.round===RULE_BOUNDS.round.min && (sourceIndex>activeIndex || !source.hasActed)) return bad;
      for (const target of prone) {
        const mark=target.prone!;
        if (mark.sourceId!==source.id || trippingStrikeImmune(target,catalog)) return bad;
        const targetIndex=initiative.indexOf(target.id), elapsed=input.round-mark.castRound;
        // The target stands entering its turn (including when initiative wraps).
        const beforeStanding=elapsed===0 ? activeIndex>=sourceIndex && (targetIndex<sourceIndex || activeIndex<targetIndex)
          : elapsed===1 && targetIndex<sourceIndex && activeIndex<targetIndex;
        if (!beforeStanding || (elapsed===0 && !source.hasActed)) return bad;
      }
    }
  }
  for (const unit of units) if (unit.mageShield) {
    const { castRound, remaining } = unit.mageShield, mageIndex = initiative.indexOf(unit.id);
    const expected = mageShieldRemaining(castRound,input.round,activeIndex,mageIndex);
    // The cast spent the action; only entering the Mage's next turn resets it.
    if (expected===null || remaining!==(unit.hp===0?0:expected) || (expected===2 && !unit.hasActed)) return bad;
  }
  const activeId = input.initiative[input.activeIndex];
  const active = units.find(u => u.id === activeId)!;
  const livingPlayer = units.some(u => u.side === 'player' && u.hp > 0);
  const livingEnemy = units.some(u => u.side === 'enemy' && u.hp > 0);
  const expectedOutcome = !livingPlayer ? 'playerLoss' : !livingEnemy ? 'playerWin' : 'ongoing';
  if (input.outcome !== expectedOutcome || (input.outcome === 'ongoing' && active.hp === 0)) return bad;
  if (Object.hasOwn(input, 'draughts') && !isDraughtLedger(input.draughts, units, input.commandCount, input.round)) return bad;
  return { ok: true, state: clone(input) as unknown as BattleState };
}
function isCommand(input: unknown, catalog: ContentCatalog): input is Command {
  if (shape(input,['type','unitId','approach','targetId','retreat']))
    return input.type==='springAttack' && ownsSpringAttackCatalog(catalog) && unitId(input.unitId) &&
      cell(input.approach) && unitId(input.targetId) && cell(input.retreat);
  if (shape(input, ['type','unitId'])) return (input.type === 'endTurn' || input.type === 'drinkDraught') && unitId(input.unitId);
  if (shape(input, ['type','unitId','to'])) return input.type === 'move' && unitId(input.unitId) && cell(input.to);
  // A repeat click on Attack is never consent to spend movement. Legacy
  // command/replay shapes cannot carry the scoped trade even as a no-op.
  if (scopedHasteProfile(catalog) && shape(input,['type','unitId','abilityId','target','hasteStrike']))
    return input.type==='useAbility' && input.abilityId==='ability:basic_attack' && input.hasteStrike===true &&
      unitId(input.unitId) && shape(input.target,['unitId']) && unitId(input.target.unitId);
  if (!shape(input, ['type','unitId','abilityId','target']) || input.type !== 'useAbility' || !unitId(input.unitId) || !prefixedId(input.abilityId, 'ability')) return false;
  if (input.abilityId===DIMENSION_DOOR.id)
    return !!scopedDimensionDoorProfile(catalog) && shape(input.target,['cell']) && cell(input.target.cell);
  if (input.abilityId===CONE_OF_COLD.id)
    return !!scopedConeOfColdProfile(catalog) && shape(input.target,['cell']) && cell(input.target.cell);
  if (input.abilityId===CURE_LIGHT_WOUNDS.id && !scopedCureLightWoundsProfile(catalog)) return false;
  return (shape(input.target, ['missileTargets']) && isDenseArray(input.target.missileTargets, 5) && input.target.missileTargets.length > 0 && input.target.missileTargets.every(unitId)) || (shape(input.target, ['unitId']) && unitId(input.target.unitId)) || (shape(input.target, ['cell']) && cell(input.target.cell));
}
/** Foundation intent preview only: NOT movement/ability legality or resolution. No RNG access. */
export function previewCommand(state: unknown, input: unknown, catalog: ContentCatalog): CommandPreview {
  if (!isCommand(input,catalog)) return { ok: false, reason: 'malformedCommand' };
  const checked = readBattleState(state, catalog);
  if (!checked.ok) return checked;
  if (checked.state.outcome !== 'ongoing') return { ok: false, reason: 'battleOver' };
  if (checked.state.commandCount === RULE_BOUNDS.commandCount.max) return { ok: false, reason: 'commandLimit' };
  const actor = checked.state.units.find(u => u.id === input.unitId);
  if (!actor) return { ok: false, reason: 'unknownUnit' };
  if (actor.hp === 0) return { ok: false, reason: 'unitDefeated' };
  if (checked.state.initiative[checked.state.activeIndex] !== actor.id) return { ok: false, reason: 'notActiveUnit' };
  return { ok: true, command: clone(input) };
}
export type ReplayRead = { readonly ok: true; readonly replay: Replay } | { readonly ok: false; readonly reason: 'invalidReplay' };
/** Accepted log shape is checked, not simulated; replayBattle (turns.ts) checks `initial` against its seed and re-executes it. */
export function readReplay(input: unknown, catalog: ContentCatalog): ReplayRead {
  const bad = { ok: false, reason: 'invalidReplay' } as const;
  if (!shape(input, ['format','versions','initial','commands']) ||
    (input.format !== BASE_REPLAY_FORMAT_VERSION && input.format !== REPLAY_FORMAT_VERSION && input.format !== DRAUGHT_REPLAY_FORMAT_VERSION) ||
    !isDenseArray(input.commands, RULE_BOUNDS.commandCount.max) ||
    !input.commands.every(c => isCommand(c,catalog) ? c.type !== 'drinkDraught' || input.format === DRAUGHT_REPLAY_FORMAT_VERSION : (input.format !== BASE_REPLAY_FORMAT_VERSION &&
      shape(c, ['type','unitId']) && c.type === 'undoMove' && unitId(c.unitId)))) return bad;
  const checked = readBattleState(input.initial, catalog);
  if (!checked.ok || !versions(input.versions, checked.state.versions.content) || checked.state.commandCount !== 0 || checked.state.round !== RULE_BOUNDS.round.min) return bad;
  if ((input.format === DRAUGHT_REPLAY_FORMAT_VERSION) !== Boolean(checked.state.draughts)) return bad;
  return { ok: true, replay: { format: input.format, versions: clone(input.versions), initial: checked.state, commands: clone(input.commands) as Replay['commands'] } };
}
