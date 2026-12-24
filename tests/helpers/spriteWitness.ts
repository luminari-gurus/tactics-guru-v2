import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import type { ContentCatalog } from '../../src/content/types';
import { cellKey } from '../../src/domain/routes';
import { projectTile, type Tile } from '../../src/geometry/iso';

interface ReportedUnit {
  id: number; unitId: string; side: 'player' | 'enemy'; tile: Tile;
  health: { hp: number; visible: boolean };
  assetId: `asset:${string}`; origin: { x: number; y: number }; display: { width: number; height: number };
}
interface BoardReport {
  region: { x: number; y: number; width: number; height: number };
  transform: { x: number; y: number; scale: number };
  tiles: Tile[];
  units: ReportedUnit[];
}
interface SpritePlacement { png: string; left: number; top: number; width: number; height: number }
/** `match` compares the pattern (-1 to 1). `opacity` is the share of the art's contrast on screen. */
interface SpriteVisibility { match: number; opacity: number }

/** Idle motion lifts the active unit by up to two board units after the last report. */
const BOB_SEARCH = 2;

/** Where the reported board transform puts a unit's art when it stands on `tile`. */
function spritePlacement(report: BoardReport, unit: ReportedUnit, catalog: ContentCatalog, tile: Tile = unit.tile): SpritePlacement {
  const { x, y, scale } = report.transform;
  const foot = projectTile(tile);
  return {
    png: readFileSync(`public${catalog.assets[unit.assetId].runtimePath}`).toString('base64'),
    left: x + (foot.x - unit.origin.x * unit.display.width) * scale,
    top: y + (foot.y - unit.origin.y * unit.display.height) * scale,
    width: unit.display.width * scale, height: unit.display.height * scale,
  };
}

/**
 * Compare the pixels a player sees with a unit's own art. Published coordinates,
 * health bars and hit areas cannot satisfy this check. Use it at desktop size: a
 * phone draws a sprite about 14 pixels wide, too few to recognize its pattern.
 * `screenshot` needs `scale: 'css'` to line up with the reported transform.
 */
async function spriteVisibility(
  page: Page, screenshot: Buffer, placements: readonly SpritePlacement[], scale: number,
): Promise<SpriteVisibility[]> {
  return page.evaluate(async ({ shot, placements, lift }) => {
    const decode = (png: string) => createImageBitmap(
      new Blob([Uint8Array.from(atob(png), char => char.charCodeAt(0))], { type: 'image/png' }));
    const draw = (width: number, height: number, paint: (context: CanvasRenderingContext2D) => void) => {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      paint(context);
      return context.getImageData(0, 0, width, height);
    };
    const bitmap = await decode(shot);
    const screen = draw(bitmap.width, bitmap.height, context => context.drawImage(bitmap, 0, 0));
    const results: { match: number; opacity: number }[] = [];
    for (const { png, left, top, width, height } of placements) {
      const source = await decode(png), originX = Math.floor(left), originY = Math.floor(top);
      const art = draw(Math.ceil(width) + 1, Math.ceil(height) + 1,
        context => context.drawImage(source, left - originX, top - originY, width, height));
      let best = { match: -1, opacity: 0 };
      for (let dy = -lift; dy <= 1; dy++) {
        let count = 0, sumArt = 0, sumSeen = 0, artArt = 0, seenSeen = 0, artSeen = 0;
        for (let y = 0; y < art.height; y++) for (let x = 0; x < art.width; x++) {
          const from = (y * art.width + x) * 4, seenX = originX + x, seenY = originY + y + dy;
          if (art.data[from + 3] < 250) continue;
          // Art outside the viewport is not visible, so it must lower the result.
          const inside = seenX >= 0 && seenY >= 0 && seenX < screen.width && seenY < screen.height;
          const to = (seenY * screen.width + seenX) * 4;
          for (let channel = 0; channel < 3; channel++) {
            const expected = art.data[from + channel], actual = inside ? screen.data[to + channel] : 0;
            count++; sumArt += expected; sumSeen += actual;
            artArt += expected * expected; seenSeen += actual * actual; artSeen += expected * actual;
          }
        }
        const covariance = artSeen - sumArt * sumSeen / count;
        const varianceArt = artArt - sumArt * sumArt / count, varianceSeen = seenSeen - sumSeen * sumSeen / count;
        const spread = Math.sqrt(varianceArt * varianceSeen);
        const match = spread > 0 ? covariance / spread : 0;
        if (match > best.match) best = { match, opacity: covariance / varianceArt };
      }
      results.push(best);
    }
    return results;
  }, { shot: screenshot.toString('base64'), placements: [...placements], lift: Math.ceil(BOB_SEARCH * scale) });
}

/** Every living unit must reach the screen, not only the published board report. */
export async function expectLivingUnitsDrawn(page: Page, catalog: ContentCatalog, screenshotPath: string) {
  const report: BoardReport = JSON.parse((await page.locator('#game').getAttribute('data-battle-report'))!);
  const { region } = report;
  const living = report.units.filter(unit => unit.health.hp > 0);
  const occupied = new Set(living.map(unit => cellKey(unit.tile)));
  // The same art must not register on an empty cell away from every unit.
  const empty = report.tiles.filter(tile => !occupied.has(cellKey(tile))
    && living.every(unit => Math.abs(unit.tile.x - tile.x) + Math.abs(unit.tile.y - tile.y) > 2));
  const control = empty[Math.floor(empty.length / 2)];
  const placements = living.map(unit => spritePlacement(report, unit, catalog));
  const screenshot = await page.screenshot({ scale: 'css', path: screenshotPath });
  const seen = await spriteVisibility(page, screenshot, [
    ...placements, ...living.map(unit => spritePlacement(report, unit, catalog, control)),
  ], report.transform.scale);
  for (const [i, unit] of living.entries()) {
    const label = `${unit.unitId} at ${cellKey(unit.tile)}`, { left, top, width, height } = placements[i];
    expect(unit.health.visible, label).toBe(true);
    expect(left, label).toBeGreaterThanOrEqual(region.x);
    expect(top, label).toBeGreaterThanOrEqual(region.y);
    expect(left + width, label).toBeLessThanOrEqual(region.x + region.width);
    expect(top + height, label).toBeLessThanOrEqual(region.y + region.height);
    // Neighbouring units, a low hill or faded scenery may cover part of the art.
    expect(seen[i].match, label).toBeGreaterThan(0.6);
    expect(seen[i].opacity, label).toBeGreaterThan(0.6);
    expect(seen[living.length + i].match, `${unit.unitId} art on empty ${cellKey(control)}`).toBeLessThan(0.55);
  }
  return living;
}
