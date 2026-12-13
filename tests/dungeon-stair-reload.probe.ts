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
