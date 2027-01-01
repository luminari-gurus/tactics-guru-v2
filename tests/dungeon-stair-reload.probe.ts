import { freshLocalDungeon } from '../src/domain/dungeon';
import { encodeDungeon } from '../src/domain/dungeonSaveEnvelope';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { atStairApproach } from './helpers/dungeonFixtures';
import { acceptedDungeonSnapshot, dungeonSnapshot, expectDungeonResumed, expectSameProgress, openDungeonWithStorage } from './helpers/dungeonTraversal';
import { expect, railTest as test } from './helpers/startupDiagnostics';

// Restore #268's rapid goto -> reload loop outside the ordinary stair journey.
// Seed before navigation: today's persistent route redirects to the menu without a save.
test('reload unavailable stairs with compass', async ({ page, isMobile }) => {
  test.setTimeout(240_000);
  for (const direction of ['ascend', 'descend'] as const) {
    const before = atStairApproach(freshLocalDungeon('stairs-browser', 1), direction);
    const saved = encodeDungeon(before);
    if (!saved.ok) throw Error(saved.reason);
    await openDungeonWithStorage(page, { [DUNGEON_KEYS.primary]: saved.text });
    await page.reload();
    await expectDungeonResumed(page);
    expectSameProgress(await dungeonSnapshot(page), before);

    const { descriptor, position } = before.floors[0];
    const cell = direction === 'ascend' ? descriptor.upstairs : descriptor.downstairs;
    const delta = cell - position;
    const compass = delta === -1 ? 'west' : delta === 1 ? 'east' : delta < 0 ? 'north' : 'south';
    const button = page.locator('#dungeon-step-' + compass);
    if (isMobile) await button.tap();
    else await button.click();
    const after = await acceptedDungeonSnapshot(page, before, before.revision + 1);
    expect(after.depth).toBe(1);
    expect(after.floors[0].position).toBe(cell);
    await page.reload();
    await expectDungeonResumed(page);
    expectSameProgress(await dungeonSnapshot(page), after);
  }
  // Retain diagnostics for page errors even when the dungeon subsequently reaches ready.
  expect((await page.pageErrors({ filter: 'all' })).length).toBe(0);
});

// A controlled root module failure is distinct from a stalled dynamic import.
test('reload unavailable stairs with compass after a failed entry request', async ({ page, isMobile }) => {
  const before = atStairApproach(freshLocalDungeon('entry-recovery', 1), 'descend');
  const saved = encodeDungeon(before);
  if (!saved.ok) throw Error(saved.reason);
  await openDungeonWithStorage(page, { [DUNGEON_KEYS.primary]: saved.text });
  await expectDungeonResumed(page);
  const entry = await page.locator('script[type="module"][src]').first().evaluate(script => (script as HTMLScriptElement).src);
  const bytes = () => page.evaluate(keys => [localStorage.getItem(keys.primary), localStorage.getItem(keys.backup)], DUNGEON_KEYS);
  const stored = await bytes();
  await page.route(entry, route => route.abort('failed'), { times: 1 });
  const failed = page.waitForEvent('requestfailed', req => req.url() === entry);
  await page.reload();
  await failed;
  expect(await page.evaluate(() => document.readyState)).toBe('complete');
  await expect(page.locator('#dungeon-screen')).toHaveCount(0);
  expect(await bytes()).toEqual(stored);
  await expect(page.getByRole('alert')).toContainText('Dungeon could not load');
  const reload = page.getByRole('button', { name: 'Reload dungeon' });
  if (isMobile) await reload.tap();
  else { await reload.focus(); await page.keyboard.press('Enter'); }
  await expectDungeonResumed(page);
  expectSameProgress(await dungeonSnapshot(page), before);
  await expect(reload).toHaveCount(0);
  await expect(page.locator('#dungeon-map')).toBeVisible();
});
