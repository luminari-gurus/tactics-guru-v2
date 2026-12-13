import type { CellPosition, ContentCatalog, MapRecord } from '../content/types';
import { manhattanDistance } from './targeting';

/** A center and its four cardinal neighbors, in stable row order. A blocked
 * center cannot seed an area. The cross never includes wall/void tiles. */
export function clippedCardinalCross(map:MapRecord,catalog:ContentCatalog,center:CellPosition):CellPosition[] {
  const cells=map.cells.filter(tile=>tile.terrainId!=='void' &&
    !catalog.terrains[tile.terrainId].blocksLineOfSight && manhattanDistance(tile,center)<=1);
  if (!cells.some(tile=>manhattanDistance(tile,center)===0)) return [];
  return cells.sort((a,b)=>a.y-b.y || a.x-b.x).map(({x,y})=>({x,y}));
}
