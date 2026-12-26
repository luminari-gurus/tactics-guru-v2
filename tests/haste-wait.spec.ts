import type { Locator, Page } from '@playwright/test';
import { COMBAT_CONTROLS_KEY } from '../src/ui/combatControls';
import { readSession, settledReport } from './helpers/battlePolicy';
import { boxedInHasteStrike } from './helpers/hasteBattle';
import { expect, test } from './helpers/startupDiagnostics';

// Haste is not issued to players yet, so this mounts the real battle scene and its Wait handler
// on a battle issued from a saved Mage L6 Haste pick.
const { state } = boxedInHasteStrike();

async function open(page: Page) {
  await page.addInitScript(key => localStorage.setItem(key, 'rail'), COMBAT_CONTROLS_KEY);
  await page.goto('/tests/fixtures/abilities/?haste-strike');
  await expect(page.locator('#game')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect((await readSession(page)).state).toEqual(state);
}
/** How often the Fighter's turn was ended since the page opened. */
async function turnsEnded(page: Page) {
  const { replay, continuation } = await readSession(page);
  const history = replay ?? continuation;
  if (!history) throw Error('The battle kept no command history');
  return history.commands.filter(command => command.type === 'endTurn' && command.unitId === 1).length;
}
const endTurnDialog = (page: Page) => page.getByRole('dialog', { name: 'End Turn?', exact: true });

test('Wait warns a boxed-in hero before giving up a ready Haste strike', async ({ page, isMobile }) => {
  await open(page);
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  const dialog = endTurnDialog(page);

  if (isMobile) await page.locator('#battle-next').tap();
  else await page.keyboard.press('w');
  await expect(dialog).toContainText('This unit can still make a Haste strike. End turn anyway?');
  await activate(dialog.getByRole('button', { name: 'Cancel', exact: true }));
  await expect(dialog).toBeHidden();
  expect((await readSession(page)).state).toEqual(state);

  await activate(page.locator('#battle-next'));
  await activate(dialog.getByRole('button', { name: 'End Turn', exact: true }));
  await expect(dialog).toBeHidden();
  await expect.poll(() => turnsEnded(page)).toBe(1);
  await settledReport(page);
  expect(await turnsEnded(page)).toBe(1);
});

test('Wait ends the turn at once after the Haste strike is used', async ({ page, isMobile }) => {
  await open(page);
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  await activate(page.locator('#battle-controls [data-action="haste-strike"]'));
  await page.locator('#battle-target').selectOption('2,3');
  await activate(page.getByRole('button', { name: 'Review Haste strike', exact: true }));
  await activate(page.getByRole('dialog').getByRole('button', { name: 'Give up movement and strike', exact: true }));
  await expect.poll(async () => (await readSession(page)).state.units.find(unit => unit.id === 1)?.hasMoved).toBe(true);
  await settledReport(page);
  expect(await turnsEnded(page)).toBe(0);

  await activate(page.locator('#battle-next'));
  await expect.poll(() => turnsEnded(page)).toBe(1);
  await expect(endTurnDialog(page)).toBeHidden();
});
