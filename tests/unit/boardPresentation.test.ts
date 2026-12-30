import { assert, describe, expect, it } from 'vitest';
import { battleCatalog } from '../../src/content/catalog';
import { desertRunCatalog } from '../../src/content/desertCatalog';
import { battlefieldEncounters } from '../../src/content/encounters';
import { resolveBattlefield } from '../../src/domain/battlefield';
import { buildBoardPresentation, landmarkOccludes, terrainHidingTile } from '../../src/geometry/boardPresentation';
import { UNIT_SPRITE_CANVAS, unitBounds } from '../../src/geometry/canopy';
import { orderTiles, projectTile, tileDepth } from '../../src/geometry/iso';
import { pickTile, screenToBoard } from '../../src/geometry/picking';

describe('authored board presentation', () => {
  it('uses every authored cell and resolves canonical art and anchors for every spawn', () => {
    const before = structuredClone(battleCatalog);
    const board = buildBoardPresentation(battleCatalog, 'map:forest_ruins');
    expect(board.tiles).toHaveLength(144);
    expect(board.tiles.some(tile => tile.desertLandmark)).toBe(false);
    expect(board.occupants.map(unit => unit.unitId)).toEqual(['fighter', 'ranger', 'mage', 'goblin_grunt', 'goblin_archer', 'goblin_grunt']);
    for (const unit of board.occupants) {
      const asset = battleCatalog.assets[unit.assetId];
      expect(asset.kind).toBe('unit-sprite');
      if (asset.kind === 'unit-sprite') expect(unit.anchor).toEqual(asset.anchor);
      expect(unit.tile).toEqual(board.tiles.find(tile => tile.x === unit.tile.x && tile.y === unit.tile.y));
    }
    expect(board.occupants.find(unit => unit.id === 2)?.tile.elevation).toBe(1);
    expect(battleCatalog).toEqual(before);
  });

  it('matches picking painter order with unique nonoverlapping slots for every authored column', () => {
    const board = buildBoardPresentation(battleCatalog, 'map:forest_ruins');
    const ordered = orderTiles(board.tiles);
    expect([...board.tiles].sort((a, b) => a.depth - b.depth)).toEqual(ordered);
    expect(new Set(board.tiles.map(tile => tile.depth)).size).toBe(144);
    for (let i = 1; i < ordered.length; i++) expect(ordered[i].depth - ordered[i - 1].depth).toBeGreaterThanOrEqual(3);
    for (const unit of board.occupants) expect(unit.depth).toBe(unit.tile.depth + 2.5);
  });

  it.each([{ width: 3, height: 7 }, { width: 7, height: 3 }])('preserves depth ties on a $width by $height board', ({ width, height }) => {
    const tiles = Array.from({ length: width * height }, (_, i) => ({ x: i % width, y: Math.floor(i / width), elevation: i % 3 }));
    expect([...tiles].reverse().sort((a, b) => tileDepth(a, height) - tileDepth(b, height))).toEqual(orderTiles(tiles));
    expect(new Set(tiles.map(tile => tileDepth(tile, height))).size).toBe(tiles.length);
  });

  it('preserves visible authored picks through pan and zoom at every elevation', () => {
    const { tiles } = buildBoardPresentation(battleCatalog, 'map:forest_ruins');
    const elevations = new Set<number>();
    for (const tile of tiles) {
      const point = projectTile(tile);
      // Some authored centers are hidden by the solid face of a nearer elevated column.
      const visible = pickTile(tiles, point);
      if (visible === tile) elevations.add(tile.elevation);
      for (const scale of [0.3, 1, 4]) {
        const view = { x: 137, y: -91, scale };
        const screen = { x: view.x + point.x * scale, y: view.y + point.y * scale };
        expect(pickTile(tiles, screenToBoard(screen, view))).toBe(visible);
      }
    }
    expect([...elevations].sort()).toEqual([0, 1, 2]);
  });
});

it('draws both desert landmarks on existing rock cells with stable, seed-dependent placement', () => {
  const layouts = [123, 456, 123].map(seed => {
    const result = resolveBattlefield(battlefieldEncounters[0], seed, desertRunCatalog);
    assert(result.ok);
    const { map } = result;
    const catalog = { ...desertRunCatalog, maps: { ...desertRunCatalog.maps, [map.id]: map } };
    const { tiles, occupants } = buildBoardPresentation(catalog, map.id);
    const landmarks = tiles.filter(tile => tile.desertLandmark);
    expect(landmarks).toEqual(tiles.filter(tile => tile.terrain === 'rock'));
    expect(new Set(landmarks.map(tile => tile.desertLandmark))).toEqual(new Set(['sandstone', 'cactus']));
    expect(occupants.every(unit => !unit.tile.desertLandmark)).toBe(true);
    return landmarks;
  });
  expect(layouts[0]).toEqual(layouts[2]);
  expect(layouts[0]).not.toEqual(layouts[1]);
});

it('names the raised terrain that fully hides a tile, but not terrain that leaves part of it in view', () => {
  const tile = (x: number, y: number, elevation = 0) => ({ x, y, elevation, depth: tileDepth({ x, y }, 7) });
  const behind = tile(2, 2), front = tile(3, 3, 2);
  expect(terrainHidingTile(behind, [front])).toEqual([front]);
  expect(terrainHidingTile(behind, [tile(3, 3, 1)])).toEqual([]);
  expect(terrainHidingTile(behind, [tile(3, 2, 2)])).toEqual([]);
  expect(terrainHidingTile(tile(3, 3), [tile(2, 2, 2)])).toEqual([]);
  expect(terrainHidingTile(tile(2, 2, 2), [front])).toEqual([]);
});

describe('landmark occlusion', () => {
  it('keeps sandstone opaque beside the Dune Archer but fades over its art on raised ground', () => {
    const rock = { x: 3, y: 3, elevation: 0, desertLandmark: 'sandstone' as const };
    const tile = { ...rock, depth: tileDepth(rock, 7) };
    const { anchor, width, height } = UNIT_SPRITE_CANVAS;
    const archer = (y: number) => {
      const cell = { x: 2, y, elevation: 0 };
      const art = unitBounds(cell, { x: anchor.x / width, y: anchor.y / height });
      return { depth: tileDepth(cell, 7), art: { ...art, top: art.top - 2 } };
    };
    expect(landmarkOccludes(tile, archer(3))).toBe(false);
    expect(landmarkOccludes({ ...tile, elevation: 1 }, archer(2))).toBe(true);
  });

  it('requires positive overlap at a sloped sandstone edge and ignores the shadow', () => {
    const tile = { x: 3, y: 3, elevation: 0, depth: 100, desertLandmark: 'sandstone' as const };
    const { x, y } = projectTile(tile);
    const corner = { left: x - 20, right: x - 12, top: y - 23, bottom: y - 18 };
    expect(landmarkOccludes(tile, { depth: 99, art: corner })).toBe(false);
    expect(landmarkOccludes(tile, { depth: 99, art: { ...corner, bottom: y - 17 } })).toBe(true);
    const shadow = { left: x - 19, right: x - 18, top: y + 9, bottom: y + 10 };
    expect(landmarkOccludes(tile, { depth: 99, art: shadow })).toBe(false);
  });

  it.each(['sandstone', 'cactus'] as const)('only fades a foreground %s overlapping unit art', desertLandmark => {
    const tile = { x: 3, y: 3, elevation: 0, depth: 100, desertLandmark };
    const { x, y } = projectTile(tile);
    const art = { left: x - 4, right: x + 4, top: y - 25, bottom: y - 10 };
    expect(landmarkOccludes(tile, { depth: 99, art })).toBe(true);
    expect(landmarkOccludes(tile, { depth: 100, art })).toBe(false);
    expect(landmarkOccludes(tile, { depth: 101, art })).toBe(false);
    expect(landmarkOccludes(tile, { depth: 99, art: { ...art, left: x + 27, right: x + 40 } })).toBe(false);
    expect(landmarkOccludes(tile, { depth: 99, art: { ...art, top: y + 14, bottom: y + 20 } })).toBe(false);
    expect(landmarkOccludes({ ...tile, elevation: 2 }, { depth: 99, art })).toBe(false);
  });
});
