import type { CellPosition, ContentCatalog } from '../content/types';
import { clippedCardinalCross } from './groundFootprint';
import { lineCellsBetween, lineOfSightBlocked, manhattanDistance } from './targeting';
import type { BattleState, UnitState } from './types';

export const SOLID_FOG_RULES=Object.freeze({rangeMin:1,rangeMax:5,duration:2,usesPerBattle:1} as const);
export type SolidFogCast={
  readonly casterId:number;
  readonly castRound:number;
  readonly center:CellPosition;
};

export const solidFogCells=clippedCardinalCross;

/** Called after command shape, active Mage and learned-profile checks. The
 * center may be occupied. The plan spends only the action and has no RNG. */
export function planSolidFog(state:Pick<BattleState,'mapId'|'round'>,catalog:ContentCatalog,
  caster:UnitState,center:CellPosition,spent:SolidFogCast|undefined) {
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'} as const;
  if (spent) return {ok:false,reason:'useExhausted'} as const;
  const map=catalog.maps[state.mapId];
  if (center.x<0 || center.y<0 || center.x>=map.width || center.y>=map.height)
    return {ok:false,reason:'outOfBounds'} as const;
  const distance=manhattanDistance(caster.cell,center);
  if (distance<SOLID_FOG_RULES.rangeMin || distance>SOLID_FOG_RULES.rangeMax)
    return {ok:false,reason:'outOfRange'} as const;
  if (lineOfSightBlocked(catalog,state.mapId,caster.cell,center)) return {ok:false,reason:'blockedLos'} as const;
  const cells=solidFogCells(map,catalog,center);
  if (!cells.length) return {ok:false,reason:'blockedFogCenter'} as const;
  const cast:SolidFogCast={casterId:caster.id,castRound:state.round,center:{...center}};
  return {ok:true,cells,cast,action:{hasActed:true,hasMoved:caster.hasMoved}} as const;
}

/** Occupied or skipped caster slots count equally. Keep the spent marker
 * separately after cloud expiry. Terminal battles never retain effects. */
export function solidFogActive(state:Pick<BattleState,'round'|'initiative'|'activeIndex'|'outcome'>,cast:SolidFogCast) {
  const slot=state.initiative.indexOf(cast.casterId), age=state.round-cast.castRound;
  if (state.outcome!=='ongoing' || slot<0) return false;
  return age===0 && state.activeIndex>=slot ||
    age>0 && age<SOLID_FOG_RULES.duration ||
    age===SOLID_FOG_RULES.duration && state.activeIndex<slot;
}

/** Orthogonal neighbors and self bypass only the fog, never the base LOS
 * test. Include both endpoints in a longer ray. Canonical direction removes
 * any interpolation asymmetry without changing the ordinary terrain test. */
export function solidFogBlocksSight(from:CellPosition,to:CellPosition,cloud:readonly CellPosition[]) {
  if (!cloud.length || manhattanDistance(from,to)<=1) return false;
  const swap=from.y>to.y || from.y===to.y && from.x>to.x;
  const ray=[from,...(swap?lineCellsBetween(to,from):lineCellsBetween(from,to)),to];
  return cloud.some(tile=>ray.some(cell=>manhattanDistance(tile,cell)===0));
}

/** Run once on a legal edge before budget comparison, with the affected tile
 * sets together. Ice and fog overlap without multiplying the penalty. */
export function difficultTerrainEntryCost(edge:number,destination:CellPosition,...areas:readonly (readonly CellPosition[])[]) {
  return areas.some(area=>area.some(tile=>manhattanDistance(tile,destination)===0)) ? edge*2 : edge;
}
