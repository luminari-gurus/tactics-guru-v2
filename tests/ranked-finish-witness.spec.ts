import { test, expect } from '@playwright/test';

test('synthetic delayed ranked finish keeps owner-scoped messages truthful', async ({ page }) => {
  await page.goto('/tests/fixtures/ranked-finish/');
  const defeat = page.locator('#defeat');
  const hall = page.locator('#hall');
  for (const view of [defeat, hall]) {
    await expect(view).toContainText('Ranked finish pending upload.');
    await expect(view).not.toContainText('Sign in');
  }
  expect(await page.evaluate(() => (window as any).fixture.requests)).toHaveLength(1);
  await page.evaluate(() => (window as any).fixture.setOwner('cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee'));
  await expect(hall).toBeHidden();
  await expect(defeat).toBeEmpty();
  await page.evaluate(() => (window as any).fixture.reply('pending'));
  await page.evaluate(() => { (window as any).fixture.setOwner('bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'); (window as any).fixture.flush(); });
  await expect.poll(() => page.evaluate(() => (window as any).fixture.requests.length)).toBe(2);
  expect(await page.evaluate(() => (window as any).fixture.requests[1])).toMatchObject({ owner: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', replay: expect.any(String) });
  expect(await page.evaluate(() => (window as any).fixture.requests[1].replay)).toBeTruthy();
  await page.evaluate(() => (window as any).fixture.reply('pending'));
  for (const view of [defeat, hall]) await expect(view).toContainText('Ranked finish pending verification.');
  await page.evaluate(() => (window as any).fixture.setOwner(undefined));
  await expect(defeat).toBeEmpty();
  await expect(hall).toBeHidden();
  await page.evaluate(() => (window as any).fixture.setOwner('cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee'));
  await page.evaluate(() => (window as any).fixture.flush());
  await expect(hall).toBeHidden();
  expect(await page.evaluate(() => (window as any).fixture.requests)).toHaveLength(2);
  await page.evaluate(() => { (window as any).fixture.setOwner('bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'); (window as any).fixture.flush(); });
  await expect.poll(() => page.evaluate(() => (window as any).fixture.requests.length)).toBe(3);
  expect(await page.evaluate(() => (window as any).fixture.requests[2])).toEqual({ owner: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', replay: undefined });
  await page.evaluate(() => (window as any).fixture.reply('verified'));
  for (const view of [defeat, hall]) await expect(view).toContainText('Ranked finish verified.');
});
