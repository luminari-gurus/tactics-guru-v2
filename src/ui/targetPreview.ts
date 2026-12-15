import { DIMENSION_DOOR, scopedDimensionDoorProfile } from '../domain/dimensionDoor';
import type { CellPosition } from '../content/types';
import type { BattleSession } from '../app/BattleSession';
import { actionCommand, actionTargets, groundSpellCenters, previewGroundArea, type Action } from './battleActions';
import { battleLineOfSightBlocked } from '../domain/battleTerrain';
import { activeSolidFogCells } from '../domain/solidFog';
import { manhattanDistance } from '../domain/targeting';
import { previewAbility } from '../domain/combat';
import { previewTacticalPlan } from '../domain/tacticalPlan';
import type { Command } from '../domain/types';

export interface HoverPreview {
  readonly origin: CellPosition;
  readonly cells: readonly CellPosition[];
  readonly targets: readonly CellPosition[];
}

export function hoverPreview(session: BattleSession, origin: CellPosition | null): HoverPreview | null {
  if (session.phase !== 'player' || !origin || session.active.hasMoved || session.active.hasActed) return null;
  const {catalog,state,active}=session;
  const map=catalog.maps[state.mapId],tile=map.cells.find(c=>c.x===origin.x && c.y===origin.y);
  if(!tile || !catalog.terrains[tile.terrainId].walkable
    || state.units.some(u=>u.hp>0 && u.id!==active.id && u.cell.x===origin.x && u.cell.y===origin.y))return null;
  const abilities=Object.values(catalog.abilities).filter(a=>a.kind!=='dimensionDoor' && a.kind!=='coneOfCold' && a.kind!=='cureLightWounds' && a.owners.includes(active.defId) && a.kind!=='secondWind' && a.kind!=='entangle' && a.kind!=='spikeGrowth' && a.kind!=='fireball' && a.kind!=='iceStorm' && a.kind!=='solidFog');
  const fog=activeSolidFogCells(state,catalog);
  const cells=map.cells.filter(cell=>{
    const distance=manhattanDistance(origin,cell);
    return abilities.some(a=>distance>=a.rangeMin && distance<=a.rangeMax)
      && !battleLineOfSightBlocked(catalog,state,origin,cell,fog);
  }).map(({x,y})=>({x,y}));
  // Query a relocated snapshot only; never prepare or resolve a command in the live session.
  const hypothetical={...state,units:state.units.map(u=>u.id===active.id?{...u,cell:origin}:u)};
  const targets=state.units.filter(u=>u.hp>0 && u.id!==active.id && abilities.some(a=>{
    const command={type:'useAbility' as const,unitId:active.id,abilityId:a.id,target:{unitId:u.id}};
    return previewAbility(hypothetical,command,catalog).ok;
  })).map(u=>u.cell);
  return {origin,cells,targets};
}

export interface TargetOverlay {
  readonly cell: CellPosition;
  readonly valid: boolean;
  readonly selected: boolean;
  readonly reason: string | null;
}

/** Presentation only: use the same preview as confirmation, without preparing a command or drawing RNG. */
export function targetOverlays(session: BattleSession, action: Action | null, selected: CellPosition | null, move: Extract<Command,{type:'move'}> | null = null): TargetOverlay[] {
  if (session.phase !== 'player' || !action || action === 'move' || (session.active.hasActed && action!=='haste-strike')) return [];
  if (action===DIMENSION_DOOR.id && !scopedDimensionDoorProfile(session.catalog)) return [];
  const ground = groundSpellCenters(session,action,move?.to);
  if (ground && selected) {
    const command=actionCommand(session,action,selected);
    if (command?.type==='useAbility') {
      const preview=previewGroundArea(session,command,move);
      if (preview)
        return preview.cells.map(cell=>({cell,valid:true,selected:true,reason:null}));
    }
  }
  const cells = ground ?? actionTargets(session, action, move).map(unit => unit.cell);
  if (selected && !cells.some(cell => cell.x === selected.x && cell.y === selected.y)) cells.push(selected);
  const overlays=cells.map(cell => {
    const command = actionCommand(session, action, cell, move);
    const preview = command ? move && command.type==='useAbility' ? previewTacticalPlan(session.state,move,command,session.catalog) : session.preview(command) : null;
    return { cell, valid: preview?.ok === true,
      selected: cell.x === selected?.x && cell.y === selected.y,
      reason: preview?.ok ? null : preview?.reason ?? 'missingTarget' };
  });
  return action===DIMENSION_DOOR.id ? overlays.filter(entry=>entry.valid || entry.selected) : overlays;
}
