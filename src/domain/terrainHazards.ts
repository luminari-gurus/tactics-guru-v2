import type { CellPosition, ContentCatalog, MapCell, MapRecord, TerrainHazard, TerrainHazardTrigger } from '../content/types';

/** One resolved hazard hook: the tile, the lifecycle trigger that fired, and its fixed damage. */
export type TerrainHazardHit = {
  readonly cell: CellPosition;
  readonly trigger: TerrainHazardTrigger;
  readonly damage: number;
};

const tileKey = (cell: CellPosition): string => `${cell.x},${cell.y}`;
function tileMap(map: MapRecord): Map<string, MapCell> {
  return new Map(map.cells.map(cell => [tileKey(cell), cell] as const));
}
function hazardAt(cell: CellPosition, tiles: ReadonlyMap<string, MapCell>, catalog: ContentCatalog): TerrainHazard | null {
  const tile = tiles.get(tileKey(cell));
  return tile ? catalog.terrains[tile.terrainId].hazard ?? null : null;
}

/**
 * Crossing and entry hooks for an accepted move path, in path order. Every
 * intermediate hazard cell fires `crossing` once and the destination fires
 * `entry` once; the origin never fires and a destination is never also crossed.
 * A hazard-free path yields an empty list.
 */
export function pathHazardHits(path: readonly CellPosition[], map: MapRecord, catalog: ContentCatalog): TerrainHazardHit[] {
  const tiles = tileMap(map);
  const hits: TerrainHazardHit[] = [];
  for (let index = 1; index < path.length; index++) {
    const hazard = hazardAt(path[index], tiles, catalog);
    const trigger: TerrainHazardTrigger = index === path.length - 1 ? 'entry' : 'crossing';
    if (hazard?.triggers.includes(trigger)) hits.push({ cell: { ...path[index] }, trigger, damage: hazard.damage });
  }
  return hits;
}

/** The end-of-turn hook for a living unit occupying a hazard cell, or null when inert. */
export function endOfTurnHazard(unit: { readonly cell: CellPosition; readonly hp: number },
  map: MapRecord, catalog: ContentCatalog): TerrainHazardHit | null {
  if (unit.hp <= 0) return null;
  const hazard = hazardAt(unit.cell, tileMap(map), catalog);
  return hazard?.triggers.includes('endOfTurn') ? { cell: { ...unit.cell }, trigger: 'endOfTurn', damage: hazard.damage } : null;
}