import type { CellPosition, ContentCatalog } from '../content/types';
import { activeIceStormCells } from './iceStorm';
import { activeSolidFogCells, difficultTerrainEntryCost, solidFogBlocksSight } from './solidFog';
import { lineOfSightBlocked } from './targeting';
import type { BattleState } from './types';

/** Preserve terrain LOS and apply the same symmetric fog test for every side. */
export function battleLineOfSightBlocked(catalog:ContentCatalog,state:BattleState,from:CellPosition,to:CellPosition,
  fog=activeSolidFogCells(state,catalog)):boolean {
  return lineOfSightBlocked(catalog,state.mapId,from,to) || solidFogBlocksSight(from,to,fog);
}

/** Build once per search; only the entered tile is charged. */
export function battleEntryCost(state:BattleState,catalog:ContentCatalog,fog=activeSolidFogCells(state,catalog)) {
  const ice=activeIceStormCells(state,catalog);
  return fog.length || ice.length
    ? (edge:number,destination:CellPosition)=>difficultTerrainEntryCost(edge,destination,fog,ice)
    : undefined;
}
