import type { Locator, Page } from '@playwright/test';
import { previewFireball } from '../src/domain/combat';
import { FIREBALL } from '../src/domain/fireball';
import { dispatch } from '../src/domain/turns';
import { COMBAT_CONTROLS_KEY } from '../src/ui/combatControls';
import { readSession, settledReport, tapBoard } from './helpers/battlePolicy';
import { mageFireballTurn } from './helpers/fireballBattle';
import { expect, test } from './helpers/startupDiagnostics';

// Class feats are not issued to players yet, so this mounts the real battle scene
// on a battle issued from a saved Mage L6 Fireball pick.
const { catalog, state } = mageFireballTurn();
const cast = { type: 'useAbility', unitId: 3, abilityId: FIREBALL.id, target: { cell: { x: 3, y: 3 } } } as const;
function legal<T extends { ok: boolean }>(result: T) {
  if (!result.ok) throw Error(`Fireball fixture rejected: ${JSON.stringify(result)}`);
  return result as Extract<T, { ok: true }>;
}
const area = legal(previewFireball(state, cast, catalog));
const resolved = legal(dispatch(state, cast, catalog));

async function open(page: Page, skin: 'rail' | 'radial') {
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [COMBAT_CONTROLS_KEY, skin]);
  await page.goto('/tests/fixtures/abilities/?fireball');
  await expect(page.locator('#game')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  await expect(page.locator('body')).toHaveAttribute('data-combat-skin', skin);
  expect((await readSession(page)).state).toEqual(state);
}
/** Nothing is spent: no action, battle use, health or random draw. */
async function expectUntouched(page: Page) {
  const session = await readSession(page);
  expect(session.pending).toBeNull();
  expect(session.events).toEqual([]);
  expect(session.state).toEqual(state);
}
async function expectReviewed(review: Locator) {
  await expect(review).toContainText('Friendly fire: the blast hits allies or the caster.');
  await expect(review).toContainText(`tiles ${area.cells.map(({ x, y }) => `(${x}, ${y})`).join(', ')}`);
  for (const unit of area.targets) await expect(review).toContainText(`#${unit.unitId}`);
  await expect(review).toContainText('Mage #3 (caster)');
  await expect(review).toContainText('4d6 fire; Dexterity save DC 12 halves damage');
}
async function expectCast(page: Page) {
  // The flare covers the reviewed tiles, then the accepted result matches the domain.
  await expect.poll(async () => (await settledReport(page)).fireballImpact, { intervals: [50] }).toEqual(area.cells);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  const session = await readSession(page);
  expect(session.state).toEqual(resolved.state);
  expect(session.events).toEqual(resolved.events);
}

test('Fireball rail: the drawn area and named units match the cast, and cancelling spends nothing', async ({ page, isMobile }) => {
  await open(page, 'rail');
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  const ability = (id: string) => page.locator(`#battle-controls [data-action="${id}"]`);
  // Fireball is an extra action beside the Mage's Magic Missile signature.
  for (const id of ['ability:magic_missile', FIREBALL.id]) await expect(ability(id)).toBeEnabled();
  const aim = async () => {
    await activate(ability(FIREBALL.id));
    await page.locator('#battle-target').selectOption('3,3');
    await expectReviewed(page.locator('#battle-preview'));
    const drawn = (await settledReport(page)).targets as { cell: { x: number; y: number } }[];
    expect(drawn.map(overlay => overlay.cell)).toEqual(area.cells);
  };
  await aim();
  await page.screenshot({ path: test.info().outputPath('fireball-preview.png') });
  if (isMobile) await page.locator('#battle-cancel').tap();
  else await page.keyboard.press('Escape');
  await expect(page.locator('#battle-review')).toBeDisabled();
  await expectUntouched(page);

  await aim();
  await activate(page.getByRole('button', { name: 'Confirm action', exact: true }));
  const dialog = page.getByRole('dialog', { name: 'Friendly fire?', exact: true });
  await expectReviewed(dialog);
  if (isMobile) await dialog.getByRole('button', { name: 'Cancel', exact: true }).tap();
  else await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expectUntouched(page);

  await aim();
  await activate(page.getByRole('button', { name: 'Confirm action', exact: true }));
  await activate(dialog.getByRole('button', { name: 'Cast Fireball', exact: true }));
  await expectCast(page);
});

test('Fireball radial: aiming at a tile reviews the same area before it can be cast', async ({ page, isMobile }) => {
  await open(page, 'radial');
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  const dialog = page.getByRole('dialog', { name: 'Friendly fire?', exact: true });
  const aim = async () => {
    await tapBoard(page, cast.target.cell);
    // Fireball is the only learned ability that can aim at this empty tile, so Special opens its review directly.
    await activate(page.locator('#battle-radial-special'));
    await expectReviewed(dialog);
    const session = await readSession(page);
    expect(session.pending).toEqual(cast);
    expect(session.state).toEqual(state);
  };
  await aim();
  if (isMobile) await dialog.getByRole('button', { name: 'Cancel', exact: true }).tap();
  else await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expectUntouched(page);
  await aim();
  await activate(dialog.getByRole('button', { name: 'Cast Fireball', exact: true }));
  await expectCast(page);
});
