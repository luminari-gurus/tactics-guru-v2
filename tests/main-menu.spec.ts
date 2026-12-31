import { endTurn, readSession } from './helpers/battlePolicy';
import { hobgoblinDungeonBoundary } from './helpers/dungeonFixtures';
import { openSavedDungeon } from './helpers/dungeonTraversal';
import { readFile } from 'node:fs/promises';
import { menuFixture } from './helpers/menuFixtures';
import { readFileSync } from 'node:fs';
import { type Page, type Locator } from '@playwright/test';
import { test as base, expect } from './helpers/dungeonEntropy';
import { decodeDungeon, encodeDungeon, encodeDungeonRollback } from '../src/domain/dungeonSaveEnvelope';
import { freshDungeon } from '../src/domain/dungeon';
import { freshRunStats } from '../src/domain/runStats';
import { BATTLE_STORAGE_KEYS } from '../src/persistence/battleStorage';
import { RUN_STORAGE_KEYS } from '../src/persistence/runStorage';
import { DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { appendRunRecord, emptyRunRecords, type RunRecord } from '../src/domain/runRecords';
import { encodeRunRecords, RUN_RECORD_KEYS } from '../src/persistence/runRecordsStorage';
import { startApplicationLoadDiagnostics, type ApplicationLoadDiagnostics } from './helpers/applicationLoadDiagnostics';
import { holdFinalRecordsWrite } from './helpers/recordsWriteGate';
import { DUNGEON_STARTING_LAYOUT_KEY } from '../src/ui/dungeonStartingLayoutPreference';

const test = base.extend<{ applicationLoadDiagnostics: ApplicationLoadDiagnostics }>({
 applicationLoadDiagnostics: [async ({page},use,info) => {
  const diagnostics = await startApplicationLoadDiagnostics(page,info);
  try { await use(diagnostics); } finally { await diagnostics.finalize(); }
 }, {auto:true}],
});
const keys={battle:BATTLE_STORAGE_KEYS,run:RUN_STORAGE_KEYS,dungeon:DUNGEON_KEYS};

test('main menu: Records scrolls as one dialog in a short viewport', async ({ page, browserName, isMobile }) => {
  await page.setViewportSize({ width: 422, height: 195 });
  await page.goto('./');
  await page.getByRole('button', { name: 'Hall of Records', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Hall of Records', exact: true });
  const local = dialog.getByRole('tab', { name: 'Local', exact: true });
  const global = dialog.getByRole('tab', { name: 'Global', exact: true });
  await local.focus();
  await page.keyboard.press('ArrowRight');
  await expect(global).toBeFocused();

  const panel = dialog.getByRole('tabpanel', { name: 'Global', exact: true });
  const close = dialog.getByRole('button', { name: 'Close', exact: true });
  const panelBounds = (await panel.boundingBox())!;
  const tabsBounds = (await dialog.getByRole('tablist').boundingBox())!;
  const closeBounds = (await close.boundingBox())!;
  expect(panelBounds.y).toBeGreaterThanOrEqual(tabsBounds.y + tabsBounds.height);
  expect(closeBounds.y).toBeGreaterThanOrEqual(panelBounds.y + panelBounds.height);
  expect(await panel.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);

  const content = panel.getByText(/Global leaderboards are unavailable for this player\.|Email address/);
  if (browserName !== 'webkit' || !isMobile) {
    await global.hover();
    const dialogScroll = await dialog.evaluate(node => node.scrollTop);
    await page.mouse.wheel(0, 160);
    await expect.poll(() => dialog.evaluate(node => node.scrollTop)).toBeGreaterThan(dialogScroll);
  }
  await content.scrollIntoViewIfNeeded();
  await expect(content).toBeInViewport();
  await global.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(local).toBeFocused();
  await expect(dialog.getByRole('tabpanel', { name: 'Local', exact: true })).toBeVisible();
  await close.click();
  await expect(dialog).toBeHidden();
});

test('main menu: Records keeps Global scroll gestures inside the dialog when the panel fits', async ({ page, browserName, isMobile }) => {
  await page.setViewportSize({ width: 422, height: 640 });
  await page.goto('./');
  await page.evaluate(() => { document.body.style.minHeight = '200vh'; });
  await page.getByRole('button', { name: 'Hall of Records', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Hall of Records', exact: true });
  await dialog.getByRole('tab', { name: 'Global', exact: true }).click();
  const panel = dialog.getByRole('tabpanel', { name: 'Global', exact: true });
  expect(await panel.evaluate(node => node.scrollHeight)).toBe(await panel.evaluate(node => node.clientHeight));
  const pageScroll = await page.evaluate(() => window.scrollY);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeGreaterThan(pageScroll);
  await expect(dialog).toHaveCSS('overscroll-behavior-y', 'contain');

  if (browserName !== 'webkit' || !isMobile) {
    await panel.hover();
    await page.mouse.wheel(0, 240);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
  }
});

test('main menu: an unsaved defeat retries history after reload without replaying the summary', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page }) => {
  const lockOwner = await page.context().newPage();
  try {
    await lockOwner.goto('./');
    await lockOwner.evaluate(key => new Promise<void>(acquired => {
      void navigator.locks.request(key, () => new Promise<void>(release => {
        window.addEventListener('test-release-unsaved-defeat', () => release(), { once: true });
        acquired();
      }));
    }), RUN_RECORD_KEYS.primary);
    await page.goto('./');
    await expect(page.getByRole('navigation', { name: 'Main menu' })).toBeVisible();
    const record = { mode: 'dungeon', id: 'unsaved-defeat', outcome: 'defeat', recordedAt: 100,
      battlesWon: 0, floorsCleared: 0, deepestFloor: 1 };
    await page.evaluate(record => sessionStorage.setItem('tactics-guru:defeat-summary',
      JSON.stringify({ record, retryHistory: true })), record);
    await page.reload();
    const summary = page.getByRole('dialog', { name: 'Dungeon defeat', exact: true });
    await expect(summary).toBeVisible();
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'Main menu' })).toBeVisible();
    await expect(summary).toHaveCount(0);
    await page.getByRole('button', { name: 'Hall of Records', exact: true }).click();
    const records = page.getByRole('dialog', { name: 'Hall of Records', exact: true });
    await expect(records).toContainText('No finished journeys recorded yet.');
    await lockOwner.evaluate(() => window.dispatchEvent(new Event('test-release-unsaved-defeat')));
    await expect(records).toContainText('Journey unsaved-defeat');
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).records, RUN_RECORD_KEYS.primary))
      .toEqual([record]);
    await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage)
      .filter(key => key.startsWith('tactics-guru:pending-defeat-history:')))).toEqual([]);
  } finally { await lockOwner.close(); }
});

test('main menu: records display and reviewed export restore reset preserve active saves', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }, info) => {
  const rows: RunRecord[] = [
    { mode: 'run', id: 'authored-example', outcome: 'defeat', recordedAt: Date.UTC(2026, 10, 10, 12), battlesWon: 1, floorsCleared: null, deepestFloor: null },
    { mode: 'dungeon', id: 'dungeon-example', outcome: 'abandoned', recordedAt: Date.UTC(2026, 10, 10, 13), battlesWon: 6, floorsCleared: 2, deepestFloor: 3 },
  ];
  const encoded = encodeRunRecords({ ...emptyRunRecords(), records: rows })!;
  const saved = menuFixture('run');
  await page.addInitScript(({ records, encoded, run, saved }) => {
    if (sessionStorage.getItem('test:records-seeded')) return;
    localStorage.setItem(records.primary, 'preserved corrupt history'); localStorage.setItem(records.backup, encoded);
    localStorage.setItem(run.primary, saved); localStorage.setItem(run.backup, saved);
    sessionStorage.setItem('test:records-seeded', 'yes');
  }, { records: RUN_RECORD_KEYS, encoded, run: keys.run, saved });
  await page.goto('./');
  const activate = async (label: string) => {
    const target = page.getByRole('button', { name: label, exact: true });
    if (isMobile) await target.tap(); else await target.click();
  };
  await activate('Hall of Records');
  const dialog = page.getByRole('dialog', { name: 'Hall of Records', exact: true });
  const list = dialog.getByRole('list', { name: 'Recent journeys' });
  await expect(dialog.getByRole('status')).toContainText('History needs recovery');
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('listitem').first()).toContainText('Dungeon · Abandoned');
  const first=list.getByRole('listitem').first();
  await expect(first.locator('[data-stat=battlesWon] dd')).toHaveText('6');
  await expect(first.locator('[data-stat=floorsCleared] dd')).toHaveText('2');
  await expect(first).toContainText('Deepest floor: 3');
  const stored = () => page.evaluate(({ records, run }) => ({ primary: localStorage.getItem(records.primary), backup: localStorage.getItem(records.backup),
    runPrimary: localStorage.getItem(run.primary), runBackup: localStorage.getItem(run.backup) }), { records: RUN_RECORD_KEYS, run: keys.run });
  const before = await stored(); expect(before).toEqual({ primary: 'preserved corrupt history', backup: encoded, runPrimary: saved, runBackup: saved });
  await page.screenshot({ path: info.outputPath('records-recovery.png'), fullPage: true });
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  const download = page.waitForEvent('download'); await activate('Export primary history');
  const exported = await download; expect(exported.suggestedFilename()).toBe('tactics-guru-records-primary.json');
  expect(await readFile((await exported.path())!, 'utf8')).toBe('preserved corrupt history');
  expect(await stored()).toEqual(before);
  await activate('Reset records'); await activate('Cancel'); expect(await stored()).toEqual(before);
  await activate('Restore reviewed history'); await expect(dialog.getByRole('status')).toContainText('Run history updated');
  expect(await stored()).toEqual({ primary: encoded, backup: encoded, runPrimary: saved, runBackup: saved });
  await activate('Reset records'); await activate('Confirm reset records');
  await expect(dialog.getByRole('status')).toContainText('No finished journeys recorded yet.');
  const cleared = await stored(); expect(cleared.primary).toBe(encodeRunRecords(emptyRunRecords())); expect(cleared.backup).toBe(cleared.primary);
  expect(cleared.runPrimary).toBe(saved); expect(cleared.runBackup).toBe(saved);
  await activate('Close'); await expect(page.getByRole('button', { name: 'Hall of Records', exact: true })).toBeFocused();
});

test('main menu: records unavailable storage is honest and leaves gameplay navigation usable', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }) => {
  await page.addInitScript(slots => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function(key) {
      if (key === slots.primary || key === slots.backup) throw new DOMException('Blocked', 'SecurityError');
      return original.call(this, key);
    };
  }, RUN_RECORD_KEYS);
  await page.goto('./');
  const invoker = page.getByRole('button', { name: 'Hall of Records', exact: true });
  if (isMobile) await invoker.tap(); else await invoker.click();
  const dialog = page.getByRole('dialog', { name: 'Hall of Records', exact: true });
  await expect(dialog.getByRole('status')).toHaveText('Run history storage is unavailable. You can still play.');
  await expect(dialog.getByRole('button', { name: 'Reset records', exact: true })).toHaveCount(0);
  if (isMobile) await dialog.getByRole('button', { name: 'Close', exact: true }).tap(); else await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New Game', exact: true })).toBeEnabled();
  const newGame=async()=>{const target=page.getByRole('button',{name:'New Game',exact:true});if(isMobile)await target.tap();else await target.click();};
  await newGame();await expect(page.locator('#dungeon-map')).toBeVisible();
  const previous=JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!);
  await page.getByRole('link',{name:'Main menu',exact:true}).last().click();await newGame();
  const confirm=page.getByRole('dialog').getByRole('button',{name:'Start new dungeon',exact:true});
  if(isMobile)await confirm.tap();else await confirm.click();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  const current=JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!);
  expect(current.id).not.toBe(previous.id);
  expect(current.seed).not.toBe(previous.seed);
  expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).payload.id,DUNGEON_KEYS.primary)).toBe(current.id);
  await expect(page.locator('#dungeon-screen')).toContainText('Run history could not be confirmed');
});

test('main menu: records dungeon replacement withholds exploration until final history finishes', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page }) => {
  await page.goto('./'); await page.getByRole('button', { name: 'New Game', exact: true }).click();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  const map = await page.locator('#dungeon-map').elementHandle(); if (!map) throw Error('Missing exploration map');
  await page.evaluate(key => navigator.locks.request(key, () => {}), RUN_RECORD_KEYS.primary);
  const releaseHistory = await holdFinalRecordsWrite(page);
  await page.getByRole('button', { name: 'Start new dungeon', exact: true }).click();
  await page.locator('#dungeon-confirm-new').click();
  await expect(page.locator('html')).toHaveAttribute('data-records-held', 'yes');
  const before = await page.locator('#game').getAttribute('data-dungeon-snapshot');
  // A queued event from the detached old map must not move the newly installed journey.
  await map.evaluate(node => { for (const key of ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft']) {
    node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  } });
  expect(await page.locator('#game').getAttribute('data-dungeon-snapshot')).toBe(before);
  await expect(page.getByRole('heading', { name: 'Starting new dungeon', exact: true })).toBeVisible();
  await expect(page.locator('#dungeon-map')).not.toBeVisible();
  await releaseHistory();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Starting new dungeon', exact: true })).toHaveCount(0);
  await expect(page.locator('.dungeon-directions button:enabled').first()).toBeEnabled();
  await page.locator('.dungeon-directions button:enabled').first().click();
  const revision = JSON.parse(before!).revision;
  await expect.poll(async () => JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!).revision).toBe(revision + 1);
});

test('main menu: records replacing distinct saved and unsaved dungeon preserves both after interrupted history', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }, info) => {
  const mode = 'dungeon', slots = keys.dungeon, savedPayload = {...JSON.parse(menuFixture(mode)).payload,
    stats:{...freshRunStats(),enemiesKilled:0,movesTaken:6,activeMs:5000}};
  const encoded=encodeDungeon(savedPayload);
  if(!encoded.ok)throw Error('Invalid paired statistics fixture');const saved=encoded.text;
  const savedId = savedPayload.id, battle = menuFixture('battle');
  await page.goto('./');
  await page.evaluate(({ slots, saved, battleKeys, battle }) => {
    localStorage.setItem(slots.primary, saved); localStorage.setItem(slots.backup, saved);
    localStorage.setItem(battleKeys.primary, battle);
  }, { slots, saved, battleKeys: keys.battle, battle });
  await page.goto(`./?game=${mode}&entry=recovery`);
  const activate = async (target: ReturnType<Page['locator']>) => { if (isMobile) await target.tap(); else await target.click(); };
  await activate(page.getByRole('button', { name: `Play unsaved ${mode}`, exact: true }));
  await expect(page.locator('#dungeon-map')).toBeVisible();
  const snapshot = () => page.locator('#game').getAttribute('data-dungeon-snapshot');
  const live = JSON.parse((await snapshot())!), liveId = live.id;
  expect(liveId).not.toBe(savedId);
  const history = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{"records":[]}'), RUN_RECORD_KEYS.primary);
  const activeSlots = () => page.evaluate(slots => [localStorage.getItem(slots.primary), localStorage.getItem(slots.backup)], slots);
  const before = await activeSlots(); expect(before).toEqual([saved, saved]);
  const request = () => activate(page.getByRole('button', { name: 'Start new dungeon', exact: true }));
  await request(); await activate(page.locator('#dungeon-cancel-new'));
  expect((await history()).records).toEqual([]); expect(await activeSlots()).toEqual(before);
  await holdFinalRecordsWrite(page);
  await request(); await activate(page.locator('#dungeon-confirm-new'));
  await expect(page.locator('html')).toHaveAttribute('data-records-held', 'yes');
  const pending = (await history()).receipts[mode];
  expect(pending).toMatchObject({ kind: 'pending', record: { id: savedId }, other: { id: liveId } });
  const {boundary:_,...savedStats}=savedPayload.stats;
  expect(pending.record.stats).toEqual(savedStats);
  expect(pending.other.stats).toMatchObject({coverage:'whole-run',enemiesKilled:live.stats.enemiesKilled,movesTaken:live.stats.movesTaken});
  expect(pending.other.stats.activeMs).toBeGreaterThanOrEqual(live.stats.activeMs);
  expect((await history()).records).toEqual([]);
  const nextPayload = JSON.parse((await activeSlots())[0]!).payload;
  const nextId = nextPayload.id;
  expect([savedId, liveId]).not.toContain(nextId);
  const expectCurrentMap = () => expect(page.locator('#dungeon-map')).toBeVisible();
  // Startup resumes the new save and reconciles the pending pair.
  await page.reload(); await expectCurrentMap();
  await expect.poll(async () => (await history()).records).toHaveLength(2);
  const recorded = (await history()).records;
  expect(recorded.map((row: RunRecord) => row.id).sort()).toEqual([savedId, liveId].sort());
  expect(recorded.every((row: RunRecord) => row.mode === mode && row.outcome === 'abandoned')).toBe(true);
  expect(recorded.find((row:RunRecord)=>row.id===savedId).stats).toEqual(savedStats);
  expect(recorded.find((row:RunRecord)=>row.id===liveId).stats).toEqual(pending.other.stats);
  expect((await history()).bests[mode].movesTaken.id).toBe(savedId);
  await page.reload(); await expectCurrentMap(); expect((await history()).records).toEqual(recorded);
  expect(await page.evaluate(key => localStorage.getItem(key), keys.battle.primary)).toBe(battle);
  await page.getByRole('link', { name: 'Main menu', exact: true }).last().click();
  await activate(page.getByRole('button', { name: 'Hall of Records', exact: true }));
  await expect(page.getByRole('dialog').getByRole('listitem')).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('paired-records.png'), fullPage: true });
});

test('main menu: startup hides proof tools before application modules run',async({page,request})=>{
 await page.route('**/*',route=>
  ['script','stylesheet'].includes(route.request().resourceType()) ? route.abort() : route.continue());
 const response=await page.goto('./');
 if(!response)throw Error('Missing startup document response');
 expect(response.ok()).toBe(true);
 const shell=await response.text();
 // All three entry URLs must serve the same unmounted document.
 for(const path of ['./?game=dungeon','./dungeon']){
  const entry=await request.get(path);
  expect(entry.ok()).toBe(true);
  expect(entry.headers()['content-type']).toBe(response.headers()['content-type']);
  expect(await entry.text()).toBe(shell);
 }
 await expect(page.locator('#fit-status')).toBeVisible();
 await expect(page.locator('#fit-status')).toHaveText('Loading');
 await expect(page.getByRole('button',{name:'Restart proof scene',exact:true})).not.toBeVisible();
 await expect(page.getByText('Board controls',{exact:true})).not.toBeVisible();
 await expect(page.getByText('Measurements',{exact:true})).not.toBeVisible();
 await expect(page.getByRole('complementary',{name:'Proof scene diagnostics'})).toHaveCount(0);
 await expect(page.getByRole('complementary',{name:'Game status',exact:true})).toBeVisible();
 await expect(page.locator('#fit-restart')).not.toBeVisible();
 await expect(page.locator('#board-caption')).not.toBeVisible();
 await page.screenshot({path:test.info().outputPath('neutral-startup.png')});
});

test('main menu: failed gameplay imports retain visible recovery without proof tools',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route(/\/startDungeonApp(?:-[^/]+\.js|\.ts)(?:\?|$)/,route=>route.abort());
 await page.goto('./?game=dungeon');
 await expect(page.getByRole('alert')).toHaveText('Error: Could not load the application. Reload the page to retry.');
 await expect(page.getByRole('alert')).toBeVisible();
 await expect(page.getByText('Board controls',{exact:true})).not.toBeVisible();
 await expect(page.getByText('Measurements',{exact:true})).not.toBeVisible();
 await expect(page.getByRole('complementary',{name:'Proof scene diagnostics'})).toHaveCount(0);
 expect(errors).toEqual([]);
});

test('main menu: post-mount dungeon failure remains visible and preserves saves',async({page},info)=>{
 const mode = 'dungeon';
 const saved=menuFixture(mode);
 const backup='preserved recovery bytes';
 await page.addInitScript(({slots,saved,backup})=>{localStorage.setItem(slots.primary,saved);localStorage.setItem(slots.backup,backup);},{slots:keys[mode],saved,backup});
 await page.route(/\/startDungeonApp(?:-[^/]+\.js|\.ts)(?:\?|$)/,async route=>{
  const response=await route.fetch();
  await route.fulfill({response,body:(await response.text())+'\nthrow new Error("review: post-mount initialization failed");\n'});
 });
 await page.goto('./?game=dungeon');
 await expect(page.getByRole('alert')).toHaveText('Error: Could not load the application. Reload the page to retry.');
 await expect(page.getByRole('alert')).toBeInViewport();
 await expect(page.locator('#fit-board-controls')).not.toBeVisible();
 await expect(page.locator('#fit-measurements')).not.toBeVisible();
 expect(await page.evaluate(slots=>({primary:localStorage.getItem(slots.primary),backup:localStorage.getItem(slots.backup)}),keys[mode])).toEqual({primary:saved,backup});
 await page.screenshot({path:info.outputPath(`${mode}-post-mount-error.png`)});
});

test('main menu: read-only root, separate artwork and isolated loading',async({page})=>{
 const requests:string[]=[];page.on('request',r=>requests.push(r.url()));
 await page.addInitScript(()=>{Storage.prototype.setItem=function(k,_v){throw Error(`Unexpected menu write ${k}`);};});
 await page.goto('./');
 await expect(page.locator('[data-menu-action]')).toHaveText(['Continue','New Game','Hall of Records','Settings']);
 await expect(page.getByText('A path through the forgotten realms')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeDisabled();
 const image=page.getByRole('img',{name:'Tactics Guru'});await expect(image).toBeVisible();
 expect(await image.evaluate(n=>(n as HTMLImageElement).naturalWidth/(n as HTMLImageElement).naturalHeight)).toBe(3);
 // Check the boot requests before opening dialogs or taking a full-page capture.
 await page.locator('.menu-backdrop').evaluate(node => (node as HTMLImageElement).decode());
 const landscape = await page.evaluate(() => matchMedia('(orientation: landscape)').matches);
 const painting = landscape ? 'doorway' : 'dawn';
 expect(requests.filter(url => /\/menu\/.*\.webp/.test(url)).map(url => url.split('/').pop()).sort())
   .toEqual([painting + '.webp', 'title.webp']);
 await expect(page.locator('canvas')).toHaveCount(0);
 expect(requests.some(url=>/\/start-[^/]+\.js|\.mp3|\.ogg|\/battle\/audio/.test(url))).toBe(false);
  const invoker = page.getByRole('button', { name: 'Hall of Records', exact: true });
  await invoker.focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Hall of Records', exact: true });
  await expect(dialog.getByRole('status')).toHaveText('No finished journeys recorded yet.');
  await expect(dialog).toContainText('Records stay on this device and browser');
  expect(await page.evaluate(slots => [localStorage.getItem(slots.primary), localStorage.getItem(slots.backup)], RUN_RECORD_KEYS)).toEqual([null, null]);
  await dialog.getByRole('button', { name: 'Close', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(invoker).toBeFocused(); await expect(dialog).not.toBeVisible();
 await page.getByRole('button',{name:'Hall of Records'}).click();await expect(page.getByRole('dialog')).toContainText('No finished journeys recorded yet');
 await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Hall of Records'})).toBeFocused();
 await page.getByRole('button',{name:'Settings',exact:true}).click();await expect(page.getByRole('dialog')).toContainText('Sound controls');
 await expect(page.getByRole('dialog')).toContainText('Combat controls');
 await expect(page.getByRole('radio',{name:'Auto'})).toBeChecked();
 const privacy = page.getByRole('dialog').getByText('Privacy & analytics',{exact:true});
 await privacy.focus();await page.keyboard.press('Tab');
 await expect(page.getByRole('button',{name:'Close',exact:true})).toBeFocused();await page.keyboard.press('Shift+Tab');
 await expect(privacy).toBeFocused();
 await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Settings',exact:true})).toBeFocused();
 await page.screenshot({path:test.info().outputPath('menu.png'),fullPage:true});
 const placements = await page.locator('[data-menu-action]').evaluateAll(nodes =>
   nodes.map(node => node.getBoundingClientRect()));
 expect(new Set(placements.map(({left}) => left)).size).toBe(1);
 expect(Math.min(...placements.map(({height}) => height))).toBeGreaterThanOrEqual(48);
});
test('main menu: Standalone battle loads the valley even across a restart during loading', async ({page, isMobile}) => {
  await page.emulateMedia({reducedMotion:'no-preference'});
  const requests = new Set<string>();
  let release!: () => void;
  const delay = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/(arch|valley|ground|pine|draw)(-[\w-]+)?\.(webp|png)$/, async route => {
    const name = route.request().url().split('/').pop()!.split(/[-.]/)[0];
    requests.add(name);
    if (name === 'arch') await delay;
    await route.continue();
  });
  await page.goto('./');
  const link = page.getByRole('link',{name:'Standalone battle'});
  if (isMobile) await link.tap(); else await link.press('Enter');
  await expect(page).toHaveURL(/\?game=battle&entry=new$/);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const weather = page.locator('#battle-weather');
  try {
    await expect(page.locator('#battle-board-caption')).toContainText('Corners');
    await expect.poll(() => [...requests].sort()).toEqual(['arch','draw','ground','pine','valley']);
    const original = await weather.elementHandle();
    await page.locator('#fit-restart').click();
    await page.locator('#battle-confirm-restart').click();
    await expect.poll(() => original!.evaluate(node => node.isConnected)).toBe(false);
  } finally { release(); }
  await expect(weather).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#battle-turn-queue li:not([aria-current=step])').first()).toBeVisible();
  await expect(page.locator('#battle-actor img:not([hidden])')).toBeVisible();
  await page.reload();
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  await expect(weather).toHaveCount(1);
  await expect(page.locator('#battle-board-caption')).toContainText('Corners');
});

test('main menu: legacy battle and run slots are ignored through launch and dungeon Continue', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
  await page.goto('./?game=dungeon&entry=continue');
  await expect(page.locator('#main-menu')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
  await expect(page).toHaveURL(new URL('./', test.info().project.use.baseURL!).href);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes(':dungeon:')))).toEqual([]);
  const seed = {
    [keys.battle.primary]: menuFixture('battle'),
    [keys.battle.backup]: 'damaged battle backup',
    [keys.run.primary]: menuFixture('run'),
    [keys.run.backup]: 'damaged run backup',
    [RUN_RECORD_KEYS.primary]: encodeRunRecords(emptyRunRecords())!,
    'tactics-guru:combat-controls': 'rail',
  };
  await page.evaluate(values=>{
    for (const [key,text] of Object.entries(values)) localStorage.setItem(key,text);
    window.dispatchEvent(new Event('storage'));
  },seed);
  const menu = page.getByRole('button',{name:'Continue',exact:true});
  await expect(menu).toBeDisabled();
  await expect(page.getByRole('button',{name:'Save recovery',exact:true})).not.toBeVisible();

  await page.getByRole('button',{name:'New Game',exact:true}).click();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  await page.getByRole('link',{name:'Main menu',exact:true}).click();
  await expect(menu).toBeEnabled();
  const getValues = (names: string[]) => page.evaluate(names=>Object.fromEntries(names.map(key=>[key,localStorage.getItem(key)])),names);
  const primary = await page.evaluate(key => localStorage.getItem(key), keys.dungeon.primary);
  const dungeonId = JSON.parse(primary!).payload.id;
  if (isMobile) await menu.tap(); else await menu.press('Enter');
  await expect(page).toHaveURL(/[?]game=dungeon$/);
  await expect(page.locator('#dungeon-map')).toBeVisible();
  expect(JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!).id).toBe(dungeonId);
  await page.reload();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  expect(JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!).id).toBe(dungeonId);
  expect(await getValues(Object.keys(seed))).toEqual(seed);
});

test('main menu: save recovery lists only the dungeon backup', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
  await page.addInitScript(({keys,battle,run,dungeon})=>{
    localStorage.setItem(keys.battle.primary,battle);
    localStorage.setItem(keys.run.primary,run);
    localStorage.setItem(keys.dungeon.primary,'broken');
    localStorage.setItem(keys.dungeon.backup,dungeon);
  },{keys,battle:menuFixture('battle'),run:menuFixture('run'),dungeon:menuFixture('dungeon')});
  await page.goto('./');
  await page.getByRole('button',{name:'Save recovery',exact:true}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('a')).toHaveCount(1);
  await expect(dialog.locator('a')).toHaveText('Dungeon · backup (some progress may be lost) · recovery needed');
  await dialog.locator('a').click();
  await expect(page.getByRole('dialog')).toContainText('Dungeon save recovery');
  await dialog.getByRole('button',{name:'Continue backup dungeon',exact:true}).click();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  await expect(page.locator('.dungeon-status')).toContainText('Continued backup');
  expect(JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!).id)
    .toBe(JSON.parse(menuFixture('dungeon')).payload.id);
});

test('main menu: New Game confirms over the menu and preserves other save families', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 const text=menuFixture('dungeon');await page.addInitScript(({keys,text})=>{localStorage.setItem(keys.dungeon.backup,text);localStorage.setItem(keys.battle.primary,'battle sentinel');},{keys,text});
 await page.goto('./');await page.getByRole('button',{name:'New Game',exact:true}).click();
 await expect(page.locator('#main-menu')).toBeVisible();await expect(page.getByRole('dialog')).toContainText('Start new dungeon?');
 await page.getByRole('button',{name:'Close',exact:true}).click();await expect(page.getByRole('button',{name:'New Game',exact:true})).toBeFocused();
 expect(await page.evaluate(key=>localStorage.getItem(key),keys.dungeon.backup)).toBe(text);
 expect(await page.evaluate(key=>localStorage.getItem(key),keys.dungeon.primary)).toBeNull();
 expect(await page.evaluate(key=>localStorage.getItem(key),RUN_RECORD_KEYS.primary)).toBeNull();
 await page.getByRole('button',{name:'New Game',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Start new dungeon',exact:true}).click();
 await expect(page.locator('#dungeon-screen')).toContainText('Floor 1');await expect(page.locator('dialog')).not.toBeVisible();
 expect(await page.evaluate(key=>localStorage.getItem(key),keys.battle.primary)).toBe('battle sentinel');
 await expect.poll(()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'{"records":[]}').records,RUN_RECORD_KEYS.primary))
  .toMatchObject([{id:JSON.parse(text).payload.id,mode:'dungeon',outcome:'abandoned'}]);
});

test('main menu: records concurrent confirmed dungeon replacements retain one immutable old result', { tag: '@desktop-chromium-portrait-webkit' }, async({page,context,isMobile})=>{
 const saved=menuFixture('dungeon'),id=JSON.parse(saved).payload.id;
 await page.goto('./');await page.evaluate(({keys,saved})=>{
  localStorage.setItem(keys.primary,saved);localStorage.setItem(keys.backup,saved);
 },{keys:DUNGEON_KEYS,saved});
 const other=await context.newPage(),errors:string[]=[];
 for(const tab of [page,other])tab.on('pageerror',error=>errors.push(error.message));
 const activate=async(tab:Page,label:string)=>{const target=tab.getByRole('button',{name:label,exact:true});if(isMobile)await target.tap();else await target.click();};
 try{
  await Promise.all([page.reload(),other.goto('./')]);
  await Promise.all([activate(page,'New Game'),activate(other,'New Game')]);
  for(const tab of [page,other])await expect(tab.getByRole('dialog')).toContainText('Start new dungeon?');
  await Promise.all([page.waitForURL(/\?game=dungeon/,{waitUntil:'domcontentloaded'}),other.waitForURL(/\?game=dungeon/,{waitUntil:'domcontentloaded'}),
    activate(page,'Start new dungeon'),activate(other,'Start new dungeon')]);
  for(const tab of [page,other])await expect(tab.locator('#dungeon-screen')).toHaveAttribute('data-boot','ready');
  const history=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'{"records":[]}').records,RUN_RECORD_KEYS.primary);
  await expect.poll(history).toMatchObject([{id,mode:'dungeon',outcome:'abandoned'}]);
  const currentId=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'{"payload":{}}').payload.id,DUNGEON_KEYS.primary);
  await expect.poll(currentId).toMatch(/^[A-Za-z0-9-]{1,64}$/);expect(await currentId()).not.toBe(id);
  await page.goto('./');await activate(page,'Hall of Records');
  await expect(page.getByRole('dialog').getByRole('listitem')).toHaveCount(1);
  expect(await history()).toHaveLength(1);expect(errors).toEqual([]);
 }finally{await other.close();}
});
test('main menu: New Game starts immediately when no dungeon save exists',async({page})=>{
 await page.addInitScript(({keys})=>{localStorage.setItem(keys.battle.primary,'battle sentinel');localStorage.setItem(keys.run.primary,'run sentinel');},{keys});
 await page.goto('./');
 const otherModes = page.getByRole('navigation', {name:'Other modes'});
 const run = await otherModes.getByRole('link',{name:'Three-encounter run'}).getAttribute('href');
 const battle = await otherModes.getByRole('link',{name:'Standalone battle'}).getAttribute('href');
 const map = await otherModes.getByRole('link',{name:'Map inspection'}).getAttribute('href');
 await page.getByRole('button',{name:'New Game',exact:true}).click();
 await expect(page.locator('#dungeon-screen')).toContainText('Floor 1');
 await expect(page.getByRole('link',{name:'Three-battle scenario'})).toHaveAttribute('href',run!);
 await expect(page.getByRole('link',{name:'Single battle'})).toHaveAttribute('href',battle!);
 await expect(page.getByRole('link',{name:'Map prototype'})).toHaveAttribute('href',map!);
 await expect(page.locator('dialog')).not.toBeVisible();
 await expect.poll(()=>page.evaluate(key=>localStorage.getItem(key),keys.dungeon.primary)).not.toBeNull();
 expect(await page.evaluate(key=>localStorage.getItem(key),keys.battle.primary)).toBe('battle sentinel');
 expect(await page.evaluate(key=>localStorage.getItem(key),keys.run.primary)).toBe('run sentinel');
});
test('main menu: starting floor layout persists and applies only to new local dungeons', async ({ page, isMobile }) => {
 const activate = async (control: Locator) => {
  await expect(control).toBeEnabled();
  if (isMobile) await control.tap();
  else {
   await control.focus();
   await expect(control).toBeFocused();
   await control.press('Enter');
  }
 };
 const menuButton = (name: string) => page.getByRole('button', { name, exact: true });
 const dialog = page.getByRole('dialog');
 const openLayout = async () => {
  await activate(menuButton('Settings'));
  await activate(dialog.locator('summary').filter({ hasText: /^Advanced$/ }));
  return dialog.getByRole('combobox', { name: 'Starting floor layout' });
 };
 const closeSettings = async () => {
  await activate(dialog.getByRole('button', { name: 'Close', exact: true }));
  await expect(dialog).toBeHidden();
  if (!isMobile) await expect(menuButton('Settings')).toBeFocused();
 };
 const saved = async () => {
  await expect(page.locator('#dungeon-map')).toBeVisible();
  const text = await page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary);
  const decoded = decodeDungeon(text ?? '');
  if (!decoded.ok) throw Error(`Missing valid dungeon save: ${decoded.reason}`);
  return decoded.state;
 };

 await page.goto('./');
 const layout = await openLayout();
 await expect(layout.locator('option')).toHaveText(['Rooms (default)', 'Sector graph', 'Arena']);
 await expect(layout).toHaveValue('rooms-v1');
 expect((await layout.boundingBox())!.height).toBeGreaterThanOrEqual(44);
 if (!isMobile) {
  await layout.focus();
  await expect(layout).toBeFocused();
  await page.keyboard.press('a');
 } else {
  await layout.selectOption('arena-v1');
 }
 await expect(layout).toHaveValue('arena-v1');
 await page.reload();
 await expect(await openLayout()).toHaveValue('arena-v1');
 await closeSettings();
 await activate(menuButton('New Game'));
 const first = await saved();
 expect(first.floors[0].descriptor).toMatchObject({
  generator: 'arena-v1', seed: expect.any(Number), mapHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
 });

 await page.goto('./');
 const originalSave = await page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary);
 const updated = await openLayout();
 // Interact with the native select after the disclosure and dialog use actual touch or keyboard.
 await updated.selectOption('sector-graph-v1');
 expect(await page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary)).toBe(originalSave);
 await closeSettings();
 await activate(menuButton('Continue'));
 await expect(page.locator('#dungeon-map')).toBeVisible();
 const resumed = JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!);
 expect(resumed.floors[0]).toEqual(first.floors[0]);

 await page.goto('./');
 await activate(menuButton('New Game'));
 await activate(dialog.getByRole('button', { name: 'Start new dungeon', exact: true }));
 const next = await saved();
 expect(next.id).not.toBe(first.id);
 expect(next.floors[0].descriptor.generator).toBe('sector-graph-v1');
});
test('main menu: starting floor layout reflects preference changes from another tab', async ({page, context}) => {
 await page.goto('./');
 await page.getByRole('button', { name: 'Settings', exact: true }).click();
 await page.locator('summary').filter({ hasText: /^Advanced$/ }).click();
 const layout = page.getByRole('combobox', { name: 'Starting floor layout' });
 await expect(layout).toHaveValue('rooms-v1');
 const otherTab = await context.newPage();
 await otherTab.goto('./');
 await otherTab.getByRole('button', { name: 'Settings', exact: true }).click();
 await otherTab.locator('summary').filter({ hasText: /^Advanced$/ }).click();
 await otherTab.getByRole('combobox', { name: 'Starting floor layout' }).selectOption('arena-v1');
 await expect(layout).toHaveValue('arena-v1');
});
test.extend({pinDungeonSeed:13})('main menu: New Game stays playable after retrying an unreadable dungeon save', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 const corrupt='unreadable dungeon save';
 await page.addInitScript(({ key, corrupt, layoutKey }) => {
  localStorage.setItem(key, corrupt);
  localStorage.setItem(layoutKey, 'arena-v1');
 }, { key: keys.dungeon.primary, corrupt, layoutKey: DUNGEON_STARTING_LAYOUT_KEY });
 await page.goto('./');
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeDisabled();
 const newGame=page.getByRole('button',{name:'New Game',exact:true});
 if(isMobile)await newGame.tap();else{await newGame.focus();await page.keyboard.press('Enter');}
 await expect(page.getByRole('heading',{name:/Dungeon · Floor 1/})).toBeFocused();
 const screen=page.locator('#dungeon-screen'),dialog=page.getByRole('dialog');
 await expect(screen).toContainText('Playing unsaved.');
 await expect(dialog).toHaveCount(0);
 const unsaved = JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!);
 expect(unsaved.floors[0].descriptor.generator).toBe('arena-v1');
 const map=page.locator('#dungeon-map');
 const position=Number(await map.getAttribute('data-position'));
 const activate=async (target:Locator)=>{if(isMobile)await target.tap();else await target.click();};
 await activate(page.getByRole('button',{name:'Save recovery',exact:true}));
 await activate(dialog.getByRole('button',{name:'Retry saving current progress',exact:true}));
 await expect(dialog).toHaveCount(0);
 await expect(screen).toContainText('Progress unsaved: recoveryRequired');
 await activate(page.getByRole('button',{name:'East',exact:true}));
 await expect(map).toHaveAttribute('data-position',String(position+1));
 await expect(screen).toContainText('Playing unsaved.');
 expect(await page.evaluate(key=>localStorage.getItem(key),keys.dungeon.primary)).toBe(corrupt);
});
test('main menu: changed dungeon save requires a fresh confirmation', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 const text=menuFixture('dungeon');await page.goto('./');await page.evaluate(({key,text})=>localStorage.setItem(key,text),{key:keys.dungeon.primary,text});
 await page.getByRole('button',{name:'New Game',exact:true}).click();
 await page.evaluate(key=>localStorage.setItem(key,'changed while confirming'),keys.dungeon.primary);
 await page.getByRole('dialog').getByRole('button',{name:'Start new dungeon',exact:true}).click();
 await expect(page.getByRole('dialog')).toContainText('Start new dungeon?');
 expect(await page.evaluate(key=>localStorage.getItem(key),keys.dungeon.primary)).toBe('changed while confirming');
 await page.getByRole('dialog').getByRole('button',{name:'Start new dungeon',exact:true}).click();
 await expect(page.locator('#dungeon-map')).toBeVisible();
 const replacement = decodeDungeon((await page.evaluate(key => localStorage.getItem(key), keys.dungeon.primary)) ?? '');
 expect(replacement.ok).toBe(true);
});
test('main menu: a changed backup checkpoint requires a fresh confirmation', async ({page}) => {
 const backup = encodeDungeonRollback(freshDungeon('reviewed-backup', 13));
 if (!backup.ok) throw Error(backup.reason);
 await page.goto('./');
 await page.evaluate(({ key, text }) => localStorage.setItem(key, text), { key: DUNGEON_KEYS.backup, text: backup.text });
 await page.getByRole('button', { name: 'New Game', exact: true }).click();
 const dialog = page.getByRole('dialog', { name: 'Start new dungeon?' });
 const confirm = dialog.getByRole('button', { name: 'Start new dungeon', exact: true });
 await expect(confirm).toBeVisible();
 await page.evaluate(({ key, checkpoint }) => localStorage.setItem(key, JSON.stringify([checkpoint])), {
  key: DUNGEON_BACKUP_CHECKPOINT_KEY, checkpoint: backup.checkpoint,
 });
 await confirm.click();
 await expect(page.locator('#dungeon-screen')).toBeAttached();
 await expect(confirm).toBeVisible();
 expect(await page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.backup)).toBe(backup.text);
 expect(await page.evaluate(key => localStorage.getItem(key), DUNGEON_BACKUP_CHECKPOINT_KEY)).toBe(JSON.stringify([backup.checkpoint]));
});
test('main menu: unavailable storage and failed artwork keep native actions usable',async({page,isMobile})=>{
 await page.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('denied','SecurityError');}}));
 await page.route('**/menu/*',route=>route.abort());await page.goto('./');
 await expect(page.getByRole('heading',{name:'Tactics Guru'})).toBeVisible();await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Save recovery',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Settings',exact:true}).click();
 await page.locator('summary').filter({ hasText: /^Advanced$/ }).click();
 const layout = page.getByRole('combobox', { name: 'Starting floor layout' });
 await layout.selectOption('arena-v1');
 await expect(layout).toHaveValue('rooms-v1');
 await expect(page.getByRole('dialog')).toContainText('could not save the starting floor layout');
 await page.getByText('Privacy & analytics', {exact:true}).click();
 await expect(page.getByRole('dialog')).toContainText('This choice does not affect leaderboard access.');
 await expect(page.getByRole('dialog').locator('[data-telemetry-status]')).toBeVisible();await page.getByRole('checkbox',{name:'Allow anonymous analytics and error reports',exact:true}).click();await expect(page.getByRole('dialog')).toContainText('could not save your preference');
 await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
 const newGame=page.getByRole('button',{name:'New Game',exact:true});
 if(isMobile)await newGame.tap();else await newGame.click();
 await expect(page.locator('#dungeon-screen')).toContainText('Playing unsaved.');
 await expect(page.getByRole('dialog')).toHaveCount(0);
});
test('main menu: portrait composition scrolls at narrow, short and enlarged text sizes', { tag: '@mobile-portrait' }, async({page})=>{
 await page.goto('./nonexistent');
 await expect(page).toHaveURL(new URL('./', test.info().project.use.baseURL!).href);
 await expect(page.locator('[data-menu-action]')).toHaveCount(4);
 await expect(page.locator('canvas')).toHaveCount(0);
 await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
 for(const [width,height] of [[320,568],[915,412],[1280,720]]){
  await page.setViewportSize({width,height});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const menu=(await page.locator('#main-menu').boundingBox())!;expect(menu.width).toBeLessThanOrEqual(width);
  // Landscape puts the commands beside the painting; the command column itself stays narrow.
  const commands=(await page.getByRole('navigation',{name:'Main menu'}).boundingBox())!;
  expect(commands.width).toBeLessThanOrEqual(512);expect(commands.x+commands.width).toBeLessThanOrEqual(width);
  // The leaf stays small when text grows. Continue still fits on one line.
  const lines = await page.locator('[data-menu-action=continue]').evaluate(button => {
    const range = document.createRange();
    range.selectNodeContents(button);
    return range.getClientRects().length;
  });
  expect(lines).toBe(1);
  const heights=await page.locator('[data-menu-action]').evaluateAll(buttons=>buttons.map(button=>button.getBoundingClientRect().height));
  expect(heights).toHaveLength(4);
  for(const height of heights)expect(height).toBeGreaterThanOrEqual(44);
  await page.getByRole('link',{name:'Map inspection'}).scrollIntoViewIfNeeded();await expect(page.getByRole('link',{name:'Map inspection'})).toBeInViewport();
  await page.screenshot({path:test.info().outputPath(`menu-${width}x${height}.png`),fullPage:true});
 }
});
test('main menu: Continue opens recovery when a valid primary is paired with an unreadable backup', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 const primary=menuFixture('dungeon');
 await page.goto('./');
 await page.evaluate(({key,primary})=>localStorage.setItem(key,primary),{key:keys.dungeon.primary,primary});
 await page.addInitScript(backup=>{
  const read=Storage.prototype.getItem;
  Storage.prototype.getItem=function(key){
   if(key===backup)throw new DOMException('Backup unavailable','SecurityError');
   return read.call(this,key);
  };
 },keys.dungeon.backup);
 await page.goto('./?game=dungeon');
 await expect(page.locator('#main-menu')).toBeVisible();
 const resume=page.getByRole('button',{name:'Continue',exact:true});
 await expect(resume).toBeEnabled();
 await resume.click();
 const recovery=page.getByRole('dialog',{name:'Dungeon save recovery',exact:true});
 await expect(recovery).toContainText('primary: valid. backup: unavailable.');
 const download=page.waitForEvent('download');
 await recovery.getByRole('button',{name:'Export primary save',exact:true}).click();
 expect(readFileSync((await (await download).path())!,'utf8')).toBe(primary);
 await expect(recovery).toBeVisible();
 await recovery.getByRole('button',{name:'Close',exact:true}).click();
 await expect(page.locator('#main-menu')).toBeVisible();
 expect(await page.evaluate(key=>localStorage.getItem(key),keys.dungeon.primary)).toBe(primary);
});
test('main menu: failed new-game write retains exportable recovery copies', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 const text=menuFixture('dungeon');
 await page.addInitScript(({key,text})=>{
  localStorage.setItem(key,text);const original=Storage.prototype.setItem;
  Storage.prototype.setItem=function(key,value){if(key.includes(':dungeon:'))throw new DOMException('full','QuotaExceededError');original.call(this,key,value);};
 },{key:keys.dungeon.primary,text});
 await page.goto('./');await page.getByRole('button',{name:'New Game',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Start new dungeon',exact:true}).click();
 await expect(page.getByRole('dialog')).toContainText('Dungeon save recovery');
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export primary save',exact:true}).click();
 const file=await (await download).path();expect(readFileSync(file!,'utf8')).toBe(text);
 await expect(page.getByRole('dialog')).toContainText('Reset refused: quota');
 expect(await page.evaluate(key=>localStorage.getItem(key),keys.dungeon.primary)).toBe(text);
});

const cutsceneSettingsTest = test.extend({ routineCutscenes: true });
cutsceneSettingsTest('main menu: routine cutscene preference persists after reload', async ({page,isMobile}) => {
 const settings = page.getByRole('button',{name:'Settings',exact:true});
 const toggle = page.getByRole('checkbox',{name:'Play routine cutscenes'});
 await page.goto('./');
 await settings.click();
 await expect(toggle).toBeChecked();
 await expect(toggle).toHaveAccessibleDescription(/Designated story or progression cutscenes may still play/);
 if (isMobile) await toggle.tap();
 else { await toggle.focus(); await page.keyboard.press('Space'); }
 await expect(toggle).not.toBeChecked();
 await page.reload();
 await settings.click();
 await expect(toggle).not.toBeChecked();
});

for(const path of ['unsaved play','failed replacement'] as const)test(`main menu: dungeon departure after rejected movement retains ${path} warning`, { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 // Departure flushes playtime independently of rejected movement and export.
 await page.addInitScript(()=>{document.hasFocus=()=>false;});
 if(path==='failed replacement')await page.addInitScript(()=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.includes(':dungeon:'))throw new DOMException('full','QuotaExceededError');set.call(this,key,value);};});
 // This checks departure after a rejected exploration command, not encounter
 // placement. An arbitrary first compass step can enter a battle and hide the map.
 if(path==='unsaved play')await page.addInitScript(()=>{
  const draw=crypto.getRandomValues.bind(crypto);
  crypto.getRandomValues=((array:ArrayBufferView<ArrayBuffer>)=>{
   if(array instanceof Uint32Array&&array.length===1){array[0]=13;return array;}
   return draw(array);
  }) as typeof crypto.getRandomValues;
 });
 await page.goto(path==='unsaved play'?'./?game=dungeon&entry=recovery':'./?game=dungeon&entry=new');
 if(path==='unsaved play'){
  await page.getByRole('button',{name:'Play unsaved dungeon',exact:true}).click();
  const map=page.locator('#dungeon-map');await expect(map).toBeVisible();
  const position=Number(await map.getAttribute('data-position'));
  await page.getByRole('button',{name:'East',exact:true}).click();
  await expect(map).toBeVisible();await expect(map).toHaveAttribute('data-position',String(position+1));
 }else{
  await expect(page.getByRole('dialog')).toContainText('Reset refused: quota');
  await page.getByRole('button',{name:'Play unsaved dungeon',exact:true}).click();
 }
 const before=await page.locator('#game').getAttribute('data-dungeon-snapshot');
 expect(JSON.parse(before!).phase).toBe('ready');await expect(page.locator('#dungeon-map')).toBeVisible();
 if(path==='unsaved play'){
  expect(JSON.parse(before!).seed).toBe(13);
  expect(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.includes(':dungeon:')))).toEqual([]);
 }
 const blocked=await page.locator('.dungeon-directions button:disabled').first().getAttribute('aria-label');
 const arrows:Record<string,string>={North:'ArrowUp',East:'ArrowRight',South:'ArrowDown',West:'ArrowLeft'};
 await page.locator('#dungeon-map').press(arrows[blocked!]);
 await expect(page.locator('.dungeon-status')).toContainText('Movement refused');
 const cancel=page.waitForEvent('dialog');
 const departure=page.getByRole('link',{name:'Main menu',exact:true}).click();
 await (await cancel).dismiss();await departure;
 await expect(page.getByRole('dialog')).toContainText('Dungeon save recovery');
 expect(await page.locator('#game').getAttribute('data-dungeon-snapshot')).toBe(before);
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export current progress',exact:true}).click();
 const file=await (await download).path();expect(JSON.parse(readFileSync(file!,'utf8')).payload).toEqual(JSON.parse(before!));
 const accept=page.waitForEvent('dialog');const leave=page.getByRole('link',{name:'Main menu',exact:true}).click();
 await (await accept).accept();await leave;await expect(page.locator('#main-menu')).toBeVisible();
});


test('main menu: five-stat records and retained personal bests stay keyboard and touch accessible', async ({page,isMobile,context},info)=>{
  const at=Date.UTC(2026,10,11,12),oldId='old-best-'+ 'a'.repeat(55);
  const old:RunRecord={mode:'run',id:oldId,outcome:'victory',recordedAt:at-86400000,battlesWon:3,floorsCleared:null,deepestFloor:null,
    stats:{version:2,coverage:'whole-run',timeCoverage:'whole-run',enemiesKilled:900,movesTaken:800,activeMs:3661000}};
  let history=appendRunRecord(emptyRunRecords(),old);
  for(let i=0;i<101;i++)history=appendRunRecord(history,{...old,id:`recent-${i}`,outcome:'abandoned',recordedAt:at+i*1000,battlesWon:1,
    stats:{version:2,coverage:'whole-run',timeCoverage:'whole-run',enemiesKilled:i,movesTaken:i,activeMs:i*1000}});
  history=appendRunRecord(history,{mode:'dungeon',id:'dungeon-example',outcome:'abandoned',recordedAt:at+200000,battlesWon:6,floorsCleared:2,deepestFloor:3,
    stats:{version:2,coverage:'whole-run',timeCoverage:'whole-run',enemiesKilled:55,movesTaken:80,activeMs:95000}});
  history=appendRunRecord(history,{...old,id:'time-partial-example',outcome:'abandoned',battlesWon:1,recordedAt:at+250000,
    stats:{version:2,coverage:'whole-run',timeCoverage:'since-upgrade',enemiesKilled:5,movesTaken:6,activeMs:99999999}});
  history=appendRunRecord(history,{mode:'run',id:'legacy-example',outcome:'defeat',recordedAt:at+300000,battlesWon:1,floorsCleared:null,deepestFloor:null});
  history=appendRunRecord(history,{...old,id:'partial-example',outcome:'abandoned',battlesWon:1,recordedAt:at+400000,
    stats:{version:2,coverage:'since-upgrade',timeCoverage:'since-upgrade',enemiesKilled:99999,movesTaken:99999,activeMs:99999999}});
  const encoded=encodeRunRecords({...history,legacyBestCoverage:true});if(!encoded)throw Error('Invalid stats fixture');
  await page.addInitScript(({key,encoded})=>localStorage.setItem(key,encoded),{key:RUN_RECORD_KEYS.primary,encoded});
  await page.goto('./');const invoker=page.getByRole('button',{name:'Hall of Records',exact:true});
  if(!isMobile)await invoker.focus();if(isMobile)await invoker.tap();else await page.keyboard.press('Enter');
  const dialog=page.getByRole('dialog'),recent=dialog.getByRole('list',{name:'Recent journeys'});
  await expect(recent.getByRole('listitem')).toHaveCount(100);await expect(recent).not.toContainText(oldId);
  const partial=recent.getByRole('listitem').first();await expect(partial).toContainText('tracked since upgrade');
  await expect(partial.locator('[data-stat]')).toHaveCount(5);
  await expect(partial.locator('[data-stat=floorsCleared] dd')).toHaveText('N/A — authored run');
  const legacy=recent.getByRole('listitem').nth(1);await expect(legacy).toContainText('Older record');
  await expect(legacy.locator('[data-stat=enemiesKilled] dd')).toHaveText('Unavailable');
  await expect(legacy.locator('[data-stat=movesTaken] dd')).toHaveText('Unavailable');
  await expect(legacy.locator('[data-stat=activeMs] dd')).toHaveText('Unavailable');
  const timePartial=recent.getByRole('listitem').nth(2);await expect(timePartial).toContainText('Active playtime is tracked since upgrade.');
  await expect(timePartial).not.toContainText('Kills and moves are tracked');await expect(timePartial.locator('[data-stat=enemiesKilled] dd')).toHaveText('5');
  await expect(dialog).toContainText('Historical best coverage is limited');
  await page.screenshot({path:info.outputPath('records-recent.png'),fullPage:true});
  const bests=dialog.locator('.run-personal-bests > summary');
  if (isMobile) await bests.tap();
  else {
    await dialog.getByRole('button', {name:'Close', exact:true}).focus();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('tab', {name:'Local'})).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog.getByText('Bestiary · Practice battles', {exact:true})).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(bests).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await expect(dialog.getByRole('heading',{name:'Three-encounter run',exact:true,level:3})).toBeVisible();
  const winner=dialog.locator('[data-best=run-enemiesKilled]');await expect(winner.locator('summary')).toHaveText('Most enemies killed: 900');
  if(isMobile)await winner.locator('summary').tap();else{await page.keyboard.press('Tab');await expect(winner.locator('summary')).toBeFocused();await page.keyboard.press('Enter');}
  // A real storage event must preserve both disclosure state and the keyboard position.
   const other=await context.newPage();await other.goto('./');
   await other.evaluate(({key,text})=>localStorage.setItem(key,' '+text),{key:RUN_RECORD_KEYS.primary,text:encoded});
   await expect.poll(()=>page.evaluate(key=>localStorage.getItem(key),RUN_RECORD_KEYS.primary)).toBe(' '+encoded);
   await expect(dialog.locator('.run-personal-bests')).toHaveAttribute('open','');
   await expect(winner).toHaveAttribute('open','');
   if(!isMobile)await expect(winner.locator('summary')).toBeFocused();
   await other.close();
   await expect(winner).toContainText(oldId);await expect(winner.locator('[data-stat]')).toHaveCount(5);
  await expect(winner.getByRole('heading',{name:'Three-encounter run · Victory',level:4})).toBeVisible();
  await expect(winner.locator('[data-stat=activeMs] dd')).toHaveText('1h 1m 1s');
  await expect(dialog.locator('[data-best=run-activeMs] > summary')).toHaveText('Longest active playtime: 1h 1m 1s');
  const bounds=await dialog.evaluate(node=>({width:node.clientWidth,scroll:node.scrollWidth}));expect(bounds.scroll).toBeLessThanOrEqual(bounds.width+1);
  await winner.locator('[data-stat=activeMs]').scrollIntoViewIfNeeded();
  await expect(winner.locator('[data-stat=activeMs] dd')).toBeInViewport();
  await page.screenshot({path:info.outputPath('records-retained-best.png'),fullPage:true});
  expect(await page.evaluate(key=>localStorage.getItem(key),RUN_RECORD_KEYS.primary)).toBe(' '+encoded);
  if(isMobile)await dialog.getByRole('button',{name:'Close',exact:true}).tap();else await page.keyboard.press('Escape');
  if(!isMobile)await expect(invoker).toBeFocused();else await expect(invoker).toBeVisible();
  if(isMobile)await invoker.tap();else await invoker.click();
  await dialog.getByRole('button',{name:'Reset records',exact:true}).click();
  await dialog.getByRole('button',{name:'Confirm reset records',exact:true}).click();
  await expect(dialog.locator('.run-personal-bests')).toHaveCount(0);await expect(dialog.getByRole('status')).toContainText('No finished journeys recorded yet.');
  const cleared=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),RUN_RECORD_KEYS.primary);
  expect(cleared.records).toEqual([]);expect(cleared.bests).toEqual({run:{},dungeon:{}});
});

test('guest starts a dungeon with only the static game origin available', async ({ page, baseURL, isMobile }) => {
  const localOrigin = new URL(baseURL!).origin;
  const unavailable: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === localOrigin && !url.pathname.startsWith('/leaderboard/')) return route.continue();
    unavailable.push(url.origin + url.pathname);
    return route.abort('internetdisconnected');
  });
  await page.goto('./');
  await expect(page.getByRole('navigation', { name: 'Main menu' })).toBeVisible();
  const newGame = page.getByRole('button', { name: 'New Game', exact: true });
  if (isMobile) await newGame.tap(); else await newGame.click();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  expect(unavailable).toEqual([]);
});

test('main menu: title music is on demand, recoverable and shares the music preference', async ({page,isMobile}) => {
 const activate = (control: Locator) => isMobile ? control.tap() : control.press('Space');
 const requests: string[] = [];
 page.on('request', r => { if (r.url().includes('/audio/')) requests.push(new URL(r.url()).pathname); });
 // WebKit's native player can bypass request interception. Refuse only the
 // first play, then exercise native decoding and playback on retry.
 await page.addInitScript(() => {
   const play = HTMLMediaElement.prototype.play;
   HTMLMediaElement.prototype.play = function () {
     if (!this.src.endsWith('/audio/themes/menu.mp3')) return play.call(this);
     HTMLMediaElement.prototype.play = play;
     return Promise.reject(new DOMException('blocked','NotAllowedError'));
   };
 });
 await page.goto('./');
 const play = page.getByRole('button',{name:'Play music',exact:true});
 const status = page.locator('#menu-music-status');
 await expect(play).toBeInViewport();
 expect(requests).toEqual([]);
 await activate(play);
 await expect(status).toHaveText('Music blocked by browser');
 await activate(page.getByRole('button',{name:'Retry music'}));
 await expect(status).toHaveText('Music playing');
 const voice = page.locator('#main-menu audio');
 await expect(voice).toHaveJSProperty('loop',true);
 await expect.poll(() => voice.evaluate(node => (node as HTMLAudioElement).currentTime)).toBeGreaterThan(.1);
 const current = await voice.evaluate(node => new URL((node as HTMLAudioElement).currentSrc).pathname);
 expect([...new Set([current,...requests])]).toEqual(['/audio/themes/menu.mp3']);
 const mute = page.getByRole('button',{name:'Mute music'});
 if (!isMobile) await expect(mute).toBeFocused();
 await activate(page.getByRole('button',{name:'Settings',exact:true}));
 const choice = page.getByRole('checkbox',{name:'Music',exact:true});
 await activate(choice);
 await expect(voice).toHaveCount(0);
 await expect(page.getByRole('checkbox',{name:'Battle sound effects'})).toBeChecked();
 await activate(choice);
 await expect(status).toHaveText('Music playing');
 await activate(page.getByRole('button',{name:'Close',exact:true}));
 await activate(mute);
 await expect(voice).toHaveCount(0);
 await page.reload();
 await expect(page.getByRole('button',{name:'Enable music'})).toBeVisible();
 await activate(page.getByRole('button',{name:'New Game',exact:true}));
 await expect(page.locator('#dungeon-music-status')).toHaveText('Music off');
 await expect(page.locator('audio')).toHaveCount(0);
});

test('main menu: independent audio choices persist without loading music before interaction', async ({page,isMobile}) => {
 const settings = page.getByRole('button',{name:'Settings',exact:true});
 const music = page.getByRole('checkbox',{name:'Music',exact:true});
 const sfx = page.getByRole('checkbox',{name:'Battle sound effects'});
 const activate = async (control:Locator) => {
   if (isMobile) await control.tap();
   else { await control.focus(); await page.keyboard.press('Space'); }
 };
 const requests:string[]=[];
 page.on('request',r=>{ if(r.url().includes('/audio/'))requests.push(r.url()); });
 await page.goto('./');
 await activate(settings);
 await expect(music).toBeChecked();
 await expect(sfx).toBeChecked();
 await activate(sfx);
 await page.reload();
 await activate(settings);
 await expect(music).toBeChecked();
 await expect(sfx).not.toBeChecked();
 await activate(sfx);
 await expect(sfx).toBeChecked();
 await activate(page.getByRole('button',{name:'Close',exact:true}));
 if (!isMobile) await expect(settings).toBeFocused();
 await activate(page.getByRole('button',{name:'New Game',exact:true}));
 const status = page.locator('#dungeon-music-status');
 await expect(status).toHaveText('Interact to start music');
 expect(requests).toEqual([]);
 await activate(page.getByRole('button',{name:'Play music',exact:true}));
 await expect(status).toHaveText('Music playing');
 const voice = page.locator('#dungeon-screen audio');
 await expect(voice).toHaveJSProperty('paused',false);
 const src = await voice.getAttribute('src');
 await expect(voice).toHaveJSProperty('loop',true);
 // Native WebKit playback can bypass request events. Include the actual media
 // source and reject additional track URLs, allowing repeated byte ranges.
 const current = await voice.evaluate(node => (node as HTMLAudioElement).currentSrc);
 expect([...new Set([current, ...requests])]).toEqual([new URL(src!, page.url()).href]);
 expect(await voice.evaluate(node => (node as HTMLAudioElement).duration)).toBeGreaterThan(55);
 await activate(page.locator('#dungeon-recovery'));
 await expect(page.getByRole('dialog')).toBeVisible();
 await expect(voice).toHaveJSProperty('paused',true);
 await activate(page.locator('#dungeon-close-recovery'));
 await expect(status).toHaveText('Music playing');
 await page.reload();
 await expect(voice).toHaveCount(0);
 await activate(page.getByRole('button',{name:'Play music',exact:true}));
 await expect(status).toHaveText('Music playing');
 await expect(voice).toHaveAttribute('src',src!);
 await activate(page.getByRole('button',{name:'Mute music',exact:true}));
 await expect(voice).toHaveCount(0);
 await page.getByRole('link',{name:'Main menu',exact:true}).click();
 await activate(settings);
 await expect(music).not.toBeChecked();
 await expect(sfx).toBeChecked();
});

test('main menu: Bestiary practice returns to the discovered formation without touching saves or records', async ({page,isMobile}, info) => {
  test.setTimeout(90_000);
  const activate = (target: Locator) => isMobile ? target.tap() : target.press('Enter');
  const game = page.locator('#game');
  const records = page.getByRole('button', { name: 'Hall of Records', exact: true });
  const summary = page.getByText('Bestiary · Practice battles', { exact: true });
  const fight = page.getByRole('link', { name: /Practice: Hobgoblin Formation.*Hobgoblin Warrior, Hobgoblin Warrior/ });
  const back = page.getByRole('link', { name: 'Back to Bestiary' });
  const stored = () => page.evaluate(() => ({...localStorage}));
  await page.goto('./?practice=hobgoblin_formation_v1');
  await expect(page.getByRole('alert')).toContainText('Practice unavailable');
  await expect(page.locator('canvas')).toHaveCount(0);
  await activate(back);
  await expect(page.getByText(/Meet opponents in a dungeon/)).toBeVisible();
  const fixture = hobgoblinDungeonBoundary();
  await openSavedDungeon(page, fixture.entry);
  await expect(game).toHaveAttribute('data-phase', 'player');
  await activate(page.getByRole('link', { name: 'Main menu', exact: true }));
  await expect(records).toBeVisible();
  await page.evaluate(values => { for (const [key,value] of Object.entries(values)) localStorage.setItem(key, value); }, {
    [RUN_STORAGE_KEYS.primary]: menuFixture('run'),
    [BATTLE_STORAGE_KEYS.primary]: menuFixture('battle'),
    [RUN_RECORD_KEYS.primary]: encodeRunRecords(emptyRunRecords())!,
    'tactics-guru:account:offline:/:test:session:ranked:v1:observer:example': 'unrelated journal',
    'tactics-guru:combat-pace': '{"version":1,"pace":"fast"}',
  });
  const before = await stored();
  await activate(records);
  await activate(summary);
  await expect(page.getByRole('link', { name: /^Practice:/ })).toHaveCount(1);
  await expect(fight).toBeVisible();
  await page.screenshot({path:info.outputPath('bestiary.png')});
  await activate(fight);
  await expect(game).toHaveAttribute('data-phase', 'player');
  await expect(page.locator('#battle-weather')).toHaveCount(1);
  const first = (await readSession(page)).state;
  expect(first.units.filter(unit=>unit.side==='enemy').map(unit=>unit.defId)).toEqual(['hobgoblin_warrior','hobgoblin_warrior']);
  await page.screenshot({path:info.outputPath('practice.png')});
  await activate(page.locator('#battle-overflow > summary'));
  await expect(page.locator('#battle-music-status')).toHaveText('Music playing');
  await expect(page.locator('#battle-controls audio')).toHaveAttribute('src','/audio/themes/woodland-crossing.mp3');
  await activate(page.locator('#battle-overflow > summary'));
  await endTurn(page, selector => activate(page.locator(selector)));
  await expect.poll(async () => (await readSession(page)).state.commandCount).toBeGreaterThan(first.commandCount);
  await page.reload();
  await expect(game).toHaveAttribute('data-phase', 'player');
  expect((await readSession(page)).state).toEqual(first);
  await expect(page.locator('#battle-weather')).toHaveCount(1);
  expect(await stored()).toEqual(before);
  await activate(back);
  await expect(fight).toBeFocused();
  expect(await stored()).toEqual(before);
  if (!isMobile) {
    await activate(fight);
    await expect(game).toHaveAttribute('data-phase', 'player');
    for (let turn = 0; turn < 100; turn++) {
      await expect(game).toHaveAttribute('data-phase', /^(player|ended)$/);
      if ((await readSession(page)).phase === 'ended') break;
      await endTurn(page, selector => activate(page.locator(selector)));
    }
    await activate(page.getByRole('button', {name:'Back to Bestiary'}));
    await expect(fight).toBeFocused();
    expect(await stored()).toEqual(before);
  }
});
