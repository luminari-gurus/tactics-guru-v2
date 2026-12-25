import { DIMENSION_DOOR, scopedDimensionDoorProfile } from '../domain/dimensionDoor';
import { CONE_OF_COLD, scopedConeOfColdProfile } from '../domain/coneOfCold';
import { scopedFarShotHighShot } from '../domain/farShot';
import { CURE_LIGHT_WOUNDS, scopedCureLightWoundsProfile } from '../domain/cureLightWounds';
import { HASTE, scopedHasteProfile } from '../domain/haste';
import { BARKSKIN, scopedBarkskinProfile } from '../domain/barkskin';
import type { Ability, AbilityId, CellPosition, ContentCatalog } from '../content/types';
import type { BattleSession } from '../app/BattleSession';
import { previewTurnEndHazard, summarizeTerrainHazardHits, type TerrainHazardHit, type TurnEndHazardPreview } from '../domain/terrainHazards';
import { previewConeOfCold, previewEntangle, previewFireball, previewIceStorm, previewSolidFog, previewSpikeGrowth } from '../domain/combat';
import { ENTANGLE, isEntangleVegetation, scopedEntangleProfile } from '../domain/entangle';
import { SOLID_FOG, scopedSolidFogProfile } from '../domain/solidFog';
import { ICE_STORM, scopedIceStormProfile } from '../domain/iceStorm';
import { FIREBALL, scopedFireballProfile } from '../domain/fireball';
import { previewMove, previewMovement } from '../domain/grid';
import { isSpikeGrowthVegetation, scopedSpikeGrowthProfile, SPIKE_GROWTH } from '../domain/spikeGrowth';
import { MAGE_SHIELD, scopedMageShieldProfile } from '../domain/mageShield';
import { manhattanDistance } from '../domain/targeting';
import { previewTacticalPlan } from '../domain/tacticalPlan';
import { scopedTotalDefenseProfile, TOTAL_DEFENSE } from '../domain/totalDefense';
import type { Command } from '../domain/types';

export type Action = 'move' | 'basic' | 'haste-strike' | AbilityId;
export const BATTLE_KEYS = { move: 'm', basic: 'a', hasteStrike: 'h', ability: 's', wait: 'w', confirm: 'c', cancel: 'Escape' } as const;
export function farShotNote(catalog:ContentCatalog,ability:Ability) {
  return ability===scopedFarShotHighShot(catalog) ? ' · Far Shot: High Shot reaches one tile farther' : '';
}
// The synthetic spell never leaks into board controls copied from a raw catalog.
const hasBoardControls=(catalog:ContentCatalog,ability:Ability)=>
  (ability.kind!=='dimensionDoor' || ability===scopedDimensionDoorProfile(catalog)) &&
  (ability.kind!=='coneOfCold' || ability===scopedConeOfColdProfile(catalog)) &&
  (ability.kind!=='cureLightWounds' || ability===scopedCureLightWoundsProfile(catalog));

export function ownedAbilities(session: BattleSession, owner = session.active.defId) {
  return Object.values(session.catalog.abilities).filter(a=>a.id!=='ability:basic_attack' && hasBoardControls(session.catalog,a) && a.owners.includes(owner) &&
    (a.kind!=='haste' || a===scopedHasteProfile(session.catalog)) &&
    (a.kind!=='solidFog' || a===scopedSolidFogProfile(session.catalog)) &&
    (a.kind!=='iceStorm' || a===scopedIceStormProfile(session.catalog)) &&
    (a.kind!=='fireball' || a===scopedFireballProfile(session.catalog)) &&
    (a.kind!=='barkskin' || a===scopedBarkskinProfile(session.catalog)) &&
    (a.kind!=='spikeGrowth' || a===scopedSpikeGrowthProfile(session.catalog)))
    .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
}
type PlannedMove = Extract<Command,{type:'move'}> | null;
function alliedTargetCell(session: BattleSession, action: Action, unit: BattleSession['active'], move: PlannedMove) {
  if (!move || move.unitId!==unit.id || unit.id!==session.active.id) return unit.cell;
  if (action===CURE_LIGHT_WOUNDS.id && scopedCureLightWoundsProfile(session.catalog) || action===BARKSKIN.id && scopedBarkskinProfile(session.catalog) || action===HASTE.id && scopedHasteProfile(session.catalog)) return move.to;
  return plannedPersonalCell(session,action,move) ?? unit.cell;
}

/** Project the selected caster for review without relocating the live unit. */
export function plannedPersonalCell(session: BattleSession, action: Action | null, move: PlannedMove) {
  const id=action && abilityForAction(action);
  return move && id && isIssuedPersonalTarget(session.catalog,id) ? move.to : null;
}
function abilityForAction(action:Action):AbilityId|null {
  if (action==='move') return null;
  return action==='basic' || action==='haste-strike' ? 'ability:basic_attack' : action;
}

export function hasteStrikeWindow(session:BattleSession) {
  return session.phase==='player' && session.active.haste==='strikeReady' && Boolean(scopedHasteProfile(session.catalog));
}

export function legalHasteStrike(session:BattleSession) {
  return hasteStrikeWindow(session) && actionTargets(session,'haste-strike').some(target=>{
    const command=actionCommand(session,'haste-strike',target.cell);
    return command && session.preview(command).ok;
  });
}

export function actionCommand(session: BattleSession, action: Action, cell: CellPosition, move: PlannedMove = null): Command | null {
  const actor=session.active;
  if(action==='move')return {type:'move',unitId:actor.id,to:cell};
  if(action==='haste-strike' && (move || !hasteStrikeWindow(session)))return null;
  const abilityId=abilityForAction(action);
  if(!abilityId)return null;
  const ability=session.catalog.abilities[abilityId];
  if(!ability?.owners.includes(actor.defId) || (needsIssuedPersonalTarget(ability) && !isIssuedPersonalTarget(session.catalog,abilityId)))return null;
  if(!hasBoardControls(session.catalog,ability))return null;
  if(ability.kind==='haste' && ability!==scopedHasteProfile(session.catalog))return null;
  if(ability.kind==='barkskin' && ability!==scopedBarkskinProfile(session.catalog))return null;
  if(ability.kind==='spikeGrowth' && ability!==scopedSpikeGrowthProfile(session.catalog))return null;
  if(ability.kind==='fireball' && ability!==scopedFireballProfile(session.catalog))return null;
  if(ability.kind==='iceStorm' && ability!==scopedIceStormProfile(session.catalog))return null;
  if(ability.kind==='solidFog' && ability!==scopedSolidFogProfile(session.catalog))return null;
  if(ability.kind==='dimensionDoor' || ability.kind==='entangle' || ability.kind==='spikeGrowth' || ability.kind==='fireball' || ability.kind==='coneOfCold' || ability.kind==='iceStorm' || ability.kind==='solidFog')return {type:'useAbility',unitId:actor.id,abilityId,target:{cell}};
  const target=session.state.units.find(u=>{
    const position=alliedTargetCell(session,action,u,move);
    return u.hp>0 && position.x===cell.x && position.y===cell.y;
  });
  return target?{type:'useAbility',unitId:actor.id,abilityId,...(action==='haste-strike'?{hasteStrike:true as const}:{}),target:{unitId:target.id}}:null;
}
const needsIssuedPersonalTarget = (ability: Ability | undefined) => ability?.kind==='mageShield' || ability?.kind==='totalDefense';

/** A profile's declared self target alone cannot expose a scoped action. */
export function isIssuedPersonalTarget(catalog: ContentCatalog, id: AbilityId): boolean {
  const ability=catalog.abilities[id];
  return (id===MAGE_SHIELD.id && ability?.kind==='mageShield' && ability===scopedMageShieldProfile(catalog)) ||
    (id===TOTAL_DEFENSE.id && ability?.kind==='totalDefense' && ability===scopedTotalDefenseProfile(catalog));
}

export function isUiSelfTarget(catalog: ContentCatalog, id: AbilityId): boolean {
  const kind=catalog.abilities[id]?.kind;
  return kind==='secondWind' || kind==='falseLife' || isIssuedPersonalTarget(catalog,id);
}
export function actionTargets(session: BattleSession, action: Action, move: PlannedMove = null) {
  const id=abilityForAction(action);
  if (!id) return [];
  const ability=session.catalog.abilities[id];
  if (!ability) return [];
  if (needsIssuedPersonalTarget(ability)) {
    if (session.phase!=='player') return [];
    const caster=session.active;
    const cell=alliedTargetCell(session,id,caster,move);
    const command=actionCommand(session,id,cell,move);
    if (command?.type!=='useAbility') return [];
    const ready=move ? previewTacticalPlan(session.state,move,command,session.catalog) : session.preview(command);
    return ready.ok ? [cell===caster.cell ? caster : {...caster,cell}] : [];
  }
  const self=isUiSelfTarget(session.catalog,id);
  if (ability.kind==='cureLightWounds') {
    if (!hasBoardControls(session.catalog,ability) || session.phase!=='player') return [];
    return session.state.units.flatMap(unit=>{
      if (unit.hp<=0 || unit.side!==session.active.side) return [];
      const cell=alliedTargetCell(session,action,unit,move);
      const command=actionCommand(session,action,cell,move);
      if (command?.type!=='useAbility') return [];
      const preview=move ? previewTacticalPlan(session.state,move,command,session.catalog) : session.preview(command);
      return preview.ok ? [cell===unit.cell ? unit : {...unit,cell}] : [];
    });
  }
  if (ability.kind==='dimensionDoor' || ability.kind==='spikeGrowth' || ability.kind==='fireball' || ability.kind==='coneOfCold' || ability.kind==='iceStorm' || ability.kind==='solidFog') return [];
  if (ability?.kind==='barkskin' || ability?.kind==='haste') return (
    ability===scopedBarkskinProfile(session.catalog) || ability===scopedHasteProfile(session.catalog)) &&
    ability.owners.includes(session.active.defId) ? session.state.units.filter(unit=>unit.hp>0 && unit.side===session.active.side).map(unit=>{
      const cell=alliedTargetCell(session,action,unit,move);
      return cell===unit.cell ? unit : {...unit,cell};
    }) : [];
  return session.state.units.filter(u=>u.hp>0 && (self?u.id===session.active.id:ability?.kind==='magicMissile' || u.side!==session.active.side));
}
/** Only an issued ground spell takes this path; other action targets stay unit-based. */
export function entangleCenters(session:BattleSession,action:Action,origin=session.active.cell): CellPosition[] | null {
  if (action!==ENTANGLE.id || !scopedEntangleProfile(session.catalog)) return null;
  return session.catalog.maps[session.state.mapId].cells.filter(tile=>{
    const distance=manhattanDistance(origin,tile);
    return distance>=ENTANGLE.rangeMin && distance<=ENTANGLE.rangeMax && isEntangleVegetation(tile.terrainId);
  }).map(({x,y})=>({x,y}));
}

export function previewEntangleArea(session:BattleSession,command:Extract<Command,{type:'useAbility'}>,
  move:Extract<Command,{type:'move'}> | null = null) {
  if (move) {
    const planned=previewTacticalPlan(session.state,move,command,session.catalog);
    return planned.ok && 'kind' in planned.preview && planned.preview.kind==='entangle' ? planned.preview : null;
  }
  const preview=previewEntangle(session.state,command,session.catalog);
  return preview.ok ? preview : null;
}

export function groundSpellCenters(session:BattleSession,action:Action,origin=session.active.cell):CellPosition[]|null {
  if (action===DIMENSION_DOOR.id) {
    const profile=scopedDimensionDoorProfile(session.catalog), {active,catalog,state}=session;
    if (!profile || active.defId!=='mage' || active.side!=='player') return null;
    return catalog.maps[state.mapId].cells.filter(tile=>{
      const distance=manhattanDistance(origin,tile);
      return distance>=profile.rangeMin && distance<=profile.rangeMax && tile.terrainId!=='void' && catalog.terrains[tile.terrainId].walkable;
    }).map(({x,y})=>({x,y}));
  }
  const area=action===FIREBALL.id ? scopedFireballProfile(session.catalog) :
    action===CONE_OF_COLD.id ? scopedConeOfColdProfile(session.catalog) :
    action===ICE_STORM.id ? scopedIceStormProfile(session.catalog) :
    action===SOLID_FOG.id ? scopedSolidFogProfile(session.catalog) : null;
  if(area){
    const {active,catalog,state}=session;
    if(active.side!=='player' || active.defId!=='mage')return null;
    return catalog.maps[state.mapId].cells.filter(tile=>{
      const distance=manhattanDistance(origin,tile);
      return distance>=area.rangeMin && distance<=area.rangeMax &&
        tile.terrainId!=='void' && !catalog.terrains[tile.terrainId].blocksLineOfSight;
    }).map(({x,y})=>({x,y}));
  }
  if(action!==SPIKE_GROWTH.id || !scopedSpikeGrowthProfile(session.catalog))
    return entangleCenters(session,action,origin);
  if(session.active.side!=='player' || session.active.defId!=='ranger')return null;
  const {catalog,state}=session;
  return catalog.maps[state.mapId].cells.filter(tile=>{
    const distance=manhattanDistance(origin,tile);
    return distance>=SPIKE_GROWTH.rangeMin && distance<=SPIKE_GROWTH.rangeMax &&
      isSpikeGrowthVegetation(tile.terrainId) && catalog.terrains[tile.terrainId].walkable;
  }).map(({x,y})=>({x,y}));
}

export function previewGroundArea(session:BattleSession,command:Extract<Command,{type:'useAbility'}>,move:PlannedMove=null) {
  const kind=command.abilityId===CONE_OF_COLD.id?'coneOfCold':command.abilityId===FIREBALL.id?'fireball':command.abilityId===ICE_STORM.id?'iceStorm':
    command.abilityId===SOLID_FOG.id?'solidFog':command.abilityId===SPIKE_GROWTH.id?'spikeGrowth':null;
  if(!kind)return previewEntangleArea(session,command,move);
  if(move){
    const planned=previewTacticalPlan(session.state,move,command,session.catalog);
    return planned.ok && 'kind' in planned.preview && planned.preview.kind===kind ? planned.preview : null;
  }
  const preview=(kind==='coneOfCold'?previewConeOfCold:kind==='fireball'?previewFireball:kind==='iceStorm'?previewIceStorm:kind==='solidFog'?previewSolidFog:previewSpikeGrowth)(session.state,command,session.catalog);
  return preview.ok ? preview : null;
}

/** Warn before direct rail or radial movement, including gesture release. */
export function spikeCrossingWarning(session:BattleSession,command:Command) {
  if(command.type!=='move' || !scopedSpikeGrowthProfile(session.catalog))return '';
  const preview=previewMove(session.state,command,session.catalog);
  return preview.ok && preview.spikeCells?.length
    ? `This path crosses ${preview.spikeCells.length} Spike Growth ${preview.spikeCells.length===1?'tile':'tiles'}. Each tile deals 1d${SPIKE_GROWTH.die} piercing damage. A failed Dexterity save (DC ${SPIKE_GROWTH.dc}) halves your next move. This move cannot be undone.` : '';
}

/** Expected terrain hazard damage phrasing shared by the preview panel and warnings. */
export function terrainHazardDamageText(hits:readonly TerrainHazardHit[]) {
  const {total,crossing,entry}=summarizeTerrainHazardHits(hits);
  const parts=[...(crossing?[`${crossing} crossing`]:[]),...(entry?[`${entry} entry`]:[])];
  return `up to ${total} damage (${parts.join(' and ')}) before temporary HP absorption`;
}

/** Warn before committing a move across terrain hazard cells (issue #171).
 * Catalogs without hazard terrain never build a preview, like the Spike Growth gate. */
export function terrainHazardWarning(session:BattleSession,command:Command) {
  if(command.type!=='move' || !Object.values(session.catalog.terrains).some(terrain=>terrain.hazard!==undefined))return '';
  const preview=previewMove(session.state,command,session.catalog);
  if(!preview.ok)return '';
  const path=preview.hazardHits?.length
    ? `This path has ${preview.hazardHits.length} terrain hazard ${preview.hazardHits.length===1?'cell':'cells'} that can deal ${terrainHazardDamageText(preview.hazardHits)}. This move cannot be undone.` : '';
  const burn=preview.turnEndHazard ? turnEndHazardText(preview.turnEndHazard,'move') : '';
  return [path,burn].filter(Boolean).join(' ');
}

/** Consistent wording for rail/radial previews and confirmations. */
export function turnEndHazardText(burn:TurnEndHazardPreview, action:'move'|'teleport'|'wait') {
  const timing=action==='move' ? 'Ending the turn on this tile will' :
    action==='teleport' ? 'Landing ends the turn and will' : 'Ending the turn here will';
  return `${timing} trigger ${burn.damage}${action==='move'?' additional':''} terrain hazard damage before temporary HP absorption.${
    burn.lethal?' This would defeat the unit after accounting for temporary HP.':''}`;
}

export function terrainEndTurnWarning(session:BattleSession) {
  const {active,catalog,state}=session;
  const burn=previewTurnEndHazard(active,active.cell,catalog.maps[state.mapId],catalog);
  return burn ? turnEndHazardText(burn,'wait') : '';
}

/** Whether the active unit can still leave its cell this turn. */
export function movementLeft({active,catalog,state}:BattleSession) {
  const movement=active.hasMoved ? null : previewMovement(state,active.id,catalog);
  return Boolean(movement?.ok && movement.cells.some(cell=>cell.cost>0));
}

/** Null means Wait can end the player turn immediately. */
export function waitPrompt(session:BattleSession):string|null {
  const {hasActed,hasMoved,haste}=session.active;
  const canMove=movementLeft(session);
  const strike=!hasMoved && haste==='strikeReady';
  const hazard=terrainEndTurnWarning(session);

  let remaining='';
  if(strike)remaining=canMove ? 'can still move or make a Haste strike' : 'can still make a Haste strike';
  else if(canMove)remaining=hasActed ? 'still has movement' : 'still has movement and has not acted';
  else if(!hasActed)remaining='has not acted';
  if(!remaining && !hazard)return null;
  return [hazard,remaining ? `This unit ${remaining}. End turn anyway?` : 'End turn anyway?'].filter(Boolean).join(' ');
}

/** Nothing is left to do or review, so ending the turn costs the player nothing. */
export function turnSpent(session:BattleSession) {
  return session.phase==='player' && session.active.hasActed && waitPrompt(session)===null;
}

export const FIREBALL_WARNING='Friendly fire: the blast hits allies or the caster. ';

export const CONE_OF_COLD_WARNING='Friendly fire: Cone of Cold hits allies in its path. ';

export const ICE_STORM_WARNING='Friendly fire: Ice Storm hits allies or the caster. ';

export function friendlyFire(session: BattleSession, command: Command,
  move: Extract<Command,{type:'move'}> | null = session.pendingPlan?.move ?? null): string {
  if(command.type!=='useAbility')return '';
  const kind=session.catalog.abilities[command.abilityId]?.kind;
  if(isUiSelfTarget(session.catalog,command.abilityId) ||
      command.abilityId===CURE_LIGHT_WOUNDS.id && scopedCureLightWoundsProfile(session.catalog) ||
      command.abilityId===BARKSKIN.id && scopedBarkskinProfile(session.catalog) ||
      command.abilityId===HASTE.id && scopedHasteProfile(session.catalog))return '';
  if(kind==='fireball' || kind==='iceStorm' || kind==='coneOfCold'){
    const area=previewGroundArea(session,command,move);
    return area?.kind===kind && area.targets.some(target=>target.side===session.active.side)
      ? kind==='coneOfCold'?CONE_OF_COLD_WARNING:kind==='fireball'?FIREBALL_WARNING:ICE_STORM_WARNING : '';
  }
  if(kind==='solidFog')return ''; // The area hinders both sides but never deals damage.
  if(kind==='spikeGrowth')return previewGroundArea(session,command,move)
    ? 'Friendly fire: allies, enemies and the caster take damage if they move through. ' : '';
  if(kind==='entangle')
    return previewEntangleArea(session,command,move)?.targets.some(target=>target.side===session.active.side)
      ? 'Friendly fire: Entangle also affects allies or the caster. ' : '';
  const ids='unitId' in command.target?[command.target.unitId]:'missileTargets' in command.target?command.target.missileTargets:[];
  const allies=session.state.units.filter(u=>ids.includes(u.id) && u.side===session.active.side);
  return allies.length?`Friendly fire: this damages ${allies.map(u=>`${u.defId} #${u.id}`).join(', ')}. `:'';
}
