import { expect, it } from 'vitest';
import { BOSS_SPRITE_CANVAS, BOSS_UNIT_ART, CANOPY_ART, UNIT_ART, UNIT_SPRITE_CANVAS, canopyAlphas, canopyBounds, canopyOccludes, unitArtSize, unitBounds, unitOverlayOffsets } from '../../src/geometry/canopy';
import { HEALTH_BAR } from '../../src/phaser/healthBar';

it('only fades a nearer canopy overlapping the unit art, independent of elevation depth', () => {
  const tree = { x: 1, y: 1, elevation: 0 };
  const behind = { x: 0, y: 1, elevation: 0 };
  const art = unitBounds(behind, { x: 0.5, y: 0.95 });
  expect(canopyOccludes(tree, behind, art, 12)).toBe(true);
  expect(canopyOccludes(tree, { x: 2, y: 1, elevation: 0 }, art, 12)).toBe(false);
  expect(canopyOccludes(tree, behind, { left: 1000, right: 1040, top: 0, bottom: 50 }, 12)).toBe(false);
  expect(canopyOccludes({ ...tree, elevation: 2 }, behind, art, 12)).toBe(true);
});

it('keeps a living unit readable however many tree crowns stack in front of it', () => {
  const stand = (x: number, y: number) => {
    const tile = { x, y, elevation: 0 };
    return { tile, art: unitBounds(tile, { x: 0.5, y: 0.95 }) };
  };
  // Trees fill the south-east corner, as in the #417 Forest Elite battlefield.
  const trees = [[8, 7], [9, 6], [9, 7], [10, 6], [10, 7], [2, 2]].map(([x, y]) => ({ x, y, elevation: 0 }));
  /** Foliage opacity over the most covered point, and the share of the art above the cap. */
  const cover = (alphas: readonly number[], unit: ReturnType<typeof stand>) => {
    let most = 0, over = 0, points = 0;
    for (let x = unit.art.left; x <= unit.art.right; x += 1) for (let y = unit.art.top; y <= unit.art.bottom; y += 1) {
      const clear = trees.reduce((share, tree, i) => {
        const { left, right, top, bottom } = canopyBounds(tree);
        const inside = ((2 * x - left - right) / (right - left)) ** 2 + ((2 * y - top - bottom) / (bottom - top)) ** 2 <= 1;
        return inside && canopyOccludes(tree, unit.tile, unit.art, 12) ? share * (1 - alphas[i]) : share;
      }, 1);
      most = Math.max(most, 1 - clear); points++;
      if (1 - clear > CANOPY_ART.fadedAlpha + 1e-10) over++;
    }
    return { most, over: over / points };
  };
  const single = stand(1, 2), grunt = stand(8, 6), archer = stand(9, 5);
  const expectReadable = (alphas: readonly number[], unit: ReturnType<typeof stand>) => {
    expect(cover(alphas, unit).over).toBeLessThan(0.02);
    expect(cover(alphas, unit).most).toBeLessThan(0.5);
  };
  expect(canopyAlphas(trees, [single], 12)).toEqual([1, 1, 1, 1, 1, expect.closeTo(CANOPY_ART.fadedAlpha, 10)]);
  // One fixed fade per tree is the defect: overlapping crowns exceed the cap.
  const fixed = cover(trees.map(() => CANOPY_ART.fadedAlpha), grunt);
  expect(fixed.most).toBeGreaterThan(0.55);
  expect(fixed.over).toBeGreaterThan(0.1);
  expectReadable(canopyAlphas(trees, [grunt], 12), grunt);
  expect(canopyAlphas(trees, [grunt], 12).at(-1)).toBe(1);
  // A tree in front of two units uses the deeper stack, so both stay readable.
  const shared = canopyAlphas(trees, [grunt, archer], 12);
  for (const unit of [grunt, archer]) expectReadable(shared, unit);
  expect(canopyAlphas(trees, [], 12)).toEqual(trees.map(() => 1));
});

it('uses the canonical foot anchor to bound sprite art and does not fade for trunk-only overlap', () => {
  expect(unitBounds({ x: 0, y: 0, elevation: 0 }, { x: 0.5, y: 0.95 })).toEqual({ left: -20, right: 20, top: -47.5, bottom: 2.5 });
  expect(canopyBounds({ x: 0, y: 0, elevation: 0 }).bottom).toBeLessThan(0);
  expect(canopyOccludes({ x: 1, y: 1, elevation: 0 }, { x: 0, y: 1, elevation: 0 }, { left: -5, right: 5, top: 35, bottom: 40 }, 12)).toBe(false);
});

it('sizes ordinary sprites at 40×50 and bosses at native 60×75 without extra stretch', () => {
  expect(unitArtSize({ runtimeWidth: UNIT_SPRITE_CANVAS.width, runtimeHeight: UNIT_SPRITE_CANVAS.height })).toEqual(UNIT_ART);
  expect(unitArtSize({ runtimeWidth: BOSS_SPRITE_CANVAS.width, runtimeHeight: BOSS_SPRITE_CANVAS.height })).toEqual(BOSS_UNIT_ART);
  expect(BOSS_UNIT_ART).toEqual({ width: 60, height: 75 });
  expect(BOSS_SPRITE_CANVAS.anchor).toEqual({ x: 48, y: 114 });
  const ordinary = unitBounds({ x: 0, y: 0, elevation: 0 }, { x: 0.5, y: 0.95 });
  const boss = unitBounds({ x: 0, y: 0, elevation: 0 }, { x: 0.5, y: 0.95 }, BOSS_UNIT_ART);
  expect(boss).toEqual({
    left: ordinary.left * 1.5, right: ordinary.right * 1.5,
    top: ordinary.top * 1.5, bottom: ordinary.bottom * 1.5,
  });
});

it('derives taller overlay offsets from per-unit board height and keeps health bars at the foot', () => {
  expect(unitOverlayOffsets()).toEqual({ chest: -28, result: -54, damage: -64, defeat: -88 });
  expect(unitOverlayOffsets(UNIT_ART.height)).toEqual(unitOverlayOffsets());
  expect(unitOverlayOffsets(BOSS_UNIT_ART.height)).toEqual({ chest: -42, result: -81, damage: -96, defeat: -132 });
  expect(HEALTH_BAR.offsetY).toBe(10);
});
