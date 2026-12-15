import type { CellPosition, ContentCatalog } from '../content/types';
import { battleLineOfSightBlocked } from './battleTerrain';
import { manhattanDistance } from './targeting';
import type { BattleState } from './types';

export const DIMENSION_DOOR_RULES=Object.freeze({rangeMin:1,rangeMax:4,usesPerBattle:1} as const);

/** Pure self-only landing plan. The future issued runtime will commit one
 * standard action and immediately use normal initiative advancement. */
export function planDimensionDoor(state:BattleState,catalog:ContentCatalog,casterId:number,to:CellPosition,spent:boolean) {
  if (state.outcome!=='ongoing') return {ok:false,reason:'battleOver'} as const;
  const caster=state.units.find(unit=>unit.id===casterId);
  if (!caster) return {ok:false,reason:'unknownUnit'} as const;
  if (caster.hp<=0) return {ok:false,reason:'unitDefeated'} as const;
  if (state.initiative[state.activeIndex]!==caster.id) return {ok:false,reason:'notActiveUnit'} as const;
  if (caster.side!=='player' || caster.defId!=='mage') return {ok:false,reason:'abilityNotOwned'} as const;
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'} as const;
  if (spent) return {ok:false,reason:'useExhausted'} as const;
  const map=catalog.maps[state.mapId];
  if (!Number.isSafeInteger(to.x) || !Number.isSafeInteger(to.y) ||
      to.x<0 || to.y<0 || to.x>=map.width || to.y>=map.height) return {ok:false,reason:'outOfBounds'} as const;
  const distance=manhattanDistance(caster.cell,to);
  if (distance===0) return {ok:false,reason:'sameCell'} as const;
  if (distance>DIMENSION_DOOR_RULES.rangeMax) return {ok:false,reason:'outOfRange'} as const;
  const landing=map.cells.find(cell=>manhattanDistance(cell,to)===0);
  if (!landing || landing.terrainId==='void' || !catalog.terrains[landing.terrainId].walkable)
    return {ok:false,reason:'notWalkable'} as const;
  if (state.units.some(unit=>unit.hp>0 && manhattanDistance(unit.cell,to)===0)) return {ok:false,reason:'occupied'} as const;
  if (catalog.terrains[landing.terrainId].blocksLineOfSight || battleLineOfSightBlocked(catalog,state,caster.cell,to))
    return {ok:false,reason:'blockedLos'} as const;
  return {ok:true,casterId,from:{...caster.cell},to:{x:to.x,y:to.y},
    action:{hasActed:true,hasMoved:caster.hasMoved},endTurn:true,spent:true} as const;
}
