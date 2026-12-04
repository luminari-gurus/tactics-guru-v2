import { expect, railTest as test } from './helpers/dungeonEntropy';
import { openSavedDungeon, dungeonSnapshot, expectSameProgress, settledDungeonSnapshot } from './helpers/dungeonTraversal';
import { atEncounter } from './helpers/dungeonFixtures';
import { freshDungeon, startDungeonBattle } from '../src/domain/dungeon';
import { dungeonEndKey } from '../src/persistence/dungeonEndReceipt';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';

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

test('End Run can be dismissed while the primary save lock is held and retried after release', {
 tag: '@desktop-chromium-portrait-webkit',
}, async ({ page, isMobile }) => {
 const state = freshDungeon('end-run-lock', 64);
 await openSavedDungeon(page, state);
 const before = await dungeonSnapshot(page);
 const lockTab = await page.context().newPage();
 await lockTab.goto('./?game=menu');
 await lockTab.evaluate(key => new Promise<void>(granted => {
  void navigator.locks.request(key, () => new Promise<void>(release => {
   window.addEventListener('release-test-dungeon-lock', () => release(), { once: true });
   granted();
  }));
 }), DUNGEON_KEYS.primary);
 const activate = isMobile ? 'tap' : 'click';
 const button = page.getByRole('button', { name: 'End Run', exact: true });
 const confirmation = page.getByRole('dialog', { name: 'End Run?' });
 const dialog = page.getByRole('dialog');
 try {
  await button[activate]();
  await confirmation.getByRole('button', { name: 'End Run', exact: true })[activate]();
  const dismiss = dialog.getByRole('button', { name: /^(Cancel|Close)$/ });
  await expect(dismiss).toBeVisible({ timeout: 3000 });
  if (isMobile) await dismiss.tap(); else await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
 } finally {
  await lockTab.evaluate(() => window.dispatchEvent(new Event('release-test-dungeon-lock')));
  await lockTab.close();
 }
 expectSameProgress(await settledDungeonSnapshot(page), before);
 expect(await page.evaluate(key => localStorage.getItem(key), dungeonEndKey(state.id))).toBeNull();
 await button[activate]();
 await confirmation.getByRole('button', { name: 'End Run', exact: true })[activate]();
 await expect(page.locator('#main-menu')).toBeVisible();
 await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
});

for (const transient of [true, false]) test(transient
 ? 'End Run completes after a transient failure reading the committed receipt'
 : 'End Run rechecks a persistently unreadable committed receipt', {
 tag: '@desktop-chromium-portrait-webkit',
}, async ({ page, isMobile }) => {
 const state = freshDungeon('end-run-receipt-read', 64);
 await page.addInitScript(({ key, transient }) => {
  const setItem = Storage.prototype.setItem;
  const getItem = Storage.prototype.getItem;
  let receiptWritten = false;
  let failedFirstRead = false;
  Storage.prototype.setItem = function (name, value) {
   setItem.call(this, name, value);
   if (this === localStorage && name === key) receiptWritten = true;
  };
  Storage.prototype.getItem = function (name) {
   if (this === localStorage && name === key && receiptWritten &&
       (transient ? !failedFirstRead : !sessionStorage.getItem('test:end-receipt-readable'))) {
    failedFirstRead = true;
    sessionStorage.setItem('test:end-receipt-read-failed', 'yes');
    throw new DOMException('End receipt read failed', 'SecurityError');
   }
   return getItem.call(this, name);
  };
 }, { key: dungeonEndKey(state.id), transient });
 await openSavedDungeon(page, state);
 const activate = isMobile ? 'tap' : 'click';
 await page.getByRole('button', { name: 'End Run', exact: true })[activate]();
 await page.getByRole('dialog', { name: 'End Run?' }).getByRole('button', { name: 'End Run', exact: true })[activate]();
 await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test:end-receipt-read-failed'))).toBe('yes');
 if (!transient) {
  const uncertain = page.getByRole('dialog', { name: 'End Run status uncertain' });
  const check = uncertain.getByRole('button', { name: 'Check again' });
  await expect(uncertain).toHaveAccessibleDescription(/could not confirm whether this dungeon ended/);
  await check[activate]();
  await expect(uncertain).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('test:end-receipt-readable', 'yes'));
  await check[activate]();
 }
 await expect(page.locator('#main-menu')).toBeVisible();
 const resume = page.getByRole('button', { name: 'Continue', exact: true });
 await expect(resume).toBeDisabled();
 await page.reload();
 await expect(resume).toBeDisabled();
});
