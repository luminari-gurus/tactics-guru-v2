import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { localWorker } from './localFixture.mjs';
import { staging } from './releaseFixture.mjs';

test('only a deliberate form submission in the issuing browser sets the session', async t => {
  const origin = 'https://stage.invalid';
  const { mf, options } = await localWorker(t);
  const messages = staging(options, origin);
  await mf.setOptions(options);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  let callback = false;
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<main>Game</main>' });
    assert.equal(url.search, '');
    const res = await mf.dispatchFetch(url.href, { method: req.method(), headers: await req.allHeaders(),
      body: req.postDataBuffer() ?? undefined, redirect: 'manual' });
    const headers = Object.fromEntries(res.headers);
    delete headers['content-length'];
    delete headers['content-encoding'];
    if (res.headers.has('set-cookie')) headers['set-cookie'] = res.headers.getSetCookie().join('\n');
    // Playwright skips the intercepted redirect hop. Assert the destination and retain the actual cookies.
    if (res.status === 303) {
      assert.equal(headers.location, origin + '/?account=verify');
      callback = true;
      delete headers.location;
      return route.fulfill({ status: 200, headers, body: '' });
    }
    await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
  });
  await page.goto(origin);
  const status = await page.evaluate(async () => (await fetch('/api/auth/sign-in/magic-link', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'player@example.invalid', callbackURL: location.origin + '/?account=verify' }),
  })).status);
  assert.equal(status, 200);
  const [, link, , code] = messages[0].message.textContent.split('\n');
  assert.equal(link, origin + '/api/auth/confirm');
  await page.goto(link);
  assert.equal(await page.evaluate(() => document.cookie), '');
  const session = () => page.evaluate(async () => (await fetch('/api/auth/get-session')).json());
  assert.equal((await context.cookies()).some(c => c.name.includes('session_token')), false);
  await page.getByLabel('Email code').fill(code);
  await Promise.all([page.waitForResponse(r => r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Confirm sign-in' }).click()]);
  assert.equal(callback, true);
  await page.goto(origin + '/?account=verify');
  assert.equal((await session()).user.emailVerified, true);
  assert.equal((await context.cookies()).some(c => c.name === '__Host-tg-confirm'), false);
});
