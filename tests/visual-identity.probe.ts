import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, TestInfo } from '@playwright/test';
import { BattleSession } from '../src/app/BattleSession';
import { acceptDungeonBattle, dungeonBattle, freshDungeon, startDungeonBattle } from '../src/domain/dungeon';
import { rankedDungeonV1 } from '../src/domain/rankedDungeonVersions';
import type { DungeonStandings, PersonalDungeonRecords } from '../src/domain/rankedDungeonStandings';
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

const owner = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ruleset = { id: 'ranked-dungeon-v2', scoringVersion: rankedDungeonV1.scoringVersion };
/** Invented players. The longest legal alias with its tag shows how the table copes. */
const standings: DungeonStandings = { ruleset, rulesets: ['ranked-dungeon-v2', 'ranked-dungeon-v1'], rows: ([
  [1, 'Marrowgate Cartographers', 14, 41, '3fa94c1e'], [2, 'Tansy', 13, 39], [3, 'Old Quarry', 13, 37], [3, 'Brindle_7', 13, 37],
  [5, 'QA fixture', 11, 33], [6, 'Low Road', 9, 27], [7, 'Hob', 8, 24], [8, 'Saltmarsh', 6, 18], [9, 'Kestrel', 4, 12], [10, 'Fen-Walker', 2, 7],
] as const).map(([rank, alias, floorsCleared, battlesWon, aliasTag]) => ({ rank, alias, floorsCleared, battlesWon, ...(aliasTag ? { aliasTag } : {}) })) };
const personal: PersonalDungeonRecords = { ruleset, best: { rank: 5, alias: 'QA fixture', floorsCleared: 11, battlesWon: 33 },
  recent: ([
    { status: 'pending' }, { status: 'verified', score: { floorsCleared: 11, battlesWon: 33 } }, { status: 'rejected', reason: 'evidenceExpired' },
  ] as const).map((finish, index) => ({ ...finish, alias: 'QA fixture', rulesetId: ruleset.id,
    runId: `aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee${index}`, receivedAt: Date.UTC(2026, 10, 11 - index, 12) })) };

/** Restores a signed-in player against intercepted services. Every address is a reserved example or a fake key. */
async function signIn(page: Page, alias: string | null) {
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS' };
  await page.route(url => url.hostname !== '127.0.0.1', async route => {
    const request = route.request(), url = new URL(request.url());
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/flags')) return reply({ flags: { 'global-leaderboard': { enabled: true } } });
    if (url.pathname === '/leaderboard/account/session') return reply({ id: owner, alias });
    if (url.pathname === '/leaderboard/account/profile') return reply({ error: 'aliasTaken' }, 409);
    if (url.pathname === '/leaderboard/standings') return reply(standings);
    if (url.pathname === '/leaderboard/account/records') return reply(personal);
    return route.abort();
  });
  await page.addInitScript(({ key, session }) => localStorage.setItem(key, session), {
    key: 'tactics-guru:account:https://auth.example.com:/:https://api.example.com:session',
    session: JSON.stringify({ token: 'fixture.session.token', owner, expiresAt: Date.now() + 600_000 }),
  });
}
async function openGlobal(page: Page, touch: boolean) {
  await press(menuButton(page, 'Hall of Records'), touch);
  await press(page.getByRole('tab', { name: 'Global', exact: true }), touch);
}
const fits = (target: Locator) => target.evaluate(node => node.scrollWidth <= node.clientWidth + 1);

// Fake service settings must never reach a live host.
/** A command that ends, discards or replaces progress carries the madder edge; its Cancel does not. */
async function expectHarm(command: Locator, safe?: Locator) {
  const edge = (button: Locator) => button.evaluate(node => getComputedStyle(node, '::after').boxShadow);
  const madder = await command.evaluate(node => {
    const swatch = document.createElement('i'); swatch.style.color = 'var(--madder)'; node.parentElement!.append(swatch);
    const value = getComputedStyle(swatch).color; swatch.remove(); return value;
  });
  expect(await edge(command)).toContain(madder);
  if (safe) expect(await edge(safe)).not.toContain(madder);
}

test.beforeEach(({ context }) => context.route(url => url.hostname !== '127.0.0.1', route => route.abort()));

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
  await expectHarm(page.getByRole('dialog').getByRole('button', { name: 'Start new dungeon' }), page.getByRole('dialog').getByRole('button', { name: 'Close' }));
  await shot(page, info, 'save-replace');
  await page.evaluate(key => localStorage.setItem(key, '{broken'), DUNGEON_KEYS.primary);
  await page.goto('./?game=dungeon&entry=recovery');
  await expect(page.getByRole('dialog')).toBeVisible({ timeout: 60_000 });
  await expectHarm(page.locator('#dungeon-remove-primary'), page.locator('#dungeon-export-0'));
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
  await press(page.getByRole('button', { name: 'Reset records' }), isMobile);
  await expectHarm(page.getByRole('button', { name: 'Confirm reset records' }), page.locator('[data-records-confirm]').getByRole('button', { name: 'Cancel' }));
  await shot(page, info, 'records-reset');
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

test('signed-in account', async ({ page, isMobile }, info) => {
  await signIn(page, null);
  await page.goto('./');
  await openGlobal(page, isMobile);
  const alias = page.getByRole('textbox', { name: 'Public alias' });
  await alias.fill('Tansy');
  await press(page.getByRole('button', { name: 'Save alias' }), isMobile);
  await expect(page.locator('.player-account')).toContainText('already in use');
  await shot(page, info, 'account-alias');
  await page.reload();
  await press(menuButton(page, 'Settings'), isMobile);
  await press(page.getByRole('button', { name: 'Delete leaderboard profile' }), isMobile);
  await page.locator('.player-account').evaluate(node => node.scrollIntoView({ block: 'start' }));
  await shot(page, info, 'account-delete');
});

test('global leaderboards', async ({ page, isMobile }, info) => {
  await signIn(page, 'QA fixture');
  await page.goto('./');
  await openGlobal(page, isMobile);
  await expect(page.getByRole('cell', { name: '41', exact: true })).toBeAttached();
  await shot(page, info, 'leaderboard-global');
  await expect(page.getByText('Rejected · Replay evidence expired')).toBeAttached();
  await page.getByRole('heading', { name: 'Your ranked records' }).evaluate(node => node.scrollIntoView({ block: 'start' }));
  await shot(page, info, 'leaderboard-personal');
  await press(page.getByRole('link', { name: 'Change alias' }), isMobile);
  await expect(page.getByRole('dialog', { name: 'Change alias' })).toBeVisible();
  await shot(page, info, 'account-change-alias');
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
  await expectHarm(page.locator('#dungeon-discard-confirm'), page.locator('#dungeon-discard-cancel'));
  await shot(page, info, 'item-review');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await press(page.locator('#dungeon-end-run'), isMobile);
  await expectHarm(page.locator('#dungeon-confirm-end'), page.locator('#dungeon-cancel-end'));
  await shot(page, info, 'end-run');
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

test('narrow and enlarged leaderboards', async ({ page }, info) => {
  test.skip(info.project.name !== 'portrait', 'One narrow profile covers this check');
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, 'QA fixture');
  await page.goto('./');
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await openGlobal(page, true);
  const table = page.locator('.dungeon-standings-table');
  await expect(table).toBeAttached();
  await shot(page, info, 'large-leaderboard');
  await table.evaluate(node => node.scrollIntoView({ block: 'start' }));
  await shot(page, info, 'large-standings');
  expect(await fits(page.locator('#records-view-global'))).toBe(true);
  // Nothing hidden may stretch the dialog past its last control.
  expect(await page.locator('.records-dialog').evaluate(dialog => {
    const close = [...dialog.children].filter(node => node.tagName === 'BUTTON').at(-1)!;
    dialog.scrollTop = dialog.scrollHeight;
    return dialog.getBoundingClientRect().bottom - close.getBoundingClientRect().bottom;
  })).toBeLessThan(80);
  // Text that leaves its cell would sit on top of the next column.
  expect(await table.locator('th, td').evaluateAll(cells => cells.filter(cell => cell.scrollWidth > cell.clientWidth + 1).map(cell => cell.textContent))).toEqual([]);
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
