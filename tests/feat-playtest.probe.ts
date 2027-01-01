import { shortFeatJourney } from '../src/domain/shortFeatJourney';
import { RUN_STORAGE_KEYS } from '../src/persistence/runStorage';
import { fighterDecision, playerDecision } from './helpers/playerPolicy';
import { expect, railTest as test } from './helpers/dungeonEntropy';
import { playCommand, readSession } from './helpers/battlePolicy';
import { planFixtureContact, planFixtureReadyApproach, planFixtureTerminalSource, planFixtureVictory } from './helpers/issue726DurableContact';
import { recordFixtureVictory } from './helpers/issue726VictoryRoute';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { dungeonFeatJourney } from '../src/domain/dungeonFeatJourney';
import type { Locator, Page } from '@playwright/test';

const path = './?game=dungeon&feats=local';
const id = 'durable-ready-fixture';
test.use({ pinDungeonSeed: 73 });

async function victory() {
  const ready = planFixtureReadyApproach(id, 73, [25,26,46])!;
  const frame = (await planFixtureContact(ready, { id, depth: 1, revision: 3, destination: 66 }))!;
  const route = (await recordFixtureVictory(frame))!;
  const active = (await planFixtureTerminalSource(frame, route.commands))!;
  return (await planFixtureVictory(frame, active.text, route.command))!.text;
}
const primary = (page: Page) => page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary);
async function step(page: Page, direction: string, touch: boolean, contact = false) {
  const prior = await primary(page);
  const button = page.locator('#dungeon-step-' + direction);
  if (touch) await button.tap();
  else { await button.focus(); await page.keyboard.press('Enter'); }
  if (contact) {
    const confirm = page.locator('#dungeon-confirm-encounter');
    if (touch) await confirm.tap(); else await confirm.click();
  }
  await expect.poll(() => primary(page)).not.toBe(prior);
}
async function ready(page: Page) {
  await expect(page.locator('#game')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 });
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player', { timeout: 15_000 });
}

test('review a backup, defer and confirm a pick, then resume its HUD', async ({ page, isMobile }, info) => {
  const use = async (node: Locator) => {
    if (isMobile) await node.tap();
    else { await node.focus(); await page.keyboard.press('Enter'); }
  };
  await page.goto(path);
  await expect(page.locator('#feat-review-screen h1')).toBeVisible();
  if (process.env.FEAT_RESUME_ONLY === '1') await expect(page.locator('#feat-start')).toHaveCount(0);
  const text = await victory();
  await page.evaluate(({ key, text }) => localStorage.setItem(key, text), { key: DUNGEON_KEYS.backup, text });
  await page.reload();
  await use(page.locator('#feat-restore'));
  await use(page.locator('#feat-cancel-restore'));
  expect(await primary(page)).toBeNull();
  await use(page.locator('#feat-restore'));
  await use(page.locator('#feat-confirm-restore'));
  const party = page.locator('#dungeon-feat-party');
  await use(party);
  await use(page.locator('#feat-entry-fighter'));
  await use(page.locator('#feat-picker-defer'));
  await expect(party).toBeFocused();
  expect(await primary(page)).toBe(text);
  await use(party);
  await use(page.locator('#feat-entry-fighter'));
  const radios = page.getByRole('radio');
  await expect(radios).toHaveCount(2);
  if (isMobile) await page.locator('.feat-picker-card').last().tap();
  else { await radios.first().focus(); await page.keyboard.press('ArrowDown'); }
  await expect(radios.last()).toBeChecked();
  await expect(page.locator('#feat-picker-confirm')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('chooser.png') });
  await use(page.locator('#feat-picker-confirm'));
  await expect(page.getByRole('dialog')).toContainText('Learned Taunt.');
  await use(page.locator('#feat-picker-defer'));
  await page.reload();
  await use(page.locator('#feat-continue'));
  await expect(party).toHaveCount(0);
  await use(page.locator('#dungeon-hero-fighter'));
  await expect(page.locator('.dungeon-sheet')).toContainText('taunt');
  await page.screenshot({ path: info.outputPath('sheet.png') });
  await use(page.locator('#dungeon-sheet-close'));
  await step(page, 'south', isMobile);
  await step(page, 'south', isMobile);
  await step(page, 'west', isMobile, true);
  await ready(page);
  await expect(page.locator('[data-action="ability:taunt"]')).toBeVisible();
  await expect(page.locator('[data-action="ability:second_wind"]')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('battle.png') });
  const current = (await dungeonFeatJourney.read((await primary(page))!))!;
  const catalog = current.battle!.catalog;
  for (let turn = 0; turn < 12; turn++) {
    const { state } = await readSession(page);
    const command = fighterDecision(state, catalog, false);
    await playCommand(page, command, state, use);
    await page.waitForFunction(previous => {
      const game = document.querySelector<HTMLElement>('#game')!;
      return game.dataset.phase === 'player' && JSON.parse(game.dataset.session!).state.commandCount > previous;
    }, state.commandCount, { timeout: 15_000 });
    if (command.type === 'useAbility' && command.abilityId === 'ability:taunt') break;
  }
  const used = await readSession(page);
  expect(used.events).toContainEqual(expect.objectContaining({ type: 'taunted', sourceId: 1 }));
  await expect.poll(async () => (await dungeonFeatJourney.read((await primary(page))!))?.battle?.state).toEqual(used.state);
  await page.reload();
  await use(page.locator('#feat-continue'));
  await ready(page);
  expect((await readSession(page)).state).toEqual(used.state);
  expect(await page.pageErrors()).toEqual([]);
});

if (process.env.FEAT_RESUME_ONLY !== '1') test('fresh start and active Continue through a legal victory', async ({ page, isMobile }, info) => {
  await page.goto(path);
  await expect(page.locator('#feat-start')).toBeVisible();
  await page.screenshot({ path: info.outputPath('start.png') });
  await page.locator('#feat-start').click();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  const fresh = await dungeonFeatJourney.read((await primary(page))!);
  expect(fresh?.seed).toBe(73);
  let cell = fresh!.view.floors[0].position;
  for (const next of [25,26,46,66]) {
    const delta = next - cell;
    await step(page, delta === 1 ? 'east' : delta === -1 ? 'west' : delta < 0 ? 'north' : 'south', isMobile, next === 66);
    cell = next;
  }
  const origin = planFixtureReadyApproach(fresh!.id, 73, [25,26,46])!;
  const frame = (await planFixtureContact(origin, { id: fresh!.id, depth: 1, revision: 3, destination: 66 }))!;
  const route = (await recordFixtureVictory(frame))!;
  let resumed = false;
  for (const command of [...route.commands, route.command]) {
    if (command.unitId > 3) continue;
    await ready(page);
    const { state } = await readSession(page);
    expect(state.initiative[state.activeIndex]).toBe(command.unitId);
    await playCommand(page, command, state, node => isMobile ? node.tap() : node.click());
    await page.waitForFunction(count => {
      const game = document.querySelector<HTMLElement>('#game')!;
      return game.dataset.ready === 'false' || game.dataset.phase === 'player' &&
        JSON.parse(game.dataset.session!).state.commandCount > count;
    }, state.commandCount, { timeout: 15_000 });
    if (!resumed) {
      const accepted = (await readSession(page)).state;
      await expect.poll(async () => (await dungeonFeatJourney.read((await primary(page))!))?.battle?.state).toEqual(accepted);
      await page.reload();
      await page.locator('#feat-continue').click();
      await ready(page);
      expect((await readSession(page)).state).toEqual(accepted);
      resumed = true;
    }
  }
  await expect(page.locator('.dungeon-status')).toHaveText('Feat picks available');
  await page.screenshot({ path: info.outputPath('victory.png') });
  await page.reload();
  await page.locator('#feat-continue').click();
  await expect(page.locator('.dungeon-status')).not.toContainText('Feat picks available');
  await expect(page.locator('#dungeon-feat-party')).toBeVisible();
  expect(await page.pageErrors()).toEqual([]);
});

if (process.env.FEAT_RESUME_ONLY !== '1') test.describe('short run', () => {
  test.use({ pinDungeonSeed: 90 });
  test('keeps the second reward and carries confirmed choices into the third encounter', async ({ page, isMobile }, info) => {
    const checkpoint = async () => (await shortFeatJourney.read((await page.evaluate(key => localStorage.getItem(key), RUN_STORAGE_KEYS.primary))!))!;
    const use = (node: Locator) => isMobile ? node.tap() : node.click();
    await page.goto('./?game=run&entry=new&feats=local');
    await use(page.locator('#feat-start'));
    const entry = page.locator('#short-run-feat-entry');
    for (const index of [0,1]) {
      await use(page.locator('#run-start-encounter'));
      await ready(page);
      const catalog = (await checkpoint()).battle!.catalog;
      for (let step = 0; step < 150; step++) {
        const { state } = await readSession(page);
        await playCommand(page, playerDecision(state, catalog), state, use);
        await page.waitForFunction(count => {
          const game = document.querySelector<HTMLElement>('#game')!;
          return game.dataset.ready === 'false' || game.dataset.phase === 'player' &&
            JSON.parse(game.dataset.session!).state.commandCount > count;
        }, state.commandCount, { timeout: 15_000 });
        if (await page.locator('#run-screen').isVisible()) break;
      }
      const rewards = page.getByRole('region', { name: 'Rewards' });
      await expect(rewards).toBeVisible();
      if (index === 0) await expect(entry).toHaveCount(0);
      else {
        await expect(page.locator('#run-item-status')).toHaveText('Feat picks available');
        await page.reload();
        await use(page.locator('#feat-continue'));
        await expect(page.locator('#run-item-status')).toBeEmpty();
        await use(entry);
        await use(page.locator('#feat-entry-mage'));
        await use(page.getByRole('radio', { name: /Shield/ }));
        await use(page.locator('#feat-picker-confirm'));
        await expect(page.getByRole('dialog')).toContainText('Learned Shield.');
        await use(page.locator('#feat-picker-defer'));
        await expect(rewards).toBeVisible();
        await page.screenshot({ path: info.outputPath('reward.png') });
      }
      const potion = rewards.getByRole('button', { name: /healing draught/i });
      await use(await potion.count() ? potion : rewards.getByRole('button').first());
      await use(page.locator('#item-confirm'));
      await expect(page.locator('#run-start-encounter')).toBeVisible();
    }
    await use(entry);
    await use(page.locator('#feat-entry-fighter'));
    await use(page.getByRole('radio', { name: /Taunt/ }));
    await use(page.locator('#feat-picker-confirm'));
    await expect(page.getByRole('dialog')).toContainText('Learned Taunt.');
    await use(page.locator('#feat-picker-defer'));
    await use(page.locator('#run-start-encounter'));
    await ready(page);
    const accepted = (await readSession(page)).state;
    await expect.poll(async () => (await checkpoint()).battle?.state).toEqual(accepted);
    await page.reload();
    await use(page.locator('#feat-continue'));
    await ready(page);
    expect((await readSession(page)).state).toEqual(accepted);
    const actions = (await checkpoint()).battle!.catalog.abilities;
    expect(actions).toHaveProperty('ability:shield');
    expect(actions).toHaveProperty('ability:taunt');
    expect(actions).not.toHaveProperty('ability:second_wind');
    await expect(entry).toHaveCount(0);
    expect(await page.pageErrors()).toEqual([]);
  });
});

test('a stale tab cannot spend the same earned pick twice or recover over the winning primary', async ({ page, context }) => {
  const other = await context.newPage();
  await page.goto(path);
  await page.evaluate(({ key, bytes }) => localStorage.setItem(key, bytes), { key: DUNGEON_KEYS.primary, bytes: await victory() });
  await page.reload();
  // Both tabs must finish their independent non-queuing save reviews
  // before testing two choices against the same earned checkpoint.
  await expect(page.locator('#feat-continue')).toBeVisible();
  await other.goto(path);
  await expect(other.locator('#feat-continue')).toBeVisible();
  for (const tab of [page, other]) {
    await tab.locator('#feat-continue').click();
    await tab.locator('#dungeon-feat-party').click();
    await tab.locator('#feat-entry-fighter').click();
    await tab.getByRole('radio').nth(tab === page ? 0 : 1).click();
  }
  await page.locator('#feat-picker-confirm').click();
  await expect(page.getByRole('dialog')).toContainText('Learned Second Wind.');
  const accepted = await primary(page);
  await other.locator('#feat-picker-confirm').click();
  await expect(other.getByRole('dialog')).toContainText('No feat pick is currently available.');
  expect(await primary(other)).toBe(accepted);
  await other.reload();
  await expect(other.locator('#feat-continue')).toBeVisible();
  await expect(other.locator('#feat-restore')).toHaveCount(0);
  await page.evaluate(key => localStorage.setItem(key, 'unreadable'), DUNGEON_KEYS.primary);
  await other.locator('#feat-continue').click();
  await expect(other.getByRole('alert')).toContainText('save changed');
  await expect(other.locator('#feat-restore, #feat-start, #feat-continue')).toHaveCount(0);
  const download = other.waitForEvent('download');
  await other.getByRole('button', { name: 'Export primary' }).click();
  expect((await download).suggestedFilename()).toBe('tactics-guru-primary.json');
  expect(await primary(other)).toBe('unreadable');
});

test('a deferred pick stays available from the sheet after an ordinary step', async ({ page, isMobile }) => {
  await page.goto(path);
  await expect(page.locator('#feat-review-screen h1')).toBeVisible();
  await page.evaluate(({ key, bytes }) => localStorage.setItem(key, bytes), { key: DUNGEON_KEYS.primary, bytes: await victory() });
  await page.reload();
  await page.locator('#feat-continue').click();
  await step(page, 'north', isMobile);
  await page.locator('#dungeon-hero-fighter').click();
  await page.getByRole('button', { name: 'Choose Fighter feat' }).click({ timeout: 4000 });
  await expect(page.getByRole('radio')).toHaveCount(2);
  await page.locator('#feat-picker-defer').click();
  await expect(page.locator('#dungeon-hero-fighter')).toBeFocused();

  // A lost acknowledgement may still leave the selected option durable.
  await page.locator('#dungeon-feat-party').click();
  await page.locator('#feat-entry-fighter').click();
  await page.getByRole('radio').first().click();
  await page.evaluate(key => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      write.call(this, name, value);
      if (name === key) {
        Storage.prototype.setItem = write;
        throw Error('lost write acknowledgement');
      }
    };
  }, DUNGEON_KEYS.primary);
  await page.locator('#feat-picker-confirm').click();
  await expect(page.getByRole('dialog')).toContainText('Could not verify the save');
  await expect(page.locator('#feat-picker-confirm')).toBeDisabled();
  const accepted = await primary(page);
  await page.locator('#feat-picker-check').click();
  await expect(page.getByRole('dialog')).toContainText('No feat pick is currently available.');
  await page.locator('#feat-picker-defer').click();
  expect(await primary(page)).toBe(accepted);
  await page.locator('#dungeon-hero-fighter').click();
  await expect(page.locator('.dungeon-sheet')).toContainText('second wind');
});

for (const mode of ['dungeon', 'run'] as const) {
  test('review a pending battle save in ' + mode, async ({ page, isMobile }) => {
    const dungeon = mode === 'dungeon';
    const key = (dungeon ? DUNGEON_KEYS : RUN_STORAGE_KEYS).primary;
    let text = dungeon ? dungeonFeatJourney.fresh('checkpoint', 73)! : shortFeatJourney.fresh('checkpoint', 90)!;
    if (dungeon) {
      for (const destination of [25,26,46,66]) {
        const state = (await dungeonFeatJourney.read(text))!;
        text = (await dungeonFeatJourney.next(state, { type: 'step', command: {
          id: state.id, depth: 1, revision: state.revision, destination,
        } }))!;
      }
    } else text = (await shortFeatJourney.next((await shortFeatJourney.read(text))!, { type: 'begin' }))!;
    const use = async (node: Locator) => {
      if (isMobile) await node.tap();
      else { await node.focus(); await page.keyboard.press('Enter'); }
    };
    await page.goto(dungeon ? path : './?game=run&entry=new&feats=local');
    await expect(page.locator('#feat-review-screen h1')).toBeVisible();
    await page.evaluate(({ key, text }) => localStorage.setItem(key, text), { key, text });
    await page.reload();
    await use(page.locator('#feat-continue'));
    await ready(page);
    const review = page.getByRole('button', { name: 'Review save' });
    await expect(review).toBeEnabled();
    const state = (await readSession(page)).state;
    const active = (await (dungeon ? dungeonFeatJourney : shortFeatJourney).read(text))!.battle!;
    const session = await readSession(page);
    expect(session.replay ?? session.continuation).toMatchObject({ battlefield: active.battlefield });
    if (!dungeon) expect(active.battlefield).toMatchObject({ kind: 'generated', biome: 'desert' });
    await page.screenshot({ path: test.info().outputPath(mode + '-entry.png'), scale: 'css' });
    await page.evaluate(lockKey => {
      const request = navigator.locks.request.bind(navigator.locks);
      const held = new Promise<void>(release => Object.assign(window, { releaseReview: release }));
      // Keep the delay on this document's LockManager prototype. WebKit
      // may replace an unreferenced WebIDL wrapper between evaluations.
      Object.defineProperty(Object.getPrototypeOf(navigator.locks), 'request', { configurable: true, value:
        async (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => {
          if (name === lockKey) {
            document.documentElement.dataset.waitingForWrite = 'true';
            await held;
          }
          return request(name, options, callback);
        } });
    }, dungeon ? key + ':writer' : key);
    await playCommand(page, playerDecision(state, active.catalog), state, node => isMobile ? node.tap() : node.click());
    await expect(page.locator('html')).toHaveAttribute('data-waiting-for-write', 'true');
    await expect(page.locator('#battle-persistence')).toHaveText('Saving…');
    await expect.poll(async () => (await readSession(page)).state.commandCount).toBeGreaterThan(state.commandCount);
    await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
    const accepted = (await readSession(page)).state;
    await use(review);
    await expect(review).toBeDisabled();
    await expect(page.locator('#feat-continue')).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { releaseReview(): void }).releaseReview());
    await use(page.locator('#feat-continue'));
    await ready(page);
    const resumed = await readSession(page);
    expect(resumed.continuation).toMatchObject({ battlefield: active.battlefield });
    expect(resumed.state).toEqual(accepted);
    expect(await page.pageErrors()).toEqual([]);
  });
}
