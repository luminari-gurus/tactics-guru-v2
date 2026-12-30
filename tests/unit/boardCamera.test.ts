import { afterEach, describe, expect, it, vi } from 'vitest';
import { battleCatalog } from '../../src/content/catalog';
import { createBattle } from '../../src/domain/turns';
import { BoardRenderer } from '../../src/phaser/BoardRenderer';
import { UNIT_ART, UNIT_SPRITE_CANVAS } from '../../src/geometry/canopy';
import { fitBoard, projectTile, tileDepth, type BoardRegion } from '../../src/geometry/iso';
import { MAX_ZOOM } from '../../src/geometry/picking';

vi.mock('phaser', () => ({ default: {} }));

const bounds = { left: -488, right: 480, top: -49.5, bottom: 472 };
const region = (height: number, width = 390): BoardRegion => ({ x: 0, y: 100, width, height });

/** Exercise the real camera methods without constructing Phaser's display objects. */
function camera() {
  const viewport = { innerWidth: 390, innerHeight: 1000 };
  vi.stubGlobal('window', viewport);
  const transform = { x: 0, y: 0, scale: 1 };
  const root = {
    setPosition(x: number, y: number) { Object.assign(transform, { x, y }); return this; },
    setScale(scale: number) { transform.scale = scale; return this; },
  };
  const renderer: BoardRenderer = Object.assign(Object.create(BoardRenderer.prototype), {
    bounds, root,
    view: { x: 0, y: 0, scale: 1 },
    navigationView: { x: 0, y: 0, scale: 1 },
    viewport: { width: 1, height: 1 },
    region: { x: 0, y: 0, width: 1, height: 1 },
    fitScale: 1,
    effectLabels: [], effect: null, healthBars: new Map(),
  });
  return { renderer, transform, viewport };
}

afterEach(() => vi.unstubAllGlobals());

describe('battle camera layout constraints', () => {
  it('centers a real viewport refit after the layout caps a larger saved zoom', () => {
    const { renderer, transform, viewport } = camera();
    renderer.fit(390, 1000, region(240));
    renderer.resetView();
    renderer.zoom(MAX_ZOOM, { x: 195, y: 220 });
    const savedScale = transform.scale;
    expect(savedScale).toBeCloseTo(fitBoard(bounds, region(240)).scale * MAX_ZOOM, 8);

    renderer.fit(390, 1000, region(80));
    expect(transform.scale).toBeCloseTo(fitBoard(bounds, region(80)).scale * MAX_ZOOM, 8);
    expect(transform.scale).toBeLessThan(savedScale);

    // Resize without navigating again, keeping the pre-clamp navigation intent.
    viewport.innerWidth = 391;
    const resized = region(80, 391);
    renderer.fit(391, 1000, resized);
    expect(transform.scale).toBeCloseTo(fitBoard(bounds, resized).scale * MAX_ZOOM, 8);
    expect(transform.y + (bounds.top + bounds.bottom) / 2 * transform.scale)
      .toBeCloseTo(resized.y + resized.height / 2, 8);
    expect(transform.x + (bounds.left + bounds.right) / 2 * transform.scale)
      .toBeCloseTo(resized.x + resized.width / 2, 8);
  });

  it('restores the saved view after repeated temporary HUD size changes', () => {
    const { renderer, transform } = camera();
    renderer.fit(390, 1000, region(80));
    renderer.resetView();
    const saved = { ...transform };
    for (let cycle = 0; cycle < 3; cycle++) {
      renderer.fit(390, 1000, region(240));
      expect(transform.scale).toBeGreaterThan(saved.scale);
      renderer.fit(390, 1000, region(80));
      expect(transform).toEqual(saved);
    }
  });
});

it('fades raised sandstone over a living unit and restores opacity when it moves clear or dies', () => {
  const { renderer } = camera();
  const tile = (x: number, y: number, elevation = 0) => ({ x, y, elevation, depth: tileDepth({ x, y }, 7) });
  const { width, height, anchor } = UNIT_SPRITE_CANVAS;
  const battle = createBattle('map:forest_ruins', 1, battleCatalog);
  if (!battle.ok) throw Error(battle.reason);
  const unit = battle.state.units[0];
  const setAlpha = vi.fn();
  Object.assign(renderer, {
    raisedTerrain: [],
    hidingTerrain: new Map(),
    landmarks: [{ tile: { ...tile(3, 3, 1), desertLandmark: 'sandstone' }, image: { setAlpha } }],
    byCell: new Map([['1,2', tile(1, 2)], ['2,2', tile(2, 2)]]),
    images: new Map([[unit.id, {
      originX: anchor.x / width, originY: anchor.y / height,
      displayWidth: UNIT_ART.width, displayHeight: UNIT_ART.height,
    }]]),
  });
  const update = (x: number, hp: number) => renderer['updateTerrainOcclusion']({
    ...battle.state, units: [{ ...unit, cell: { x, y: 2 }, hp }],
  });

  update(1, 1);
  update(2, 1);
  // Mid-step the snapshot still has the old cell, but the sprite has cleared the rock.
  renderer['moving'] = { unitId: unit.id, point: projectTile(tile(1.5, 2)), depth: tile(1, 2).depth };
  update(2, 1);
  renderer['moving'] = null;
  update(1, 1);
  update(2, 1);
  update(2, 0);
  expect(setAlpha.mock.calls).toEqual([[1], [0.35], [1], [1], [0.35], [1]]);
});
