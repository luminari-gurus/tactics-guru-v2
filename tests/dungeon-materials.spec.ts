import type { Page } from '@playwright/test';
import { expect, railTest as test } from './helpers/startupDiagnostics';
import { playCommand, readSession } from './helpers/battlePolicy';
import { atCell, checkedDungeon, dungeonGroundVictoryBoundary } from './helpers/dungeonFixtures';
import { DUNGEON_OUTCOME_TIMEOUT_MS, expectDungeonResumed, dungeonSnapshot, openSavedDungeon, walkDungeon } from './helpers/dungeonTraversal';
import { currentFloor, DUNGEON_MATERIAL_LOOT, DUNGEON_VICTORY_RECOVERY, floorMap, freshLocalDungeon, readDungeon, type DungeonState } from '../src/domain/dungeon';
import { poiCell } from '../src/domain/exploration';
import { encodeDungeon } from '../src/domain/dungeonSaveEnvelope';
import { freshRunStats } from '../src/domain/runStats';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { ACCOUNT_INVENTORY_KEYS } from '../src/persistence/accountStorage';

/** The real contact/victory witness from the ground-loot suite, as a signed-out saved dungeon with material drops on. */
async function loadMaterialBoundary(page: Page, seed = 28) {
  const witness = dungeonGroundVictoryBoundary(seed);
  if (!witness) throw Error(`Missing real contact/victory boundary for seed ${seed}`);
  const snapshot = checkedDungeon(readDungeon({ ...witness.snapshot, stats: freshRunStats('since-upgrade'),
    victoryRecovery: DUNGEON_VICTORY_RECOVERY, materialLoot: DUNGEON_MATERIAL_LOOT }));
  const encoded = encodeDungeon(snapshot); if (!encoded.ok) throw Error(encoded.reason);
  await page.addInitScript(({ keys, accountKeys, text, marker }) => {
    if (window !== window.top || sessionStorage.getItem(marker)) return;
    localStorage.setItem(keys.primary, text); localStorage.removeItem(keys.backup);
    localStorage.removeItem(accountKeys.primary); localStorage.removeItem(accountKeys.backup);
    sessionStorage.setItem(marker, '1');
  }, { keys: DUNGEON_KEYS, accountKeys: ACCOUNT_INVENTORY_KEYS, text: encoded.text, marker: `test:material-fixture:${crypto.randomUUID()}` });
  await page.goto('./?game=dungeon'); await expectDungeonResumed(page);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect((await readSession(page)).state).toEqual(snapshot.activeBattle);
  return { ...witness, snapshot };
}
const account = (page: Page) => page.evaluate(key => {
  const text = localStorage.getItem(key);
  return text ? JSON.parse(text).inventory as { materials: { materialId: string; quantity: number }[]; pickups: unknown[] } : null;
}, ACCOUNT_INVENTORY_KEYS.primary);
const savedPile = (page: Page) => page.evaluate(key => {
  const state = JSON.parse(localStorage.getItem(key)!).payload as DungeonState;
  return state.floors[state.depth - 1].loot?.[0]?.materials ?? null;
}, DUNGEON_KEYS.primary);

test('a won contact drops biome materials that auto-collect gathers into the account exactly once', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page }, info) => {
  const witness = await loadMaterialBoundary(page), entry = witness.snapshot.encounterEntry!;
  await playCommand(page, witness.command);
  await expect(page.locator('#dungeon-map')).toBeVisible({ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
  await expect.poll(async () => (await dungeonSnapshot(page)).phase).toBe('ready');
  const pile = currentFloor(await dungeonSnapshot(page)).loot![0].materials!;
  expect(pile.length).toBeGreaterThan(0);
  expect(pile.every(drop => drop.remaining === drop.quantity)).toBe(true);
  // The real post-victory automatic step walks onto the pile, then the account claim settles it.
  await expect.poll(async () => currentFloor(await dungeonSnapshot(page)).position).toBe(entry.contact);
  await expect.poll(() => savedPile(page)).toEqual(pile.map(drop => ({ ...drop, remaining: 0 })));
  const gathered = await account(page);
  expect(gathered?.materials).toEqual(pile.map(({ materialId, quantity }) => ({ materialId, quantity }))
    .sort((a, b) => a.materialId < b.materialId ? -1 : 1));
  expect(gathered?.pickups).toHaveLength(1);
  await expect(page.locator('.dungeon-loot-status')).toContainText('Gathered');
  expect(JSON.stringify((await dungeonSnapshot(page)).ownership)).not.toContain('material:');
  await page.reload(); await expectDungeonResumed(page);
  await expect.poll(() => account(page)).toEqual(gathered);
  expect(await savedPile(page)).toEqual(pile.map(drop => ({ ...drop, remaining: 0 })));
  await info.attach('material-pickup', { body: JSON.stringify({ entry, pile, gathered }), contentType: 'application/json' });
});

/** A fresh local dungeon with the party one open step from a gathering node, far from every encounter. */
function besideNode() {
  for (let seed = 0; seed < 200; seed++) {
    const fresh = freshLocalDungeon(`gather-browser-${seed}`, seed), floor = currentFloor(fresh), map = floorMap(floor.descriptor);
    const far = (cell: number) => floor.exploration.pois.every(poi => {
      const at = poiCell(poi, map.width);
      return Math.abs(at % map.width - cell % map.width) + Math.abs(Math.floor(at / map.width) - Math.floor(cell / map.width)) > 4;
    });
    for (const node of floor.nodes ?? []) {
      const stairs = [floor.descriptor.upstairs, floor.descriptor.downstairs];
      const beside = [node.cell - map.width, node.cell + map.width, ...(node.cell % map.width ? [node.cell - 1] : []),
        ...((node.cell + 1) % map.width ? [node.cell + 1] : [])]
        .find(cell => cell >= 0 && cell < map.cells.length && map.cells[cell] && !stairs.includes(cell) && far(cell) && far(node.cell));
      if (beside !== undefined) return { state: checkedDungeon(readDungeon(atCell(fresh, beside))), node };
    }
  }
  throw Error('No gathering node fixture');
}
const savedNode = (page: Page, id: string) => page.evaluate(({ key, id }) => {
  const state = JSON.parse(localStorage.getItem(key)!).payload as DungeonState;
  return state.floors.flatMap(floor => floor.nodes ?? []).find(node => node.id === id)?.materials ?? null;
}, { key: DUNGEON_KEYS.primary, id });

test('stepping onto a gathering node harvests it into the account once', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page }, info) => {
  const { state, node } = besideNode();
  await openSavedDungeon(page, state);
  await expect(page.locator(`#dungeon-map [data-cell="${node.cell}"][data-node]`)).toHaveText('✿');
  await walkDungeon(page, node.cell, info.project.name.includes('webkit') ? 'touch' : 'keyboard');
  const empty = node.materials.map(pile => ({ ...pile, remaining: 0 }));
  await expect.poll(() => savedNode(page, node.id)).toEqual(empty);
  const gathered = await account(page);
  expect(gathered?.materials).toEqual(node.materials.map(({ materialId, quantity }) => ({ materialId, quantity })));
  expect(gathered?.pickups).toHaveLength(1);
  await expect(page.locator('.dungeon-loot-status')).toContainText('Gathered');
  await expect(page.locator(`#dungeon-map [data-cell="${node.cell}"][data-node]`)).toHaveCount(0);
  await page.reload(); await expectDungeonResumed(page);
  await expect.poll(() => account(page)).toEqual(gathered);
  expect(await savedNode(page, node.id)).toEqual(empty);
  await info.attach('gathering-harvest', { body: JSON.stringify({ node, gathered }), contentType: 'application/json' });
});
