import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';
import { accountFixture, publish } from './accountFixture.mjs';
import { getAttempt } from './issuance.mjs';

const { chromium } = createRequire(import.meta.url)('@playwright/test');
const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');
function bundle(contents, format) {
  return buildSync({ stdin: { resolveDir: import.meta.dirname, contents }, format,
    define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/' }) }, bundle: true, write: false }).outputFiles[0].text;
}

test('returning tab recovers nothing, then starts once with the retained key', async t => {
  const game = createServer((_, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>'));
  game.listen(0, '127.0.0.1');
  await once(game, 'listening');
  t.after(() => game.close());
  const origin = 'http://127.0.0.1:' + game.address().port;
  const owner = randomUUID(), key = randomUUID();
  const session = { issuer: 'https://auth.invalid/auth/v1', subject: randomUUID(),
    sessionId: randomUUID(), expiresAt: Date.now() + 300000 };
  const script = bundle(`
    import { accountWorker } from './accountWorker.mjs';
    const session = ${JSON.stringify(session)};
    export default accountWorker(async token => token === 'fixture.session.token' ? session : undefined, 'open');
  `, 'esm');
  const f = await accountFixture(t, { script, bindings: { ORIGINS: [origin] } });
  const api = await f.origin();
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => [origin, api].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  await page.goto(origin);
  await page.addScriptTag({ content: bundle(`
    import { PlayerAccount } from '../../src/accounts/playerAccount.ts';
    import { changeStoredSession } from '../../src/accounts/sessionStore.ts';
    Object.assign(window, { PlayerAccount, changeStoredSession });
  `, 'iife') });
  await page.evaluate(async ({ api, owner, key, expiresAt }) => {
    const config = { api, provider: 'https://auth.invalid', key: 'fixture' };
    const sessionKey = `tactics-guru:account:${config.provider}:/:${api}:session`;
    await window.changeStoredSession(sessionKey, (_, write) =>
      write(JSON.stringify({ token: 'fixture.session.token', owner, expiresAt })));
    sessionStorage.setItem(sessionKey + ':ranked-start:' + owner, key);
    window.client = new window.PlayerAccount(config);
    await window.client.ready();
  }, { api, owner, key, expiresAt: session.expiresAt });

  // Only the account survived cutover. No old run, token or score is copied.
  const digest = createHash('sha256').update(JSON.stringify([session.issuer, session.subject])).digest('hex');
  await f.db.prepare('INSERT INTO player_profiles (id, identity_digest, alias) VALUES (?, ?, ?)')
    .bind(owner, digest, 'Finch').run();
  const board = { ...productionFeatBoard, opensAt: 0, closesAt: Date.now() + 60000, finishBy: Date.now() + 120000 };
  await publish(f.db, board);
  const pending = () => page.evaluate(() => window.client.pendingRankedStart(window.client.rankedOwner));
  const request = mode => page.evaluate(async mode => {
    const client = window.client, owner = client.rankedOwner;
    try { return await client.startRankedDungeon(owner, client.pendingRankedStart(owner), mode); }
    catch (error) { return { error: error.code }; }
  }, mode);
  assert.deepEqual(await page.evaluate(() => window.client.profile()), { id: owner, alias: 'Finch' });
  assert.equal(await pending(), key);
  assert.deepEqual(await request('recover'), { error: 'rankedStartNotFound' });
  assert.equal(await f.db.prepare('SELECT count(*) FROM ranked_attempts').first('count(*)'), 0);
  assert.equal(await pending(), key);
  const issued = await request('start');
  assert.deepEqual(issued.ruleset, board);
  assert.deepEqual(await request('start'), issued);
  assert.deepEqual(await request('recover'), issued);
  assert.deepEqual(await getAttempt(f.db, { trustedPlayerId: owner }, issued.runId), issued);
  assert.deepEqual((await f.db.prepare('SELECT start_key, run_alias FROM ranked_attempts').all()).results,
    [{ start_key: key, run_alias: 'Finch' }]);
  assert.deepEqual((await f.db.prepare('SELECT id, alias FROM player_profiles').all()).results,
    [{ id: owner, alias: 'Finch' }]);
});
