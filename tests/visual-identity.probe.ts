import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, TestInfo } from '@playwright/test';
import { BattleSession } from '../src/app/BattleSession';
import { acceptDungeonBattle, dungeonBattle, freshDungeon, startDungeonBattle } from '../src/domain/dungeon';
import { appendRunRecord, emptyRunRecords, type RunRecord } from '../src/domain/runRecords';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { encodeRunRecords, RUN_RECORD_KEYS } from '../src/persistence/runRecordsStorage';
import { expect, test, type Page } from './helpers/dungeonEntropy';
import { installRailControls } from './helpers/forceRailControls';
import { atEncounter, checkedDungeon, dungeonCapacityFixture, savedBiomeEncounter } from './helpers/dungeonFixtures';
import { openDungeonInventory, openSavedDungeon } from './helpers/dungeonTraversal';
import { menuFixture } from './helpers/menuFixtures';

// Each test photographs one group from the inventory in docs/visual-identity.md.
const output = process.env.IDENTITY_OUT ?? 'tmp/identity';
/** Optional stylesheet laid over the running game, used to compare candidate directions. */
const overlay = process.env.IDENTITY_CSS;

async function shot(page: Page, info: TestInfo, name: string) {
  if (overlay) await page.addStyleTag({ content: readFileSync(overlay, 'utf8') });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  const folder = join(output, info.project.name);
  mkdirSync(folder, { recursive: true });
  await page.screenshot({ path: join(folder, `${name}.png`) });
}
const press = (target: Locator, touch: boolean) => touch ? target.tap() : target.click();
const menuButton = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** Forest Elite after nine held turns: three heroes and three goblins close together among trees. */
function busyBattle() {
  const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('forest-elite-visibility', 41), 1)));
  const { catalog, battlefield, state } = dungeonBattle(entry)!;
  const battle = new BattleSession(catalog, state, state.seed, undefined, true, battlefield);
  while (battle.state.commandCount < 9 || battle.phase !== 'player') {
    if (battle.phase === 'player') battle.prepare({ type: 'endTurn', unitId: battle.active.id });
    const step = battle.phase === 'player' ? battle.confirm() : battle.nextEnemy();
    if (!step) throw Error('The busy battle fixture stalled');
    battle.finishPresentation(step.token);
  }
  return checkedDungeon(acceptDungeonBattle(entry, battle.state));
}

function journeys() {
  const at = Date.UTC(2026, 10, 11, 12);
  const base: RunRecord = { mode: 'dungeon', id: 'ivy-ruins', outcome: 'defeat', recordedAt: at, battlesWon: 11, floorsCleared: 3, deepestFloor: 4,
    stats: { version: 2, coverage: 'whole-run', timeCoverage: 'whole-run', enemiesKilled: 47, movesTaken: 612, activeMs: 3_661_000 } };
  let records = appendRunRecord(emptyRunRecords(), base);
  records = appendRunRecord(records, { ...base, id: 'salt-road', outcome: 'abandoned', recordedAt: at + 90_000_000, battlesWon: 6, floorsCleared: 2, deepestFloor: 3 });
  const encoded = encodeRunRecords(records);
  if (!encoded) throw Error('Invalid records fixture');
  return encoded;
}

test('main menu', async ({ page }, info) => {
  await page.goto('./');
  await expect(menuButton(page, 'New Game')).toBeVisible();
  await expect(page.locator('.menu-title img')).toBeVisible();
  await shot(page, info, 'menu-fresh');
  await page.evaluate(({ key, text }) => localStorage.setItem(key, text), { key: DUNGEON_KEYS.primary, text: menuFixture('dungeon') });
  await page.reload();
  await expect(menuButton(page, 'Continue')).toBeEnabled();
  await expect(page.locator('.menu-title img')).toBeVisible();
  await menuButton(page, 'Continue').focus();
  await shot(page, info, 'menu-saved');
});

test('saves and recovery', async ({ page, isMobile }, info) => {
  await page.addInitScript(({ key, text }) => localStorage.setItem(key, text), { key: DUNGEON_KEYS.primary, text: menuFixture('dungeon') });
  await page.goto('./');
  await press(menuButton(page, 'New Game'), isMobile);
  await expect(page.getByRole('dialog')).toBeVisible();
  await shot(page, info, 'save-replace');
  await page.evaluate(key => localStorage.setItem(key, '{broken'), DUNGEON_KEYS.primary);
  await page.goto('./?game=dungeon&entry=recovery');
  await expect(page.getByRole('dialog')).toBeVisible({ timeout: 60_000 });
  await shot(page, info, 'save-recovery');
});

test('settings', async ({ page, isMobile }, info) => {
  await page.goto('./');
  await press(menuButton(page, 'Settings'), isMobile);
  await shot(page, info, 'settings');
  await page.locator('.menu-dialog [data-combat-pace]').scrollIntoViewIfNeeded();
  await shot(page, info, 'settings-lower');
});

test('records and leaderboards', async ({ page, isMobile }, info) => {
  await page.addInitScript(({ key, text }) => localStorage.setItem(key, text), { key: RUN_RECORD_KEYS.primary, text: journeys() });
  await page.goto('./');
  await press(menuButton(page, 'Hall of Records'), isMobile);
  await expect(page.getByRole('list', { name: 'Recent journeys' })).toBeVisible();
  await shot(page, info, 'records-local');
  // A sign-in link that lost its code opens the account form with its error, without a request.
  await page.goto('./?account=verify');
  await expect(page.locator('.player-account input[type=email]')).toBeVisible();
  await shot(page, info, 'account-signed-out');
  await page.evaluate(() => sessionStorage.setItem('tactics-guru:defeat-summary', JSON.stringify({ mode: 'dungeon', id: 'ivy-ruins', outcome: 'defeat',
    recordedAt: 100, battlesWon: 11, floorsCleared: 3, deepestFloor: 4, stats: { version: 2, coverage: 'whole-run', timeCoverage: 'whole-run', enemiesKilled: 47, movesTaken: 612, activeMs: 3661000 } })));
  await page.goto('./');
  await expect(page.getByRole('dialog', { name: 'Dungeon defeat' })).toBeVisible();
  await shot(page, info, 'result-defeat');
});

test('dungeon map', async ({ page, isMobile }, info) => {
  await openSavedDungeon(page, savedBiomeEncounter('forest', 'elite').state);
  await shot(page, info, 'dungeon-map');
  await press(page.locator('#dungeon-hero-fighter'), isMobile);
  await expect(page.getByRole('dialog')).toBeVisible();
  await shot(page, info, 'character-sheet');
  await page.keyboard.press('Escape');
  await press(page.locator('#dungeon-materials'), isMobile);
  await expect(page.locator('#dungeon-materials-view')).toBeVisible();
  await shot(page, info, 'materials');
});

test('rewards and inventory', async ({ page, isMobile }, info) => {
  await openSavedDungeon(page, dungeonCapacityFixture());
  await shot(page, info, 'rewards');
  await openDungeonInventory(page);
  await page.locator('#dungeon-inventory').scrollIntoViewIfNeeded();
  await page.locator('#dungeon-inventory-summary').evaluate(node => node.scrollIntoView({ block: 'start' }));
  await shot(page, info, 'inventory');
  await press(page.getByRole('button', { name: /^Discard / }).first(), isMobile);
  await expect(page.getByRole('dialog')).toBeVisible();
  await shot(page, info, 'item-review');
});

test('battle rail', async ({ page, isMobile }, info) => {
  await installRailControls(page);
  await openSavedDungeon(page, busyBattle());
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player', { timeout: 60_000 });
  await shot(page, info, 'battle-rail');
  const basic = page.locator('.battle-actions [data-action="basic"], .battle-actions [data-action^="ability:"]').locator('visible=true').first();
  if (await basic.isEnabled()) await press(basic, isMobile);
  await shot(page, info, 'battle-rail-action');
});

test('battle dialogs', async ({ page, isMobile }, info) => {
  await installRailControls(page);
  await openSavedDungeon(page, busyBattle());
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player', { timeout: 60_000 });
  await press(page.locator('#battle-next'), isMobile);
  await expect(page.getByRole('dialog', { name: 'End Turn?' })).toBeVisible();
  await shot(page, info, 'battle-end-turn');
  await page.keyboard.press('Escape');
  if (!await page.locator('#battle-log-open').isVisible()) await press(page.locator('#battle-overflow > summary'), isMobile);
  await press(page.locator('#battle-log-open'), isMobile);
  await expect(page.locator('#battle-log')).toBeVisible();
  await shot(page, info, 'battle-log');
});

test('feats', async ({ page, isMobile }, info) => {
  // The fixture's enrollment window is open only at this instant.
  await page.clock.setFixedTime(new Date(1));
  await page.goto('/tests/fixtures/issued-feat/');
  await press(page.getByRole('button', { name: 'Play opening replay' }), isMobile);
  await press(page.getByRole('button', { name: 'Choose feats' }).first(), isMobile);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await press(dialog.getByRole('button', { name: /pending feat pick/ }).first(), isMobile);
  await dialog.locator('.feat-picker-card').first().click();
  await shot(page, info, 'feat-picker');
});

/** 320 CSS pixels with doubled text: the harshest layout docs/verification-policy.md asks for. */
test('narrow and enlarged', async ({ page }, info) => {
  test.skip(info.project.name !== 'portrait', 'One narrow profile covers this check');
  await page.setViewportSize({ width: 320, height: 640 });
  const enlarge = () => page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.goto('./');
  await enlarge();
  await expect(menuButton(page, 'New Game')).toBeVisible();
  await shot(page, info, 'large-menu');
  await openSavedDungeon(page, savedBiomeEncounter('forest', 'elite').state);
  await enlarge();
  await shot(page, info, 'large-dungeon');
  expect(await page.locator('#dungeon-screen').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.locator('#dungeon-hero-fighter').tap();
  await shot(page, info, 'large-character-sheet');
  expect(await page.getByRole('dialog').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
});

test('battle radial', async ({ page, isMobile }, info) => {
  await page.addInitScript(() => localStorage.setItem('tactics-guru:combat-controls', 'radial'));
  await openSavedDungeon(page, busyBattle());
  const game = page.locator('#game');
  await expect(game).toHaveAttribute('data-phase', 'player', { timeout: 60_000 });
  await shot(page, info, 'battle-radial-closed');
  const board = JSON.parse((await game.getAttribute('data-battle-report'))!);
  const foe = board.units.find((unit: { side?: string; unitId: string; health: { hp: number } }) => unit.unitId.startsWith('goblin') && unit.health.hp > 0);
  const { x, y } = foe.health.screen;
  if (isMobile) await page.touchscreen.tap(x, y + 24); else await page.mouse.click(x, y + 24);
  await page.waitForTimeout(400);
  await shot(page, info, 'battle-radial');
});

test('three-encounter run', async ({ page }, info) => {
  await page.goto('/tests/fixtures/run-items/');
  await expect(page.locator('.run-items h1')).toBeVisible();
  await shot(page, info, 'run-items');
});

test('map inspection', async ({ page }, info) => {
  await page.goto('/map');
  await expect(page.locator('#map-grid')).toBeVisible();
  await shot(page, info, 'map-inspection');
  await page.locator('#map-seed').fill('seed');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.locator('#map-seed')).toHaveAttribute('aria-invalid', 'true');
  await shot(page, info, 'map-error');
});
