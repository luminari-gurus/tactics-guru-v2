import type { AssetId, ContentCatalog, MapId } from '../content/types';
import { projectTile, tileDepth, tileFaces, TILE_HEIGHT, TILE_WIDTH, type Bounds, type Tile } from './iso';
import { faceContainsPoint } from './picking';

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

/** Convex, clockwise in screen coordinates. Excludes the ground shadow. */
export const SANDSTONE_OUTLINE = [[-24, 3], [-18, -12], [-7, -23], [9, -21], [23, -9], [26, 4], [9, 13], [-12, 12]] as const;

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
  const overlaps = regions.some(bounds => point.x + bounds.left < unit.art.right
    && point.x + bounds.right > unit.art.left
    && point.y + bounds.top < unit.art.bottom
    && point.y + bounds.bottom > unit.art.top);
  if (!overlaps || tile.desertLandmark === 'cactus') return overlaps;

  // The rectangle check covers both axis-aligned separating axes. For each
  // sandstone edge, test the box corner furthest toward the polygon interior.
  return SANDSTONE_OUTLINE.every(([x, y], i) => {
    const [nextX, nextY] = SANDSTONE_OUTLINE[(i + 1) % SANDSTONE_OUTLINE.length];
    const dx = nextX - x;
    const dy = nextY - y;
    const cornerX = dy > 0 ? unit.art.left : unit.art.right;
    const cornerY = dx > 0 ? unit.art.bottom : unit.art.top;
    return dx * (cornerY - point.y - y) - dy * (cornerX - point.x - x) > 0;
  });
}

/** Raised terrain to fade so a fully hidden tile's highlight can be seen. A tile
 * with any part of its middle still in view keeps its foreground solid. */
export function terrainHidingTile<T extends Tile & { readonly depth: number }>(tile: Tile & { readonly depth: number }, raised: readonly T[]): T[] {
  const center = projectTile(tile);
  const covers = (front: T, dx: number, dy: number) => front.depth > tile.depth
    && Object.values(tileFaces(front)).some(face => faceContainsPoint(face, { x: center.x + dx, y: center.y + dy }));
  const dx = TILE_WIDTH / 4, dy = TILE_HEIGHT / 4;
  const hidden = [[0, 0], [dx, 0], [-dx, 0], [0, dy], [0, -dy]].every(([x, y]) => raised.some(front => covers(front, x, y)));
  return hidden ? raised.filter(front => covers(front, 0, 0)) : [];
}
