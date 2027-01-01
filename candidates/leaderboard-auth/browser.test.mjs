import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { migrate } from '../../src/server/leaderboard/migrations.ts';
import { ProfileInventories, storedInventory } from '../../src/server/leaderboard/profileInventories.ts';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { localWorker } from './localFixture.mjs';

const { chromium } = createRequire(import.meta.url)('@playwright/test');
const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');
const origin = 'https://game.invalid';
const entry = buildSync({ entryPoints: ['browser.ts'], bundle: true, write: false,
  define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', VITE_D1_ACCOUNT_ORIGIN: origin }) } }).outputFiles[0].text;
const bundle = buildSync({ stdin: { resolveDir: import.meta.dirname, contents: `
  import { GuestTransfer } from '../../src/persistence/guestTransfer.ts';
  import { ACCOUNT_INVENTORY_KEYS as keys, GUEST_TRANSFER_KEY as marker } from '../../src/persistence/accountStorage.ts';
  import { encodeAccountInventory } from '../../src/domain/accountInventory.ts';
  import { payForCraft } from '../../src/domain/crafting.ts';
  import { freshLocalDungeon } from '../../src/domain/dungeon.ts';
  Object.assign(window, { GuestTransfer, keys, marker, encodeAccountInventory, payForCraft, freshLocalDungeon });
` }, define: { 'import.meta.env': '{}' }, bundle: true, write: false }).outputFiles[0].text;

test('same-origin account controls with a parked lost guest acknowledgement', async t => {
  const { mf, game, database, mailbox, outbound } = await localWorker(t);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const paths = [];
  let truncatePending = false;
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' });
    paths.push(url.pathname);
    const headers = await req.allHeaders();
    assert.equal(headers.authorization, undefined);
    const res = await mf.dispatchFetch(req.url(), { method: req.method(), headers,
      body: req.postDataBuffer() ?? undefined, redirect: 'manual' });
    const result = Object.fromEntries(res.headers);
    delete result['content-encoding'];
    delete result['content-length'];
    if (res.headers.has('set-cookie')) result['set-cookie'] = res.headers.getSetCookie().join('\n');
    // Playwright does not intercept the second hop of an intercepted redirect.
    // Preserve Set-Cookie and follow the exact Worker Location as a new navigation.
    if (res.status === 302) {
      assert.equal(result.location, origin + '/?account=verify');
      delete result.location;
      return route.fulfill({ status: 200, headers: result, contentType: 'text/html', body: '<!doctype html>' });
    }
    const body = Buffer.from(await res.arrayBuffer());
    await route.fulfill({ status: res.status, headers: result,
      body: truncatePending && res.status === 202 ? body.subarray(0, 1) : body });
  });
  const load = async () => {
    await page.addScriptTag({ content: bundle });
    await page.locator('main').evaluate(node => node.setAttribute('data-local-d1-accounts', ''));
    await page.addScriptTag({ content: entry });
  };
  await page.goto(origin);
  await page.addScriptTag({ content: bundle });
  await page.addScriptTag({ content: entry });
  const legacy = new DatabaseSync(':memory:');
  t.after(() => legacy.close());
  migrate(legacy);
  const prior = { owner: randomUUID(), email: 'alice@example.invalid', subject: randomUUID() };
  const { owner, email } = prior;
  const session = { issuer: 'https://old.invalid/auth/v1', subject: prior.subject,
    sessionId: randomUUID(), expiresAt: Date.now() + 60000 };
  legacy.prepare('INSERT INTO player_profiles(id,issuer,subject,created_at) VALUES (?,?,?,1)')
    .run(owner, session.issuer, session.subject);
  const inventory = new ProfileInventories(legacy);
  await page.exposeFunction('commitBeforeDisconnect', command => {
    assert.ok(inventory.merge(owner, session, command.id, command.snapshot).ok);
  });
  const fixture = await page.evaluate(async owner => {
    const namespace = 'tactics-guru:account:https://old.invalid:/:https://api.invalid:session';
    const snapshot = window.encodeAccountInventory({ materials: [{ materialId: 'material:leather-scrap', quantity: 3 }], dungeons: [] });
    localStorage.setItem(window.keys.primary, snapshot);
    localStorage.setItem(window.keys.backup, snapshot);
    localStorage.setItem('unrelated-save', 'unchanged');
    let accepted;
    await new window.GuestTransfer(namespace).merge(owner, () => true, async (_, command) => {
      await window.commitBeforeDisconnect(command);
      accepted = command;
      throw Error('lost acknowledgement');
    });
    return { accepted, archive: window.marker + ':guest:' + namespace + ':' + owner };
  }, owner);
  assert.equal(storedInventory(legacy, owner).materials[0].quantity, 3);
  assert.equal(paths.length, 0);
  assert.equal(fixture.accepted.type, 'merge');
  await page.reload();
  await load();
  const button = name => page.getByRole('button', { name, exact: true }).click();
  async function login(email) {
    await page.getByLabel('Email address').fill(email);
    await button('Send sign-in link');
    await page.getByText(/Check your email/).waitFor();
    const link = mailbox.shift();
    assert.equal(link.email, email);
    await page.goto(link.url);
    await page.goto(origin + '/?account=verify');
    await load();
    return (await page.getByText(/^Leaderboard player ID:/).innerText()).split(': ')[1];
  }
  async function save(alias) {
    await page.getByLabel('Public alias').fill(alias);
    await button('Save alias');
    await page.getByText(alias, { exact: true }).waitFor();
  }
  const alice = await login(email);
  assert.notEqual(alice, owner);
  await save('Finch');
  const read = () => page.evaluate(archive => ({
    parked: JSON.parse(localStorage.getItem(archive)), marker: localStorage.getItem(window.marker),
    primary: localStorage.getItem(window.keys.primary), backup: localStorage.getItem(window.keys.backup),
    save: localStorage.getItem('unrelated-save'),
  }), fixture.archive);
  const expected = { parked: [{ id: fixture.accepted.id, snapshot: fixture.accepted.snapshot }],
    marker: null, primary: null, backup: null, save: 'unchanged' };
  assert.deepEqual(await read(), expected);
  // A later, unreserved guest generation must remain ordinary device data.
  expected.primary = await page.evaluate(() => {
    const paid = window.payForCraft(window.freshLocalDungeon('forge', 279), { materials: [
      { materialId: 'material:arcane-dust', quantity: 8 }, { materialId: 'material:leather-scrap', quantity: 16 },
    ], dungeons: [] }, 'recipe:warding-charm');
    const fresh = window.encodeAccountInventory(paid);
    localStorage.setItem(window.keys.primary, fresh);
    return fresh;
  });
  assert.equal(JSON.parse(expected.primary).format, 7);
  assert.deepEqual(JSON.parse(expected.primary).inventory.dungeons[0].crafts, ['recipe:warding-charm']);
  await button('Sign out');
  await page.getByText('Signed out. Enter an email address to sign in again.', { exact: true }).waitFor();
  // The status and cookie headers can arrive even when the JSON body is cut short.
  for (const truncated of [false, true]) {
    truncatePending = truncated;
    assert.equal(await login(email), alice);
    await page.getByText('Finch', { exact: true }).waitFor();
    // A normal browser consumes Set-Cookie even while the provider row remains.
    await database.prepare(`CREATE TRIGGER refuse_logout BEFORE DELETE ON session
      BEGIN SELECT RAISE(ABORT, 'fixture refuses session delete'); END`).run();
    const pending = page.waitForResponse(res => res.url() === origin + '/leaderboard/account/session'
      && res.request().method() === 'DELETE');
    await button('Sign out');
    assert.equal((await pending).status(), 202);
    await page.getByLabel('Email address').waitFor();
    assert.equal((await page.context().cookies(origin)).some(c => c.name.includes('session_token')), false);
    const sessionCount = () => database.prepare('SELECT count(*) AS n FROM session').first('n');
    assert.equal(await sessionCount(), 1);
    await page.getByText('Signed out in this browser. The server could not confirm sign-out.', { exact: true }).waitFor();
    await database.prepare('DROP TRIGGER refuse_logout').run();
    assert.equal((await (await mf.getWorker()).scheduled({ cron: '* * * * *' })).outcome, 'ok');
    assert.equal(await sessionCount(), 0);
  }
  const bob = await login('bob@example.invalid');
  assert.notEqual(bob, alice);
  await save('Robin');
  assert.deepEqual(await read(), expected);
  assert.deepEqual((await game.prepare('SELECT id, alias FROM player_profiles ORDER BY alias').all()).results,
    [{ id: alice, alias: 'Finch' }, { id: bob, alias: 'Robin' }]);
  await button('Delete leaderboard profile');
  await button('Confirm profile deletion');
  await page.getByText('Leaderboard profile deleted.').waitFor();
  assert.deepEqual(await read(), expected);
  assert.ok(!paths.includes('/leaderboard/account/inventory'));
  assert.deepEqual(outbound, []);
});
