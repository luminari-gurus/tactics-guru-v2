import { expect, railTest as test } from './helpers/dungeonEntropy';
import { openSavedDungeon, dungeonSnapshot, expectSameProgress } from './helpers/dungeonTraversal';
import { atEncounter } from './helpers/dungeonFixtures';
import { freshDungeon, startDungeonBattle } from '../src/domain/dungeon';

for (const battle of [false, true]) test(`End Run: cancel and confirm from ${battle ? 'battle' : 'overworld'}`, {
 tag: '@desktop-chromium-portrait-webkit',
}, async ({ page, isMobile }) => {
 let state = freshDungeon(`end-run-${battle ? 'battle' : 'map'}`, 64);
 if (battle) { const made = startDungeonBattle(atEncounter(state)); if (!made.ok) throw Error(made.reason); state = made.state; }
 await openSavedDungeon(page, state);
 if (battle) await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 else await expect(page.locator('#dungeon-map')).toBeVisible();
 const button = page.getByRole('button', { name: 'End Run', exact: true });
 const before = await dungeonSnapshot(page);
 if (isMobile) await button.tap(); else { await button.focus(); await page.keyboard.press('Enter'); }
 const dialog = page.getByRole('dialog', { name: 'End Run?' });
 await expect(dialog).toHaveAccessibleDescription(/no longer be resumable/);
 if (isMobile) await dialog.getByRole('button', { name: 'Cancel' }).tap(); else await page.keyboard.press('Escape');
 await expect(dialog).toBeHidden();
 await expect(button).toBeFocused();
 expectSameProgress(await dungeonSnapshot(page), before);
 if (isMobile) await button.tap(); else await button.click();
 const confirm = dialog.getByRole('button', { name: 'End Run', exact: true });
 if (isMobile) await confirm.tap(); else await confirm.click();
 await expect(page.locator('#main-menu')).toBeVisible();
 await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
 await page.reload();
 await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
 await page.goto('./?game=dungeon');
 await expect(page.locator('#main-menu')).toBeVisible();
});

test('End Run returns to the menu after playing unsaved with storage denied', {
 tag: '@desktop-chromium-portrait-webkit',
}, async ({ page, isMobile }) => {
 await page.addInitScript(() => {
  Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } });
  Object.defineProperty(navigator, 'locks', { value: undefined });
 });
 const activate = async (button: ReturnType<typeof page.getByRole>) => {
  if (isMobile) await button.tap(); else await button.click();
 };
 await page.goto('./?game=dungeon&entry=recovery');
 await activate(page.getByRole('button', { name: 'Play unsaved dungeon', exact: true }));
 await activate(page.getByRole('button', { name: 'End Run', exact: true }));
 const dialog = page.getByRole('dialog', { name: 'End Run?' });
 await activate(dialog.getByRole('button', { name: 'End Run', exact: true }));
 await expect(page.locator('#main-menu')).toBeVisible();
 await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
});
