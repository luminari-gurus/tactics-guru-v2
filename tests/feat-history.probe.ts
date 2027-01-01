import { playCommand, readSession } from './helpers/battlePolicy';
import { expect, test } from './helpers/forceRailControls';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { dungeonFeatJourney } from '../src/domain/dungeonFeatJourney';

test.use({ launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } });

test('restoring a cached playtest tab rechecks the current primary before continuing', async ({ page }) => {
  await page.addInitScript(() => window.addEventListener('pageshow', event => {
    if (event.persisted) console.debug('feat-playtest-restored');
  }));
  const first = dungeonFeatJourney.fresh('history', 73)!;
  await page.goto('./?game=dungeon&feats=local');
  await expect(page.locator('#feat-review-screen h1')).toBeVisible();
  await page.evaluate(({ key, text }) => localStorage.setItem(key, text), { key: DUNGEON_KEYS.primary, text: first });
  await page.reload();
  await page.locator('#feat-continue').click();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  await page.goto('./');
  const current = (await dungeonFeatJourney.read(first))!;
  const moved = (await dungeonFeatJourney.next(current, { type: 'step',
    command: { id: current.id, depth: 1, revision: 0, destination: 25 } }))!;
  await page.evaluate(({ key, text }) => localStorage.setItem(key, text), { key: DUNGEON_KEYS.primary, text: moved });
  await Promise.all([
    page.waitForEvent('console', message => message.text() === 'feat-playtest-restored'),
    page.evaluate(() => { setTimeout(() => history.back(), 0); }),
  ]);
  await page.locator('#feat-continue').click();
  await expect(page.locator('#dungeon-map')).toHaveAttribute('data-position', '25');
  expect(await page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary)).toBe(moved);
});

test('Saved covers both accepted commands behind a delayed write', async ({ page }) => {
  const start = dungeonFeatJourney.fresh('queued-commands', 73)!;
  let text = start;
  for (const destination of [25,26,46,66]) {
    const state = (await dungeonFeatJourney.read(text))!;
    text = (await dungeonFeatJourney.next(state, { type: 'step', command: {
      id: state.id, depth: 1, revision: state.revision, destination,
    } }))!;
  }
  await page.goto('./?game=dungeon&feats=local');
  await expect(page.locator('#feat-review-screen h1')).toBeVisible();
  await page.evaluate(({ key, text }) => localStorage.setItem(key, text), { key: DUNGEON_KEYS.primary, text });
  await page.reload();
  await page.locator('#feat-continue').click();
  const game = page.locator('#game'), save = page.locator('#battle-persistence');
  await expect(game).toHaveAttribute('data-phase', 'player', { timeout: 15_000 });
  await page.evaluate(key => {
    const request = navigator.locks.request.bind(navigator.locks);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const early: number[] = [];
    const status = document.querySelector('#battle-persistence')!;
    new MutationObserver(() => {
      if (status.textContent === 'Saved on this device') early.push(JSON.parse(localStorage.getItem(key)!).commands.length);
    }).observe(status, { childList: true });
    Object.assign(window, { releaseWrite: release, acknowledgements: early });
    Object.defineProperty(navigator.locks, 'request', { configurable: true, value:
      async (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => {
        if (name === key + ':writer') await held;
        return request(name, options, callback);
      } });
  }, DUNGEON_KEYS.primary);
  await playCommand(page, { type: 'move', unitId: 1, to: { x: 5, y: 5 } });
  await expect.poll(async () => (await readSession(page)).state.commandCount).toBe(1);
  await expect(game).toHaveAttribute('data-phase', 'player');
  await playCommand(page, { type: 'useAbility', unitId: 1, abilityId: 'ability:basic_attack', target: { unitId: 4 } });
  await expect.poll(async () => (await readSession(page)).state.commandCount).toBe(2);
  const accepted = (await readSession(page)).state;
  await expect(save).toHaveText('Saving…');
  await page.evaluate(() => (window as unknown as { releaseWrite(): void }).releaseWrite());
  await expect(save).toHaveText('Saved on this device');
  expect(await page.evaluate(() => (window as unknown as { acknowledgements: number[] }).acknowledgements)).toEqual([2]);
  await page.reload();
  await page.locator('#feat-continue').click();
  await expect(game).toHaveAttribute('data-phase', 'player', { timeout: 15_000 });
  expect((await readSession(page)).state).toEqual(accepted);
});
