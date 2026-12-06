import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { floorMap, freshDungeon, startDungeonBattle } from '../src/domain/dungeon';
import { encodeDungeon } from '../src/domain/dungeonSaveEnvelope';
import { AUTO_COLLECT_LOOT_KEY } from '../src/ui/autoCollectLootPreference';
import { atEncounter, atStairApproach, dungeonDefeatBoundary, dungeonGroundVictoryBoundary, dungeonJourney, guardianFirstRewardFixture, sharedGroundPile } from './helpers/dungeonFixtures';
import { playCommand } from './helpers/battlePolicy';
import { neighbors, poiCell } from '../src/domain/exploration';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { DUNGEON_OUTCOME_TIMEOUT_MS, dungeonSnapshot, expectDungeonResumed, openDungeonInventory, openDungeonWithStorage, openSavedDungeon, reenterDungeonStair, walkDungeon } from './helpers/dungeonTraversal';

// Run only through playwright.telemetry.config.ts: fake token, automation opt-in, mocked ingestion.
type Sent = { event: string; properties: Record<string, unknown> };
async function ingest(context: BrowserContext, blocked = false) {
  const sent: Sent[] = [];
  await context.route('https://us.i.posthog.com/**', async route => {
    const body = route.request().postData();
    if (body) sent.push(JSON.parse(body));
    if (blocked) await route.abort();
    else await route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":1}' });
  });
  return sent;
}
const named = (sent: Sent[], event: string) => sent.filter(item => item.event === event).map(item => item.properties);
const activate = (target: Locator, isMobile: boolean) => isMobile ? target.tap() : target.click();
const lootEvents = (sent: Sent[]) => sent.filter(item => item.event.startsWith('dungeon_loot_'));
const failures = (sent: Sent[]) => sent.filter(item => item.event === '$exception').map(item => item.properties);

/** One real keyboard step to a free neighbouring cell; returns the accepted revision. */
async function stepOnce(page: Page) {
  const state = await dungeonSnapshot(page), floor = state.floors[state.depth - 1], width = floor.descriptor.size ?? 20;
  const map = floorMap(floor.descriptor);
  const avoid = new Set([floor.descriptor.upstairs, floor.descriptor.downstairs, ...floor.exploration.pois.map(poi => poiCell(poi, width))]);
  const target = neighbors(floor.position, width, map.height).find(cell => map.cells[cell] && !avoid.has(cell) &&
    neighbors(cell, width, map.height).every(next => !floor.exploration.pois.some(poi => poiCell(poi, width) === next)));
  if (target === undefined) throw Error('No free neighbouring cell');
  const delta = target - floor.position;
  await page.locator('#dungeon-map').focus();
  await page.keyboard.press(delta === -width ? 'ArrowUp' : delta === width ? 'ArrowDown' : delta === 1 ? 'ArrowRight' : 'ArrowLeft');
  return { state, target };
}
async function holdWriterLock(context: BrowserContext) {
  const holder = await context.newPage();
  await holder.goto('./qbert');
  await holder.evaluate(key => new Promise<void>(acquired => {
    void navigator.locks.request(key, () => { acquired(); return new Promise(() => {}); });
  }), DUNGEON_KEYS.primary + ':writer');
  return holder;
}

test('persistent dungeon reports one sanitized entry event', async ({ page, context }) => {
  const sent = await ingest(context);
  await openSavedDungeon(page, freshDungeon('telemetry-entry', 64));
  await expect.poll(() => sent.filter(item => item.event === 'app_entered').length).toBe(1);
  expect(sent.find(item => item.event === 'app_entered')!.properties).toMatchObject({ route: 'dungeon', phase: 'entry' });
  await stepOnce(page);
  await expect(page.locator('#dungeon-screen')).toContainText('Exploration saved on this device');
  await page.waitForTimeout(500);
  expect(failures(sent)).toEqual([]);
  expect(JSON.stringify(sent)).not.toMatch(/telemetry-entry|"seed"|"position"|game=dungeon/);
});

test('testing dungeon, main menu and qbert do not collect', async ({ page, context }) => {
  const sent = await ingest(context);
  await page.goto('./dungeon');
  await expect(page.locator('#dungeon-screen')).toHaveAttribute('data-boot', 'ready', { timeout: 60_000 });
  await page.goto('./');
  await expect(page.locator('#main-menu')).toBeVisible();
  await page.goto('./qbert');
  await page.waitForLoadState('load');
  await page.waitForTimeout(1000);
  expect(sent).toEqual([]);
});

test('a stored opt-out prevents dungeon collection', async ({ page, context }) => {
  const sent = await ingest(context);
  await context.addInitScript(() => localStorage.setItem('tactics-guru:telemetry-opt-out', 'true'));
  await openSavedDungeon(page, freshDungeon('telemetry-opted-out', 64));
  await stepOnce(page);
  await page.waitForTimeout(1000);
  expect(sent).toEqual([]);
});

test('exclusive-access refusal reports one save_write failure without raw text', async ({ page, context }) => {
  const sent = await ingest(context);
  await openSavedDungeon(page, freshDungeon('telemetry-locked', 64));
  await expect.poll(() => sent.filter(item => item.event === 'app_entered').length).toBe(1);
  const holder = await holdWriterLock(context);
  await stepOnce(page);
  await expect(page.locator('#dungeon-screen')).toContainText('another tab is saving');
  await expect.poll(() => failures(sent).length).toBe(1);
  expect(failures(sent)[0]).toMatchObject({ route: 'dungeon', phase: 'exploration', failure: 'save_write', save_issue: 'exclusive_access' });
  expect(JSON.stringify(sent)).not.toMatch(/another tab|telemetry-locked/);
  await holder.close();
});

test('opting out mid-run stops further dungeon reports', async ({ page, context }) => {
  const sent = await ingest(context);
  await openSavedDungeon(page, freshDungeon('telemetry-opt-out-live', 64));
  await expect.poll(() => sent.filter(item => item.event === 'app_entered').length).toBe(1);
  const privacy = page.locator('#dungeon-screen .telemetry-preferences');
  await privacy.locator('summary').click();
  const choice = privacy.getByRole('checkbox', { name: 'Allow anonymous analytics, error reports, and leaderboard access checks', exact: true });
  await choice.setChecked(false);
  const count = sent.length;
  const holder = await holdWriterLock(context);
  await stepOnce(page);
  await expect(page.locator('#dungeon-screen')).toContainText('another tab is saving');
  await page.waitForTimeout(1000);
  expect(sent).toHaveLength(count);
  await holder.close();
});

test('an unavailable battle runtime reports one scene_load failure in battle', async ({ page, context }) => {
  const sent = await ingest(context);
  await page.route(/\/assets\/(?:BattleScene|start)-[A-Za-z0-9_-]+\.js$/, route => route.abort());
  const made = startDungeonBattle(atEncounter(freshDungeon('telemetry-scene-load', 64)));
  if (!made.ok) throw Error(made.reason);
  await openSavedDungeon(page, made.state);
  await expect(page.locator('#dungeon-load-error')).toContainText('Could not load the encounter');
  await expect.poll(() => failures(sent).filter(item => item.failure === 'scene_load').length).toBe(1);
  expect(failures(sent).find(item => item.failure === 'scene_load')).toMatchObject({ route: 'dungeon', phase: 'battle' });
});

test('blocked ingestion leaves the dungeon playable and saving', async ({ page, context }) => {
  await ingest(context, true);
  await openSavedDungeon(page, freshDungeon('telemetry-blocked', 64));
  const { state, target } = await stepOnce(page);
  await expect.poll(async () => (await dungeonSnapshot(page)).floors[state.depth - 1].position).toBe(target);
  await expect(page.locator('#dungeon-screen')).toContainText('Exploration saved on this device');
  await expect(page.locator('#dungeon-load-error')).toHaveCount(0);
});

test('Continue and floor travel report accepted progression once, without replay on reload', async ({ page, context }) => {
  test.setTimeout(120_000);
  const sent = await ingest(context);
  const journey = dungeonJourney(5, 1); expect(journey.won).toBe(true);
  const start = atStairApproach(journey.state);
  await openSavedDungeon(page, start);
  await expect.poll(() => named(sent, 'dungeon_continued').length).toBe(1);
  expect(named(sent, 'dungeon_continued')[0]).toMatchObject({ route: 'dungeon', phase: 'exploration', floor_band: '1', slot: 'primary', mode: 'local' });

  await walkDungeon(page, start.floors[0].descriptor.downstairs);
  await expect.poll(async () => (await dungeonSnapshot(page)).depth).toBe(2);
  await reenterDungeonStair(page, 'ascend');
  await expect.poll(async () => (await dungeonSnapshot(page)).depth).toBe(1);
  await reenterDungeonStair(page, 'descend');
  await expect.poll(async () => (await dungeonSnapshot(page)).depth).toBe(2);
  await expect.poll(() => named(sent, 'dungeon_floor_entered').length).toBe(3);
  expect(named(sent, 'dungeon_floor_entered').map(({ floor_band, direction, first_visit }) => ({ floor_band, direction, first_visit }))).toEqual([
    { floor_band: '2', direction: 'descend', first_visit: true },
    { floor_band: '1', direction: 'ascend', first_visit: false },
    { floor_band: '2', direction: 'descend', first_visit: false },
  ]);

  await page.reload();
  await expectDungeonResumed(page);
  await expect.poll(() => named(sent, 'dungeon_continued').length).toBe(2);
  // A later accepted trip is a definite signal: any replayed floor event would be captured before it.
  await reenterDungeonStair(page, 'ascend');
  await expect.poll(async () => (await dungeonSnapshot(page)).depth).toBe(1);
  await expect.poll(() => { const entered = named(sent, 'dungeon_floor_entered');
    return entered.length > 3 && entered.at(-1)!.direction === 'ascend' && entered.at(-1)!.floor_band === '1'; }).toBe(true);
  expect(named(sent, 'dungeon_floor_entered')).toHaveLength(4);
  expect(named(sent, 'dungeon_floor_cleared')).toHaveLength(0);
  expect(JSON.stringify(sent)).not.toMatch(/biome-journey|"depth"|"revision"|"seed"/);
  expect(failures(sent)).toEqual([]);
});

test('a resumed battle reports its outcome, dropped loot and automatic pickup once each', async ({ page, context }) => {
  test.setTimeout(120_000);
  const sent = await ingest(context);
  const witness = dungeonGroundVictoryBoundary(28);
  if (!witness) throw Error('Missing real contact/victory boundary');
  await openSavedDungeon(page, witness.snapshot);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  await expect.poll(() => named(sent, 'dungeon_encounter_resumed').length).toBe(1);
  await playCommand(page, witness.command);
  await expect(page.locator('#dungeon-map')).toBeVisible({ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
  // Automatic collection is on by default: one delayed ordinary step picks the loot up.
  await expect.poll(() => named(sent, 'dungeon_loot_collected').length, { timeout: 15_000 }).toBe(1);
  const slot = witness.snapshot.encounterEntry!.slot;
  expect(named(sent, 'dungeon_encounter_resumed')[0]).toMatchObject({ route: 'dungeon', phase: 'battle', encounter_slot: slot, floor_band: '1' });
  expect(named(sent, 'dungeon_encounter_outcome')).toEqual([expect.objectContaining({ outcome: 'victory', encounter_slot: slot })]);
  expect(named(sent, 'dungeon_loot_dropped')).toEqual([expect.objectContaining({ encounter_slot: slot, item_kind: expect.any(String) })]);
  expect(named(sent, 'dungeon_loot_collected')[0]).toMatchObject({ pickup_mode: 'auto' });
  expect(named(sent, 'dungeon_encounter_started')).toEqual([]);
  expect(JSON.stringify(sent)).not.toMatch(/dungeon-browser-fixture|:loot"|"itemId"|"cell"/);
  expect(failures(sent)).toEqual([]);
});

test('an accepted party defeat reports the defeat outcome and the end of the run once', async ({ page, context }) => {
  test.setTimeout(120_000);
  const sent = await ingest(context);
  const battle = dungeonDefeatBoundary(28);
  await openSavedDungeon(page, battle.snapshot);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  await playCommand(page, battle.command);
  await expect.poll(() => named(sent, 'dungeon_ended').length, { timeout: DUNGEON_OUTCOME_TIMEOUT_MS }).toBe(1);
  expect(named(sent, 'dungeon_encounter_outcome')).toEqual([expect.objectContaining({ outcome: 'defeat', phase: 'defeat' })]);
  expect(named(sent, 'dungeon_ended')[0]).toMatchObject({ route: 'dungeon', phase: 'defeat', floor_band: '1', mode: 'local', ending: 'defeat' });
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).payload.phase, DUNGEON_KEYS.primary)).toBe('defeat');
  await page.goto('./?game=dungeon');
  await page.waitForTimeout(1000);
  expect(named(sent, 'dungeon_ended')).toHaveLength(1);
  expect(failures(sent)).toEqual([]);
});

test('End Run reports one accepted ending; canceling it reports nothing', async ({ page, context, isMobile }) => {
  const sent = await ingest(context);
  await openSavedDungeon(page, freshDungeon('telemetry-end-run', 64));
  await expect.poll(() => named(sent, 'dungeon_continued').length).toBe(1);
  const button = page.getByRole('button', { name: 'End Run', exact: true }), dialog = page.getByRole('dialog', { name: 'End Run?' });
  await activate(button, isMobile);
  await activate(dialog.getByRole('button', { name: 'Cancel' }), isMobile);
  await expect(dialog).toBeHidden();
  await activate(button, isMobile);
  await activate(dialog.getByRole('button', { name: 'End Run', exact: true }), isMobile);
  await expect(page.locator('#main-menu')).toBeVisible();
  await expect.poll(() => named(sent, 'dungeon_ended').length).toBe(1);
  expect(named(sent, 'dungeon_ended')[0]).toMatchObject({ route: 'dungeon', phase: 'exploration', floor_band: '1', mode: 'local', ending: 'ended' });
  expect(JSON.stringify(sent)).not.toMatch(/telemetry-end-run/);
});

test('an accepted New Game replacement ends the previous run before the new start', async ({ page, context, isMobile }) => {
  const sent = await ingest(context);
  await openSavedDungeon(page, freshDungeon('telemetry-replaced', 64));
  await expect.poll(() => named(sent, 'dungeon_continued').length).toBe(1);
  await activate(page.getByRole('link', { name: 'Main menu', exact: true }).last(), isMobile);
  await activate(page.getByRole('button', { name: 'New Game', exact: true }), isMobile);
  await activate(page.getByRole('dialog').getByRole('button', { name: 'Start new dungeon', exact: true }), isMobile);
  await expect(page.locator('#dungeon-map')).toBeVisible();
  await expect.poll(() => named(sent, 'dungeon_started').length).toBe(1);
  expect(sent.filter(item => ['dungeon_ended', 'dungeon_started'].includes(item.event)).map(item => [item.event, item.properties.ending ?? item.properties.persistence]))
    .toEqual([['dungeon_ended', 'replaced'], ['dungeon_started', 'saved']]);
  expect(failures(sent)).toEqual([]);
});

test('a full inventory reports no pickup until a discard frees capacity, then one manual pickup', async ({ page, context, isMobile }) => {
  test.setTimeout(90_000);
  const sent = await ingest(context);
  const { state, cell } = sharedGroundPile(6);
  const encoded = encodeDungeon(state); if (!encoded.ok) throw Error(encoded.reason);
  await openDungeonWithStorage(page, { [DUNGEON_KEYS.primary]: encoded.text, [AUTO_COLLECT_LOOT_KEY]: 'off' });
  await expectDungeonResumed(page);
  await walkDungeon(page, cell, isMobile ? 'touch' : 'keyboard');
  await expect(page.locator('.dungeon-loot-status')).toContainText('Inventory full');
  await page.waitForTimeout(500);
  expect(lootEvents(sent)).toEqual([]);
  await openDungeonInventory(page);
  await activate(page.locator(`[data-instance-id="${state.ownership.equipment[0].instanceId}"]`)
    .getByRole('button', { name: 'Discard Warding Charm', exact: true }), isMobile);
  await activate(page.locator('#dungeon-discard-confirm'), isMobile);
  await expect(page.locator('.dungeon-loot-status')).toContainText('Picked up');
  await expect.poll(() => lootEvents(sent).length).toBe(1);
  expect(lootEvents(sent)[0]).toMatchObject({ event: 'dungeon_loot_collected', properties: { pickup_mode: 'manual', item_kind: 'equipment', floor_band: '3' } });
});

test('claiming a legacy saved reward sends no ground-loot events', async ({ page, context, isMobile }) => {
  const sent = await ingest(context);
  await openSavedDungeon(page, guardianFirstRewardFixture());
  const rewardPanel = page.getByRole('region', { name: 'Rewards', exact: true });
  await expect(rewardPanel).toBeVisible();
  await activate(rewardPanel.getByRole('button', { name: /^Claim / }).first(), isMobile);
  await activate(page.locator('#dungeon-item-confirm'), isMobile);
  await expect(rewardPanel).toHaveCount(0);
  await expect(page.locator('#dungeon-screen')).toContainText('saved on this device');
  await page.waitForTimeout(500);
  expect(named(sent, 'dungeon_continued')).toHaveLength(1);
  expect(lootEvents(sent)).toEqual([]);
  expect(failures(sent)).toEqual([]);
});
