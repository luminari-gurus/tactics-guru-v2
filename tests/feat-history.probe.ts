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
