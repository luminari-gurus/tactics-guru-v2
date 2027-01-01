import { WORKSHOPS } from '../src/content/recipes';
import { workshopLocation, DUNGEON_GEAR_RARITY } from '../src/domain/dungeon';
import { MATERIAL_SHOP } from '../src/domain/materialTrade';
import { encodeAccountInventory } from '../src/domain/accountInventory';
import type { Page } from '@playwright/test';
import { expect, railTest as test } from './helpers/startupDiagnostics';
import { battleTool, playCommand, readSession } from './helpers/battlePolicy';
import { atCell, checkedDungeon, dungeonGroundVictoryBoundary, dungeonVictoryBoundary } from './helpers/dungeonFixtures';
import { DUNGEON_OUTCOME_TIMEOUT_MS, expectDungeonResumed, dungeonSnapshot, openDungeonInventory, walkDungeon } from './helpers/dungeonTraversal';
import { currentFloor, floorMap, freshLocalDungeon, shopLocation, readDungeon, stepDungeon, withMaterials, type DungeonState } from '../src/domain/dungeon';
import { MATERIAL_CATALOG } from '../src/content/craftingMaterials';
import { ACCOUNT_INVENTORY_KEYS } from '../src/persistence/accountStorage';
import { neighbors, poiCell } from '../src/domain/exploration';
import { encodeDungeon } from '../src/domain/dungeonSaveEnvelope';
import { freshRunStats } from '../src/domain/runStats';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { AUTO_COLLECT_LOOT_KEY } from '../src/ui/autoCollectLootPreference';

interface HeldAutoStep {
  cancelled: boolean;
  release: () => void;
}
declare global { interface Window { issue408AutoSteps: HeldAutoStep[] } }

/** Synthetic timing boundary, not a clock or gameplay shortcut. Only the 400 ms
 * callback created while the exploration map is visible is held. Battle input,
 * animations, victory settlement, writes and ordinary movement remain real.
 * Retaining cancelled callbacks also exercises the generation guard after clearTimeout. */
async function holdAutomaticStep(page: Page) {
  await page.addInitScript(() => {
    const schedule = window.setTimeout.bind(window), cancel = window.clearTimeout.bind(window);
    const ids = new Map<number, HeldAutoStep>();
    window.issue408AutoSteps = [];
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      const map = document.querySelector<HTMLElement>('#dungeon-map');
      if (delay === 400 && typeof handler === 'function' && map?.checkVisibility()) {
        const id = schedule(() => {}, 0);
        const held = { cancelled: false, release: () => handler(...args) };
        ids.set(id, held); window.issue408AutoSteps.push(held);
        return id;
      }
      return schedule(handler, delay, ...args);
    }) as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => {
      const held = id === undefined ? undefined : ids.get(id);
      if (held) held.cancelled = true;
      cancel(id);
    }) as typeof window.clearTimeout;
  });
}

/** Flush the same exclusive save queue and rendering, without advancing game time. */
async function settleBrowser(page: Page) {
  await page.evaluate(async key => {
    await Promise.resolve();
    await navigator.locks.request(key, () => {});
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }, DUNGEON_KEYS.primary);
}
async function releaseAutomaticStep(page: Page) {
  await page.evaluate(() => {
    if (window.issue408AutoSteps.length !== 1) throw Error('Expected exactly one held automatic step');
    window.issue408AutoSteps[0].release();
  });
  await settleBrowser(page);
}
async function heldCount(page: Page) { return page.evaluate(() => window.issue408AutoSteps.length); }

function progress(state: DungeonState) {
  // Focus, recovery and navigation can legitimately checkpoint active playtime.
  return { ...state, ...(state.stats ? { stats: { ...state.stats, activeMs: 0 } } : {}) };
}
async function expectProgress(page: Page, expected: DungeonState) {
  expect(progress(await dungeonSnapshot(page))).toEqual(progress(expected));
}
async function expectSavedProgress(page: Page, expected: DungeonState) {
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).payload as DungeonState, DUNGEON_KEYS.primary);
  expect(progress(stored)).toEqual(progress(expected));
}

async function loadBoundary(page: Page, seed = 28, reviveStock?: number, initial?: DungeonState) {
  const witness = initial ? dungeonVictoryBoundary(seed, 0, true, initial) : dungeonGroundVictoryBoundary(seed);
  if (!witness) throw Error(`Missing real contact/victory boundary for seed ${seed}`);
  // The optional starting stock is structural capacity/preparation evidence. The
  // spatial entry and terminal attack are still the actual legal domain witness.
  const snapshot = checkedDungeon(readDungeon({ ...witness.snapshot, stats: freshRunStats('since-upgrade'),
    ...(reviveStock === undefined ? {} : { ownership: { ...witness.snapshot.ownership,
      consumables: [{ itemId: 'item:revive_kit', quantity: reviveStock }] } }) }));
  const encoded = encodeDungeon(snapshot); if (!encoded.ok) throw Error(encoded.reason);
  // Seed the incoming document after the previous owner's pagehide checkpoint.
  // Each fixture runs once, so later reloads exercise the game's own save.
  await page.addInitScript(({ keys, text, marker }) => {
    if (window !== window.top || sessionStorage.getItem(marker)) return;
    localStorage.setItem(keys.primary, text); localStorage.removeItem(keys.backup);
    sessionStorage.setItem(marker, '1');
  }, { keys: DUNGEON_KEYS, text: encoded.text, marker: `test:loot-fixture:${crypto.randomUUID()}` });
  await page.goto('./?game=dungeon'); await expectDungeonResumed(page);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect((await readSession(page)).state).toEqual(snapshot.activeBattle);
  return { ...witness, snapshot };
}
async function finishVictory(page: Page, witness: Awaited<ReturnType<typeof loadBoundary>>, scheduled = true) {
  await playCommand(page, witness.command);
  await expect(page.locator('#dungeon-map')).toBeVisible({ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
  await expect.poll(async () => (await dungeonSnapshot(page)).phase).toBe('ready');
  await expect.poll(() => heldCount(page)).toBe(scheduled ? 1 : 0);
  const won = await dungeonSnapshot(page), entry = witness.snapshot.encounterEntry!;
  expect(currentFloor(won).position).toBe(entry.origin);
  expect(currentFloor(won).loot).toMatchObject([{ slot: entry.slot, cell: entry.contact, quantity: 1, remaining: 1 }]);
  expect(won.offer).toBeNull(); expect(won.encounterEntry).toBeUndefined();
  await expect(page.getByRole('heading', { name: 'Saved reward choice', exact: true })).toHaveCount(0);
  await expectSavedProgress(page, won);
  return won;
}

test.beforeEach(async ({ page }) => { await holdAutomaticStep(page); });

test('auto loot defaults on: one delayed ordinary step, pickup, enemy tick and durable resume', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }, info) => {
  const witness = await loadBoundary(page);
  expect(await page.evaluate(key => localStorage.getItem(key), AUTO_COLLECT_LOOT_KEY)).toBeNull();
  const won = await finishVictory(page, witness), entry = witness.snapshot.encounterEntry!;
  const exportLog = page.getByRole('button', { name: 'Export last battle log', exact: true });
  const download = page.waitForEvent('download');
  if (isMobile) await exportLog.tap();
  else await exportLog.press('Enter');
  expect((await download).suggestedFilename()).toBe('tactics-guru-combat-log.json');
  expect(await page.evaluate(() => window.issue408AutoSteps[0].cancelled)).toBe(false);
  const expected = checkedDungeon(stepDungeon(won, { id: won.id, depth: won.depth, revision: won.revision, destination: entry.contact }));
  await releaseAutomaticStep(page);
  await expect.poll(async () => currentFloor(await dungeonSnapshot(page)).position).toBe(entry.contact);
  const collected = await dungeonSnapshot(page);
  expect(progress(collected)).toEqual(progress(expected));
  await expect(page.locator('.dungeon-loot-status')).toContainText('Picked up Aiming Charm.');
  await expectSavedProgress(page, collected);
  await releaseAutomaticStep(page); await expectProgress(page, collected);
  await page.reload(); await expectDungeonResumed(page); await settleBrowser(page);
  await expectProgress(page, collected); expect(await heldCount(page)).toBe(0);
  await expectSavedProgress(page, collected);
  await info.attach('one-automatic-step', { body: JSON.stringify({ evidence: 'real final HUD command with only the post-victory 400 ms callback held', entry, won, collected }), contentType: 'application/json' });
  await page.locator('#dungeon-screen').screenshot({ path: info.outputPath('auto-loot-collected.png') });
});

test('the next Dungeon encounter starts a fresh log and retires the victory export', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }) => {
  const witness = await loadBoundary(page);
  await finishVictory(page, witness);
  const lastExport = page.locator('button').filter({ hasText: /^Export last battle log$/ });
  await expect(lastExport).toBeVisible();
  await releaseAutomaticStep(page);

  await walkDungeon(page, undefined, isMobile ? 'touch' : 'keyboard');
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  await expect(lastExport).toHaveJSProperty('hidden', true);
  const launcher = await battleTool(page, '#battle-log-open');
  if (isMobile) await launcher.tap();
  else await launcher.press('Enter');
  const currentLog = page.getByRole('dialog', { name: 'Battle log', exact: true });
  await expect(currentLog.locator('#battle-log')).toContainText(/Round 1/);
  await expect(currentLog.getByText('Victory', { exact: true })).toHaveCount(0);
});

test('auto loot Settings are accessible and persist; off waits at origin and re-enabling does not sweep old loot', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }, info) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const setting = page.getByRole('checkbox', { name: 'Auto-collect loot', exact: true });
  await expect(setting).toBeChecked();
  await expect(setting).toHaveAccessibleDescription("After victory, automatically move onto the defeated enemy's square and collect its loot.");
  await expect(page.getByRole('group', { name: 'Dungeon loot', exact: true })).toContainText('Auto-collect loot');
  if (isMobile) await setting.tap();
  else { await setting.focus(); await page.keyboard.press('Space'); }
  await expect(setting).not.toBeChecked();
  await page.getByRole('dialog').screenshot({ path: info.outputPath('auto-loot-settings-off.png') });
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  const witness = await loadBoundary(page), won = await finishVictory(page, witness, false);
  await settleBrowser(page); await expectProgress(page, won);
  expect(await heldCount(page)).toBe(0);
  await page.getByRole('link', { name: 'Main menu', exact: true }).first().click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(setting).not.toBeChecked();
  if (isMobile) await setting.tap(); else await setting.check();
  await expect(setting).toBeChecked();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.locator('#dungeon-map')).toBeVisible(); await settleBrowser(page);
  await expectProgress(page, won); expect(await heldCount(page)).toBe(0);
  await expectSavedProgress(page, won);
});

test('fresh manual movement cancels a pending automatic step, including its stale callback', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }) => {
  const witness = await loadBoundary(page), won = await finishVictory(page, witness);
  const floor = currentFloor(won), map = floorMap(floor.descriptor), contact = witness.snapshot.encounterEntry!.contact;
  const destination = neighbors(floor.position, map.width, map.height).find(cell => map.cells[cell] && cell !== contact &&
    !floor.exploration.pois.some(poi => poiCell(poi, map.width) === cell) && cell !== floor.descriptor.downstairs);
  if (destination === undefined) throw Error('Missing safe adjacent manual step');
  const expected = checkedDungeon(stepDungeon(won, { id: won.id, depth: won.depth, revision: won.revision, destination }));
  await walkDungeon(page, destination, isMobile ? 'touch' : 'keyboard');
  await expectProgress(page, expected);
  expect(await page.evaluate(() => window.issue408AutoSteps[0].cancelled)).toBe(true);
  await releaseAutomaticStep(page);
  await expectProgress(page, expected); await expectSavedProgress(page, expected);
  expect(currentFloor(await dungeonSnapshot(page)).loot![0].remaining).toBe(1);
});

test('fresh preparation cancels a pending automatic step', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }) => {
  const witness = await loadBoundary(page, 13, 1), won = await finishVictory(page, witness);
  expect(won.party.find(hero => hero.heroId === 'mage')!.hp).toBe(0);
  await openDungeonInventory(page);
  await page.getByLabel('Revive Kit target', { exact: true }).selectOption('mage');
  await page.getByRole('button', { name: 'Use Revive Kit', exact: true }).click();
  const confirm = page.locator('#dungeon-item-confirm');
  if (isMobile) await confirm.tap(); else await confirm.click();
  await expect.poll(async () => (await dungeonSnapshot(page)).revision).toBe(won.revision + 1);
  const prepared = await dungeonSnapshot(page);
  expect(prepared.party.find(hero => hero.heroId === 'mage')!.hp).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.issue408AutoSteps[0].cancelled)).toBe(true);
  await releaseAutomaticStep(page); await expectProgress(page, prepared); await expectSavedProgress(page, prepared);
});

test('interrupting automatic loot cancels the pending step without replay', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page }, info) => {
  for (const interruption of ['visibility', 'recovery'] as const) await test.step(interruption, async () => {
    const witness = await loadBoundary(page), won = await finishVictory(page, witness);
    if (interruption === 'visibility') {
      // Synthetic visibility event isolates cancellation; this is not native tab/background proof.
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
    } else {
      await page.getByRole('button', { name: 'Save recovery', exact: true }).click();
      await page.locator('#dungeon-continue-primary').click();
      await expect(page.locator('#dungeon-map')).toBeVisible();
    }
    expect(await page.evaluate(() => window.issue408AutoSteps[0].cancelled)).toBe(true);
    await releaseAutomaticStep(page); await expectProgress(page, won); await expectSavedProgress(page, won);
    expect(await heldCount(page)).toBe(1);
    await info.attach(`cancelled-${interruption}`, { body: JSON.stringify({ evidence: interruption === 'visibility' ? 'synthetic visibility dispatch and stale timer callback release' : 'real recovery UI and stale timer callback release', state: await dungeonSnapshot(page) }), contentType: 'application/json' });
  });
});

test('reload before the pending step restores the ground pile without surprise movement or collection', async ({ page }) => {
  const witness = await loadBoundary(page), won = await finishVictory(page, witness);
  await page.reload(); await expectDungeonResumed(page); await settleBrowser(page);
  await expectProgress(page, won); await expectSavedProgress(page, won);
  expect(await heldCount(page)).toBe(0);
  expect(currentFloor(await dungeonSnapshot(page)).loot![0].remaining).toBe(1);
});

test('crafting materials: a win and a gathering node reach the account once, across a reload', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }, info) => {
  const mode = isMobile ? 'touch' : 'keyboard';
  const witness = await loadBoundary(page, 13, undefined, withMaterials(freshLocalDungeon('material-journey', 13)));
  const won = await finishVictory(page, witness), [node] = currentFloor(won).nodes!, [pile] = currentFloor(won).loot!;
  await releaseAutomaticStep(page);
  await expect(page.locator('.dungeon-loot-status')).toContainText('Gathered');
  const taken = (ground: 'loot' | 'nodes') => expect.poll(async () => currentFloor(await dungeonSnapshot(page))[ground]![0].materials!
    .every(stack => stack.remaining === 0)).toBe(true);
  await taken('loot');

  await walkDungeon(page, node.cell, mode);
  await taken('nodes');
  await expect(page.locator('#dungeon-map-markers')).toContainText('Emptied gathering node at');
  await page.locator('#dungeon-screen').screenshot({ path: info.outputPath('gathered-node.png') });

  const owned = new Map<string, number>();
  for (const { materialId, quantity } of [...pile.materials!, ...node.materials]) owned.set(materialId, (owned.get(materialId) ?? 0) + quantity);
  const account = () => page.evaluate(key => localStorage.getItem(key), ACCOUNT_INVENTORY_KEYS.primary);
  const saved = await account();
  expect(JSON.parse(saved!).inventory.dungeons.map(({ id }: { id: string }) => id)).toEqual([won.id]);
  await page.reload(); await expectDungeonResumed(page); await settleBrowser(page);
  expect(await account()).toBe(saved);

  await openDungeonInventory(page);
  await page.getByRole('button', { name: 'Materials', exact: true }).click();
  const rows = page.getByRole('dialog', { name: 'Materials' }).getByRole('listitem');
  await expect(rows).toHaveCount(owned.size);
  for (const [id, quantity] of owned)
    await expect(rows.filter({ hasText: MATERIAL_CATALOG[id as keyof typeof MATERIAL_CATALOG].label })).toContainText(`${quantity} / 99`);
});

test('shop: walk to the merchant, confirm both prices and recover the balance after reload', async ({ page, isMobile }, info) => {
  const state = { ...withMaterials(freshLocalDungeon('shop-journey', 7)), shops: MATERIAL_SHOP } as const;
  const cell = shopLocation(currentFloor(state));
  expect(cell).toBe(62);
  const save = encodeDungeon(state);
  if (!save.ok) throw Error(save.reason);
  const inventory = encodeAccountInventory({ materials: [{ materialId: 'material:arcane-dust', quantity: 2 }], dungeons: [] })!;
  await page.addInitScript(({ primary, key, inventory, text }) => {
    if (window !== window.top || sessionStorage.getItem('shop-fixture')) return;
    localStorage.setItem(primary, text);
    localStorage.setItem(key, inventory);
    sessionStorage.setItem('shop-fixture', 'ready');
  }, { primary: DUNGEON_KEYS.primary, key: ACCOUNT_INVENTORY_KEYS.primary, inventory, text: save.text });
  await page.goto('./?game=dungeon');
  await expectDungeonResumed(page);
  const launch = page.getByRole('button', { name: 'Trade at shop' });
  await expect(launch).toHaveCount(0);
  await expect(page.locator('#dungeon-map [data-site=shop]')).toHaveText('S');
  await walkDungeon(page, cell!, isMobile ? 'touch' : 'keyboard');
  const activate = async (name: string) => {
    const control = page.getByRole('button', { name, exact: true });
    if (isMobile) await control.tap();
    else { await control.focus(); await page.keyboard.press('Enter'); }
  };
  await activate('Trade at shop');
  const shop = page.getByRole('dialog', { name: 'Material shop' });
  await expect(shop.getByLabel('Material', { exact: true })).toHaveValue('material:arcane-dust');
  await expect(shop).toContainText('0 silver · 2 / 99 owned');
  await expect(shop.getByRole('button', { name: 'Buy 1 · 8 silver' })).toBeDisabled();
  await activate('Sell 1 · 4 silver');
  await activate('Cancel');
  expect(await page.evaluate(key => localStorage.getItem(key), ACCOUNT_INVENTORY_KEYS.primary)).toBe(inventory);
  for (const silver of [4, 8]) {
    await activate('Sell 1 · 4 silver');
    await activate('Confirm sale');
    await expect(shop).toContainText(`${silver} silver ·`);
  }
  await activate('Buy 1 · 8 silver');
  await expect(shop).toContainText('Buy 1 Arcane Dust for 8 silver?');
  await expect.poll(() => shop.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('merchant.png') });
  await activate('Confirm purchase');
  await expect(shop).toContainText('0 silver · 1 / 99 owned');
  await activate('Close');
  await expect(launch).toBeFocused();
  await page.reload();
  await expectDungeonResumed(page);
  await activate('Trade at shop');
  await expect(shop).toContainText('0 silver · 1 / 99 owned');
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), ACCOUNT_INVENTORY_KEYS.primary);
  expect(stored.inventory.wallet).toEqual({ silver: 0, revision: 3 });
});

test('shop: stale tabs and lost confirmation cannot credit a sale twice', async ({ page, context, browserName, isMobile }) => {
  test.skip(browserName !== 'chromium' || isMobile, 'Two independent desktop writers exercise the shared account lock.');
  const initial = { ...withMaterials(freshLocalDungeon('shop-race', 7)), shops: MATERIAL_SHOP } as const;
  const save = encodeDungeon(atCell(initial, shopLocation(currentFloor(initial))!));
  if (!save.ok) throw Error(save.reason);
  const inventory = encodeAccountInventory({
    materials: [{ materialId: 'material:leather-scrap', quantity: 2 }], dungeons: [],
    gear: [{ instanceId: 'kept:floor:2:reward:1:loot', itemId: 'item:warding_charm', rarity: 'rare' }],
  })!;
  expect(JSON.parse(inventory).format).toBe(4);
  await page.goto('./');
  await page.evaluate(({ primary, key, inventory, text }) => {
    localStorage.setItem(primary, text);
    localStorage.setItem(key, inventory);
  }, { primary: DUNGEON_KEYS.primary, key: ACCOUNT_INVENTORY_KEYS.primary, inventory, text: save.text });

  const other = await context.newPage();
  const visit = async (tab: Page) => {
    await tab.goto('./?game=dungeon');
    await expectDungeonResumed(tab);
    await tab.getByRole('button', { name: 'Trade at shop' }).click();
    await tab.getByRole('button', { name: 'Sell 1 · 1 silver' }).click();
  };
  await visit(page);
  await visit(other);
  const confirm = (tab: Page) => tab.getByRole('button', { name: 'Confirm sale' }).click();
  await Promise.all([confirm(page), confirm(other)]);
  const outcomes = await Promise.all([page, other].map(async tab => {
    const status = tab.locator('#dungeon-shop-view [role=status]');
    await expect(status).toHaveText(/Sold 1|offer changed/);
    return status.innerText();
  }));
  expect(outcomes.filter(text => text.startsWith('Sold'))).toHaveLength(1);
  const account = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).inventory, ACCOUNT_INVENTORY_KEYS.primary);
  expect(await account()).toMatchObject({ gear: JSON.parse(inventory).inventory.gear, wallet: { silver: 1, revision: 1 } });
  await other.close();
  await visit(page);
  await page.evaluate(key => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, value) {
      set.call(this, k, value);
      if (this === localStorage && k === key) {
        Storage.prototype.setItem = set;
        throw Error('Simulate losing acknowledgement after persistence');
      }
    };
  }, ACCOUNT_INVENTORY_KEYS.primary);
  await confirm(page);
  await expect(page.locator('#dungeon-shop-view')).toContainText('Could not confirm');
  await page.reload();
  await expectDungeonResumed(page);
  await page.getByRole('button', { name: 'Trade at shop' }).click();
  await expect(page.locator('#dungeon-shop-view')).toContainText('2 silver');
  expect(await account()).toMatchObject({ materials: [], gear: JSON.parse(inventory).inventory.gear, wallet: { silver: 2, revision: 2 } });
});


test('workshop: walk, cancel, craft a Rare charm and reload without a second debit', async ({page,isMobile}, info) => {
  const state = {...withMaterials(freshLocalDungeon('forge',279)), gearRarity:DUNGEON_GEAR_RARITY,
    shops:MATERIAL_SHOP, workshops:WORKSHOPS} as const;
  const cell = workshopLocation(currentFloor(state));
  expect(cell).toBe(69);
  const save = encodeDungeon(state);
  if (!save.ok) throw Error(save.reason);
  const inventory = encodeAccountInventory({materials:[
    {materialId:'material:arcane-dust',quantity:2},{materialId:'material:leather-scrap',quantity:4}],dungeons:[]})!;
  await page.goto('./');
  await page.evaluate(({primary,key,text,inventory})=>{
    localStorage.setItem(primary,text);
    localStorage.setItem(key,inventory);
  },{primary:DUNGEON_KEYS.primary,key:ACCOUNT_INVENTORY_KEYS.primary,text:save.text,inventory});
  await page.goto('./?game=dungeon');
  await expectDungeonResumed(page);
  const launch=page.getByRole('button',{name:'Craft at workshop'});
  await expect(launch).toHaveCount(0);
  await expect(page.locator('[data-site=workshop]')).toHaveText('W');
  await walkDungeon(page,cell!,isMobile?'touch':'keyboard');
  const activate = async (name:string) => {
    const action=page.getByRole('button',{name,exact:true});
    if(isMobile) await action.tap();
    else {await action.focus(); await page.keyboard.press('Enter');}
  };
  const balance=()=>page.evaluate(key=>localStorage.getItem(key),ACCOUNT_INVENTORY_KEYS.primary);
  await activate('Craft at workshop');
  const dialog=page.getByRole('dialog',{name:'Workshop'});
  await expect(dialog).toContainText('Leather Scrap 4 / 4');
  await expect(dialog).toContainText('70% for 2 Healing Draughts');
  await expect(dialog).toContainText('50% for Rare Warding Charm');
  await page.screenshot({path:info.outputPath('workshop.png')});
  await activate('Warding Charm');
  await activate('Cancel');
  expect(await balance()).toBe(inventory);
  await activate('Warding Charm');
  await expect(dialog).toContainText('Both outcomes use all listed materials');
  await activate('Confirm craft');
  await expect(dialog).toContainText('Received Rare Warding Charm');
  await activate('Close');
  await expect(launch).toBeFocused();
  const charged=await balance();
  expect(JSON.parse(charged!).inventory.materials).toEqual([]);
  await page.reload();
  await expectDungeonResumed(page);
  await activate('Craft at workshop');
  await expect(dialog.getByRole('button',{name:'Warding Charm'})).toBeDisabled();
  expect(await balance()).toBe(charged);
  expect((await dungeonSnapshot(page)).ownership.equipment).toEqual([
    {instanceId:'forge:craft:0',itemId:'item:warding_charm',rarity:'rare'},
  ]);
});

test('workshop: reopening retries a failed delivery without another order', async ({page}) => {
  const state = {...withMaterials(freshLocalDungeon('forge',279)), gearRarity:DUNGEON_GEAR_RARITY,
    shops:MATERIAL_SHOP, workshops:WORKSHOPS} as const;
  const save = encodeDungeon(atCell(state,69));
  if (!save.ok) throw Error(save.reason);
  const inventory = encodeAccountInventory({materials:[
    {materialId:'material:arcane-dust',quantity:2},{materialId:'material:leather-scrap',quantity:4}],dungeons:[]})!;
  await page.goto('./');
  await page.evaluate(({primary,key,text,inventory})=>{
    localStorage.setItem(primary,text);
    localStorage.setItem(key,inventory);
  },{primary:DUNGEON_KEYS.primary,key:ACCOUNT_INVENTORY_KEYS.primary,text:save.text,inventory});
  await page.getByRole('button',{name:'New Game',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText('undelivered workshop item');
  await page.goto('./?game=dungeon');
  await expectDungeonResumed(page);
  const launch = page.getByRole('button',{name:'Craft at workshop'});
  await launch.click();
  await page.getByRole('button',{name:'Warding Charm',exact:true}).click();
  await page.evaluate(primary=>{
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key,value) {
      if (key===primary && JSON.parse(value).payload.crafts) {
        Storage.prototype.setItem = write;
        throw Error('Interrupted delivery');
      }
      write.call(this,key,value);
    };
  },DUNGEON_KEYS.primary);
  const dialog = page.getByRole('dialog',{name:'Workshop'});
  await dialog.getByRole('button',{name:'Confirm craft'}).click();
  await expect(dialog).toContainText('Could not confirm delivery');
  const balance=()=>page.evaluate(key=>localStorage.getItem(key),ACCOUNT_INVENTORY_KEYS.primary);
  const paid=await balance();
  expect(JSON.parse(paid!).inventory.materials).toEqual([]);
  await dialog.getByRole('button',{name:'Close'}).click();
  // Ending now would discard the paid charm before the stash can see it.
  await page.getByRole('button',{name:'End Run',exact:true}).click();
  await page.getByRole('dialog',{name:'End Run?'}).getByRole('button',{name:'End Run',exact:true}).click();
  const refused = page.getByRole('dialog',{name:'Could not end dungeon'});
  await expect(refused).toContainText('paid workshop item');
  await refused.getByRole('button',{name:'Close'}).click();
  expect(await balance()).toBe(paid);
  await launch.click();
  await expect(dialog).toContainText('Recovered your paid order');
  expect(await balance()).toBe(paid);
  await page.reload();
  await expectDungeonResumed(page);
  expect((await dungeonSnapshot(page)).ownership.equipment.map(piece=>piece.instanceId)).toEqual(['forge:craft:0']);
  expect(await balance()).toBe(paid);
});
