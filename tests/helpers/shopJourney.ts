import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, type Page } from '@playwright/test';
import { createLeaderboardApi } from '../../src/server/leaderboard/api';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { transaction } from '../../src/server/leaderboard/migrations';
import { createProfileShopStore, pinShopOpening } from '../../src/server/leaderboard/profileShopLedger';
import { encodeAccountInventory } from '../../src/domain/accountInventory';
import { ACCOUNT_INVENTORY_KEYS } from '../../src/persistence/accountStorage';
import { freshRankedDungeon } from '../../src/domain/dungeon';
import { rankedDungeonV4 } from '../../src/domain/rankedDungeonVersions';
import { digest } from '../../src/persistence/rankedDungeonCapture';
import { expectDungeonResumed, openSavedDungeon, walkDungeon } from './dungeonTraversal';

export async function rankedShopJourney(page: Page, origin: string, touch: boolean) {
  const directory = mkdtempSync(join(tmpdir(), 'shop-journey-'));
  const path = join(directory, 'shop.sqlite');
  const store = new LeaderboardStore(path, createProfileShopStore);
  const now = Date.now(), issuer = 'https://fixture.invalid/auth/v1', subject = 'merchant-test';
  const owner = store.ensurePlayer(issuer, subject)!;
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const session = { issuer, subject, sessionId: 'one', expiresAt: now + 120_000 };
  const service = createLeaderboardApi(store, { origins: new Set([origin]),
    verifySession: async value => value === 'fixture.session.token' ? session : undefined });
  const namespace = 'tactics-guru:account:https://auth.example.com:/:https://api.example.com:session';
  const stashKey = ACCOUNT_INVENTORY_KEYS.primary;
  try {
    store.setAlias(owner, 'Iris', 'iris');
    store.publishRuleset({ ...rankedDungeonV4, opensAt: now - 1000, closesAt: now + 60_000, finishBy: now + 90_000 });
    const db = new DatabaseSync(path);
    try {
      const inventory = encodeAccountInventory({ materials: [{ materialId: 'material:arcane-dust', quantity: 2 }], dungeons: [] });
      db.prepare('INSERT INTO profile_inventories VALUES (?, ?)').run(owner, inventory);
      transaction(db, () => {
        db.prepare("INSERT INTO ranked_attempts VALUES (?, ?, 'fixture', ?, 7, 'open', ?, 'Iris')").run(runId, owner, rankedDungeonV4.id, now);
        pinShopOpening(db, runId);
      });
    } finally { db.close(); }
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    const address = service.address();
    if (!address || typeof address === 'string') throw Error('Expected a loopback port');
    let loseReply = true;
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== 'https://api.example.com') return route.abort();
      const response = await route.fetch({ url: 'http://127.0.0.1:' + address.port + url.pathname });
      if (url.pathname.endsWith('/shop') && request.method() === 'POST' && loseReply) {
        expect(response.status()).toBe(200);
        loseReply = false;
        return route.abort();
      }
      return route.fulfill({ response });
    });
    const state = freshRankedDungeon(runId, 7, rankedDungeonV4);
    const journal = JSON.stringify({ admission: store.getAttempt(owner, runId), head: { digest: digest(state), through: 0 }, chunks: [] });
    await page.addInitScript(({ owner, namespace, runId, journal, stashKey }) => {
      if (sessionStorage.getItem('market-seeded')) return;
      localStorage.setItem(namespace, JSON.stringify({ token: 'fixture.session.token', owner, expiresAt: Date.now() + 120_000 }));
      localStorage.setItem(namespace + ':ranked:v1:' + owner + ':' + runId, journal);
      localStorage.setItem(stashKey, 'untouched-signed-out-inventory');
      sessionStorage.setItem('market-seeded', 'yes');
    }, { owner, namespace, runId, journal, stashKey });
    await openSavedDungeon(page, state);
    await expectDungeonResumed(page);
    const press = async (name: string) => {
      const button = page.getByRole('button', { name, exact: true });
      if (touch) await button.tap();
      else await button.click();
    };
    await walkDungeon(page, 62, touch ? 'touch' : 'keyboard');
    await press('Trade at shop');
    await expect(page.getByRole('dialog')).toContainText('0 silver');
    await press('Sell 1 · 4 silver');
    await press('Confirm sale');
    await expect(page.getByRole('dialog')).toContainText('Could not confirm');
    await page.reload();
    await expectDungeonResumed(page);
    await press('Trade at shop');
    await expect(page.getByRole('dialog')).toContainText('4 silver · 1 / 99 owned');
    await press('Sell 1 · 4 silver');
    await press('Confirm sale');
    await expect(page.getByRole('dialog')).toContainText('8 silver · 0 / 99 owned');
    await press('Close');
    expect(await page.evaluate(key => localStorage.getItem(key), stashKey)).toBe('untouched-signed-out-inventory');
    expect(store.shops!.forSession(session, runId).recover()!.commands.map(c => c.type)).toEqual(['walk', 'trade', 'trade']);
  } finally {
    service.closeAllConnections();
    if (service.listening) await new Promise(resolve => service.close(resolve));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
