import { capturedAdmission, isRankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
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
import { storedInventory } from '../../src/server/leaderboard/profileInventories';
import { dungeonAccountClosedKey } from '../../src/persistence/dungeonEndReceipt';
import { rankedDungeonV4, rankedDungeonV5, rankedDungeonV6 } from '../../src/domain/rankedDungeonVersions';
import { digest } from '../../src/persistence/rankedDungeonCapture';
import { dungeonSnapshot, expectDungeonResumed, openDungeonInventory, openSavedDungeon, walkDungeon } from './dungeonTraversal';

export async function rankedShopJourney(page: Page, origin: string, touch: boolean, profile = false, pickup: boolean | 'partial' | 'workshop' = false) {
  const partial = pickup === 'partial', craft = pickup === 'workshop';
  const seed = craft ? 279 : partial ? 132 : pickup ? 57 : 7;
  const pickupMaterial = partial ? 'material:shattered-citadel-masonry-chip' : 'material:wetlands-leech-oil';
  const board = craft ? rankedDungeonV6 : profile ? rankedDungeonV5 : rankedDungeonV4;
  const gear = { instanceId: 'earlier:reward:2', itemId: 'item:warding_charm', rarity: 'epic' } as const;
  const directory = mkdtempSync(join(tmpdir(), 'shop-journey-'));
  const path = join(directory, 'shop.sqlite');
  const store = new LeaderboardStore(path, createProfileShopStore);
  const now = Date.now(), issuer = 'https://fixture.invalid/auth/v1', subject = 'merchant-test';
  const owner = store.ensurePlayer(issuer, subject)!;
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const session = { issuer, subject, sessionId: 'one', expiresAt: now + 120_000 };
  const service = createLeaderboardApi(store, { origins: new Set([origin]),
    verifySession: async value => value === 'fixture.session.token' ? session :
      craft && value === 'other.session.token' ? {...session,subject:'other',sessionId:'two'} : undefined });
  const namespace = 'tactics-guru:account:https://auth.example.com:/:https://api.example.com:session';
  const stashKey = ACCOUNT_INVENTORY_KEYS.primary;
  try {
    store.setAlias(owner, 'Iris', 'iris');
    store.publishRuleset({ ...board, opensAt: now - 1000, closesAt: now + 60_000, finishBy: now + 90_000 });
    const db = new DatabaseSync(path);
    try {
      const inventory = encodeAccountInventory({ materials: craft ? [
          {materialId:'material:arcane-dust',quantity:2},{materialId:'material:leather-scrap',quantity:4}]
        : partial ? [{ materialId: pickupMaterial, quantity: 98 }]
        : [{ materialId: 'material:arcane-dust', quantity: 2 }], dungeons: [],
        ...(profile && { gear: [gear, ...Array.from({ length: 64 }, (_, i) => ({
          ...gear, instanceId: 'extra:reward:' + i, itemId: 'item:aiming_charm' as const }))], progress: { xp: 19, recipes: ['recipe:revive-kit'] } }) });
      db.prepare('INSERT INTO profile_inventories VALUES (?, ?)').run(owner, inventory);
      transaction(db, () => {
        db.prepare("INSERT INTO ranked_attempts VALUES (?, ?, 'fixture', ?, ?, 'open', ?, 'Iris')").run(runId, owner, board.id, seed, now);
        pinShopOpening(db, runId);
      });
    } finally { db.close(); }
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    const address = service.address();
    if (!address || typeof address === 'string') throw Error('Expected a loopback port');
    let loseReply = true, blockStash = profile && !pickup;
    let stashFailure!: () => void;
    const disconnected = new Promise<void>(resolve => { stashFailure = resolve; });
    let confirmLoss!: () => void;
    const lost = new Promise<void>(resolve => { confirmLoss = resolve; });
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== 'https://api.example.com') return route.abort();
      if (blockStash && request.method() === 'GET' && url.pathname.endsWith('/shop')) {
        await route.abort();
        stashFailure();
        return;
      }
      const response = await route.fetch({ url: 'http://127.0.0.1:' + address.port + url.pathname });
      if (url.pathname.endsWith('/shop') && request.method() === 'POST' && loseReply) {
        expect(response.status()).toBe(200);
        loseReply = false;
        confirmLoss();
        return route.abort();
      }
      return route.fulfill({ response });
    });
    const state = freshRankedDungeon(runId, seed, board);
    const issued = store.getAttempt(owner, runId);
    if (!isRankedDungeonAdmission(issued, owner)) throw Error('Expected a ranked admission');
    const journal = JSON.stringify({ admission: capturedAdmission(issued), head: { digest: digest(state), through: 0 }, chunks: [] });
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
    const changeOwner = (signedIn: boolean, next = owner) => page.evaluate(({ namespace, next, signedIn, stashKey, token }) =>
      new Promise<void>((resolve, reject) => {
        if (!signedIn) localStorage.removeItem(stashKey);
        const open = indexedDB.open('tactics-guru:accounts', 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result, tx = db.transaction('sessions', 'readwrite');
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => { db.close(); reject(tx.error); };
          tx.objectStore('sessions').put(JSON.stringify(signedIn ?
            { token, owner: next, expiresAt: Date.now() + 120_000 } : null), namespace);
        };
      }), { namespace, next, signedIn, stashKey, token: next === owner ? 'fixture.session.token' : 'other.session.token' });
    if (craft) {
      await walkDungeon(page,69,touch?'touch':'keyboard');
      await press('Craft at workshop');
      await press('Warding Charm');
      await press('Confirm craft');
      await lost;
      await expect(page.getByRole('dialog')).toContainText('Could not confirm delivery');
      await page.reload();
      await expectDungeonResumed(page);
      const expected={instanceId: runId+':craft:0',itemId:'item:warding_charm',rarity:'rare'};
      await expect.poll(async()=> (await dungeonSnapshot(page)).ownership.equipment).toEqual([expected]);
      expect(store.shops!.forSession(session,runId).recover()!.commands.map(c=>c.type)).toEqual(['walk','craft']);
      await press('Craft at workshop');
      await expect(page.getByRole('button',{name:'Warding Charm',exact:true})).toBeDisabled();
      await press('Close');
      await press('End Run');
      const confirm=page.getByRole('dialog',{name:'End Run?'}).getByRole('button',{name:'End Run',exact:true});
      if (touch) await confirm.tap(); else await confirm.click();
      await expect(page.locator('#main-menu')).toBeVisible();
      const other = store.ensurePlayer(issuer,'other')!;
      store.setAlias(other,'Rowan','rowan');
      await changeOwner(true,other);
      await page.reload();
      await press('Hall of Records');
      await page.getByRole('tab',{name:'Global'}).click();
      await expect(page.getByRole('region',{name:'Leaderboard account'})).toContainText('Rowan');
      // Drain the last profile refresh before tearing down the loopback server.
      await page.unrouteAll({behavior:'wait'});
      expect(await page.evaluate(key=>localStorage.getItem(key),stashKey)).toBe('untouched-signed-out-inventory');
      expect(await page.evaluate(key=>localStorage.getItem(key)??'',dungeonAccountClosedKey(runId))).not.toContain('craft:0');
      const check=new DatabaseSync(path);
      try {
        expect(storedInventory(check,owner)).toEqual({materials:[],gear:[expected],dungeons:[]});
        expect(storedInventory(check,other)).toEqual({materials:[],dungeons:[]});
      } finally { check.close(); }
      return;
    }
    if (pickup) {
      await walkDungeon(page, partial ? 82 : 35, touch ? 'touch' : 'keyboard');
      await lost;
      await expect(page.locator('.dungeon-loot-status')).toContainText('Could not confirm profile materials');
      // Model another tab signing out before the lost confirmation can be recovered.
      // An empty guest inventory could accept the entire pile a second time.
      await changeOwner(false);
      await page.reload();
      await expectDungeonResumed(page);
      await expect(page.locator('.dungeon-loot-status')).toContainText('Sign in as the dungeon owner');
      expect((await dungeonSnapshot(page)).floors[0].nodes![0].materials[0].remaining).toBe(partial ? 2 : 1);
      expect(await page.evaluate(key => localStorage.getItem(key), stashKey)).toBeNull();
      await changeOwner(true);
      await page.reload();
      await expectDungeonResumed(page);
      await expect.poll(async () => (await dungeonSnapshot(page)).floors[0].nodes![0].materials[0].remaining).toBe(partial ? 1 : 0);
      if (partial) {
        await page.reload();
        await expectDungeonResumed(page);
        await expect(page.locator('.dungeon-loot-status')).toContainText('Material stack full');
        expect((await dungeonSnapshot(page)).floors[0].nodes![0].materials[0].remaining).toBe(1);
      }
      const recovered = store.shops!.forSession(session, runId).recover()!;
      expect(recovered.commands.map(c => c.type)).toEqual(['walk', 'gather']);
      expect(recovered.balance.materials).toContainEqual({ materialId: pickupMaterial, quantity: partial ? 99 : 1 });
      expect(await page.evaluate(key => localStorage.getItem(key), stashKey)).toBeNull();
      return;
    }
    if (profile) {
      await disconnected;
      blockStash = false;
      const recovered = page.waitForResponse(response => response.url().endsWith('/shop') && response.status() === 200);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await recovered;
      await openDungeonInventory(page);
      await press('Take Warding Charm from stash');
      await expect.poll(async () => (await dungeonSnapshot(page)).ownership.equipment).toEqual([gear]);
      await page.reload();
      await expectDungeonResumed(page);
      expect((await dungeonSnapshot(page)).ownership.equipment).toEqual([gear]);
    }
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
    expect(store.shops!.forSession(session, runId).recover()!.commands.map(c => c.type)).toEqual([...(profile ? ['item'] : []), 'walk', 'trade', 'trade']);
  } finally {
    service.closeAllConnections();
    if (service.listening) await new Promise(resolve => service.close(resolve));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
