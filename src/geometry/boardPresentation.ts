import type { AssetId, ContentCatalog, MapId } from '../content/types';
import { projectTile, tileDepth, type Bounds, type Tile } from './iso';

export const OCCUPANT_LAYER = 2.5;
export type DesertLandmark = 'sandstone' | 'cactus';

/** Build render data from a validated catalog without owning or changing battle state. */
export function buildBoardPresentation(catalog: ContentCatalog, mapId: MapId) {
  const map = catalog.maps[mapId];
  let rockIndex = 0;
  const tiles = map.cells.map(cell => ({
    x: cell.x, y: cell.y, elevation: cell.elevation, terrain: cell.terrainId,
    surfaceAssetId: catalog.terrains[cell.terrainId].surfaceAssetId,
    depth: tileDepth(cell, map.height),
    // Generated cells are in row-major order. The seed's rock layout also
    // places the cacti, without sampling combat RNG or changing saved maps.
    ...(cell.terrainId === 'rock' ? { desertLandmark: rockIndex++ % 3 === 1 ? 'cactus' : 'sandstone' } : {}),
  } satisfies Tile & { surfaceAssetId: AssetId; depth: number; desertLandmark?: DesertLandmark }));
  const byCell = new Map(tiles.map(tile => [`${tile.x},${tile.y}`, tile]));
  const occupants = map.spawns.map(spawn => {
    const unit = spawn.side === 'heroes' ? catalog.heroes[spawn.unitId] : catalog.enemies[spawn.unitId];
    const asset = catalog.assets[unit.spriteAssetId];
    const tile = byCell.get(`${spawn.x},${spawn.y}`);
    if (!tile || asset.kind !== 'unit-sprite') throw new Error(`Invalid render content for spawn ${spawn.id}`);
    return {
      id: spawn.id, unitId: spawn.unitId, side: spawn.side,
      tile, assetId: unit.spriteAssetId, anchor: { ...asset.anchor },
      depth: tile.depth + OCCUPANT_LAYER,
    };
  });
  return { tiles, occupants };
}

/** Like canopy fading, use the projected solid artwork bounds, not the ground tile.
 * A shadow or grid edge alone is not an occluding obstacle. */
export function landmarkOccludes(
  tile: Tile & { depth: number; desertLandmark?: DesertLandmark },
  unit: { depth: number; art: Bounds },
): boolean {
  if (!tile.desertLandmark || tile.depth <= unit.depth) return false;
  const point = projectTile(tile);
  // Match the solid forms in drawDesertLandmark; omit the translucent shadow.
  const regions = tile.desertLandmark === 'cactus'
    ? [{ left: -6, right: 6, top: -30, bottom: 6 },
      { left: -17, right: 18, top: -20, bottom: -3 }]
    : [{ left: -24, right: 26, top: -23, bottom: 13 }];
  return regions.some(bounds => point.x + bounds.left < unit.art.right
    && point.x + bounds.right > unit.art.left
    && point.y + bounds.top < unit.art.bottom
    && point.y + bounds.bottom > unit.art.top);
}
