import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, webkit } from '@playwright/test';
import { createServer } from 'vite';

const fixtureModule = '/tests/fixtures/replays/rankedDungeonFixture.ts';
const browserModule = '/tests/fixtures/replays/rankedDungeonBrowser.ts';

test('seed 64 matches Node and production browser owners across a real page reload', { timeout: 90_000 }, async () => {
  const server = await createServer({
    configFile: false, publicDir: false, appType: 'custom',
    server: { host: '127.0.0.1', port: 0, ws: false },
    plugins: [{ name: 'ranked-replay-test-page', configureServer(vite) {
      vite.middlewares.use('/ranked-replay-test', (_request, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.end('<!doctype html><title>Ranked dungeon replay parity</title>');
      });
    } }],
  });
  try {
    await server.listen();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    const { rankedDungeonFixture, rankedDungeonFixtureAttempt: attempt, expectedRankedDungeon } = await server.ssrLoadModule(fixtureModule);
    const { verifyRankedDungeonReplay } = await server.ssrLoadModule('/src/domain/rankedDungeonReplay.ts');
    const verified = verifyRankedDungeonReplay(JSON.stringify(rankedDungeonFixture), attempt, attempt.playerId);
    assert.ok(verified.ok, JSON.stringify(verified));
    const { ok, battles, reloads, ...terminal } = verified;
    assert.deepEqual(terminal.score, expectedRankedDungeon.score);
    assert.equal(reloads.length, 1);

    const engine = process.env.RANKED_REPLAY_BROWSER ?? 'chromium';
    assert.ok(engine === 'webkit' || engine === 'chromium', 'Choose webkit or chromium');
    const browser = await (engine === 'webkit' ? webkit : chromium).launch({
      ...(engine === 'chromium' ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
    });
    try {
      const page = await browser.newPage();
      await page.goto(`${origin}/ranked-replay-test`);
      const verifyInBrowser = await page.evaluate(async path => (await import(path)).verifyInBrowser(), browserModule);
      assert.deepEqual(verifyInBrowser, verified);
      const play = stage => page.evaluate(async ({ path, stage }) => (await import(path)).playInBrowser(stage), { path: browserModule, stage });
      const before = await play('beforeReload');
      assert.deepEqual(before.checkpoint, reloads[0]);
      await page.reload();
      const after = await play('afterReload');
      assert.equal(after.resumedStateHash, before.checkpoint.stateHash);
      const { battles: resumedBattles, resumedStateHash, ...resumedTerminal } = after;
      assert.deepEqual([...before.battles, ...resumedBattles], battles);
      assert.deepEqual(resumedTerminal, terminal);
      await page.evaluate(() => localStorage.clear());
      const { battles: uninterruptedBattles, resumedStateHash: noReload, ...uninterruptedTerminal } = await play('uninterrupted');
      assert.equal(noReload, null);
      assert.deepEqual(uninterruptedBattles, battles);
      assert.deepEqual(uninterruptedTerminal, terminal);
      console.log(JSON.stringify({ node: process.version, engine, browser: browser.version(), ...terminal, checkpoint: reloads[0] }));
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }
});
