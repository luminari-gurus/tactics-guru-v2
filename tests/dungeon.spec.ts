import { HEAL_GOBLIN_CAST_LIMIT } from '../src/domain/constants';
import { CURRENT_DUNGEON_ENCOUNTER_POLICY, dungeonBiome } from '../src/domain/dungeonEncounters';
import { dungeonContent } from '../src/content/dungeon';
import { classGearCatalog } from '../src/content/items';
import { DUNGEON_OUTCOME_TIMEOUT_MS, openDungeonWithStorage, openSavedDungeon, walkDungeon, confirmDungeonContact, acceptedDungeonSnapshot, settledDungeonSnapshot, expectSameProgress, reenterDungeonStair, expectDungeonResumed, openDungeonInventory, collectDungeonEncounterLoot } from './helpers/dungeonTraversal';
import { atEncounter, atStairApproach, checkedDungeon, dungeonContactApproach, dungeonDefeatBoundary, dungeonGroundVictoryBoundary, hobgoblinDungeonBoundary, stagedMageAbility, snaredDefeatBoundary } from './helpers/dungeonFixtures';
import { expect, railTest as test, test as dungeonTest, type Page } from './helpers/dungeonEntropy';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import { dungeonCapacityFixture, dungeonVictoryBoundary } from './helpers/dungeonFixtures';
import { dungeonBattle, startDungeonBattle, acceptDungeonBattle, dungeonBoundary, dungeonItem, freshDungeon, freshLocalDungeon, type DungeonState } from '../src/domain/dungeon';
import { progressHero } from '../src/domain/progression';
import { decodeDungeon, encodeDungeon } from '../src/domain/dungeonSaveEnvelope';
import { BATTLE_STORAGE_KEYS } from '../src/persistence/battleStorage';
import { RUN_STORAGE_KEYS } from '../src/persistence/runStorage';
import { DUNGEON_KEYS } from '../src/persistence/dungeonStorage';
import { RUN_RECORD_KEYS } from '../src/persistence/runRecordsStorage';
import { COMBAT_CONTROLS_KEY } from '../src/ui/combatControls';
import { COMBAT_PACE_KEY } from '../src/ui/combatPacePreference';
import { AUTO_COLLECT_LOOT_KEY } from '../src/ui/autoCollectLootPreference';
import { DUNGEON_STARTING_LAYOUT_KEY } from '../src/ui/dungeonStartingLayoutPreference';
import { ROUTINE_CUTSCENES_KEY } from '../src/ui/cutscenePreference';
import { endTurn, battleTool, downloadCombatLog, readSession,playCommand,playUndo,checkActivePlaytime,checkBackgroundPlaytime } from './helpers/battlePolicy';
import { playerDecision, fighterDecision } from './helpers/playerPolicy';
import { journeyPreparation, shamanJourney } from './helpers/dungeonFixtures';
import { dispatch } from '../src/domain/turns';
import { previewAttack } from '../src/domain/combat';
import { previewMovement } from '../src/domain/grid';
import type { BattleEvent, BattleState, Command } from '../src/domain/types';
import { poiCell } from '../src/domain/exploration';
import { movementBlockSource } from '../src/domain/effects';
import { expectDungeonMovementVisible } from './helpers/dungeonLayout';
import { BattleSession } from '../src/app/BattleSession';
import { CANOPY_ART, stackedLayerAlpha } from '../src/geometry/canopy';
import { tileFaces, type Tile } from '../src/geometry/iso';
import { expectLivingUnitsDrawn } from './helpers/spriteWitness';

const fixedSeedTest = test.extend({ pinDungeonSeed: 28 });
// Fresh saved runs avoid the initial dormant seed. Seed 22 clears generated Wetlands with the Fighter policy.
const savedWetlandsSeed = 22;
const savedWetlandsTest = test.extend({ pinDungeonSeed: savedWetlandsSeed - 1 });
// Safe placement changes encounter order. This Wetlands seed lets the existing
// Fighter policy clear all three required encounters in order.
const savedFirstFloorSeed = 44;
const savedFirstFloorTest = test.extend({ pinDungeonSeed: savedFirstFloorSeed - 1 });
async function snapshot(page:Page):Promise<DungeonState>{return JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!);}
const boardReport=async(page:Page)=>JSON.parse((await page.locator('#game').getAttribute('data-battle-report'))!);

// Real floor-one encounters cover the current regional catalog. Keep the
// geometry checks on desktop, where the full wheel range is available.
for (const [seed, region] of [
  [0,'graveyard'], [1,'underdeep-caverns'], [2,'quarry'], [5,'grassland'], [8,'storm-coast'],
  [10,'wetlands'], [16,'shattered-citadel'], [18,'desert'], [21,'winter-tundra'],
  [25,'ember-wastes'], [28,'forest'],
] as const) test(`Regional horizon · ${region}`, { tag:'@desktop-keyboard' }, async ({ page }, info) => {
  const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('horizon',seed,CURRENT_DUNGEON_ENCOUNTER_POLICY),0)));
  expect(entry.battlefield).toMatchObject({kind:'generated', biome:region});
  const painting = region === 'forest' ? 'valley' : region;
  const loaded = page.waitForResponse(r => r.ok() && r.url().includes('/' + painting + '-') && r.url().endsWith('.webp'));
  await openSavedDungeon(page,entry);
  await loaded;
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const initial = await boardReport(page);
  const weather = page.locator('#battle-weather');
  await expect(weather).toHaveAttribute('aria-pressed','true');
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect(weather).toBeDisabled();
  await expect(weather).toHaveAttribute('aria-pressed','false');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await expect(weather).toBeEnabled();
  expect(initial.surfaceCornerError).toBeLessThan(.01);
  expect(await page.evaluate(() => performance.getEntriesByType('resource').some(r => /\/arch(-[\w-]+)?\.webp/.test(r.name)))).toBe(false);
  // Optional decodes arrive independently. Retain one screenshot at fit
  // after the board has had a rendering turn for each requested layer.
  await page.evaluate(async () => {
    for (let frame=0; frame<8; frame++) await new Promise(requestAnimationFrame);
  });
  await page.screenshot({path:info.outputPath(region + '.png')});
  const {x,y,width,height} = initial.region;
  await page.mouse.move(x + width/2,y + height/2);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0,-100);
  await expect.poll(async () => (await boardReport(page)).transform.scale / initial.transform.scale).toBeCloseTo(4);
  const zoomed = await boardReport(page);
  expect(zoomed.tiles).toEqual(initial.tiles);
  expect(zoomed.reachable).toEqual(initial.reachable);
  expect(zoomed.commandCount).toEqual(initial.commandCount);
  expect(zoomed.surfaceCornerError).toBeLessThan(.01);
});

test('Sky Below keeps a raised destination playable across zoom and lost artwork', async ({page, hasTouch}) => {
  const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('forest-elite-visibility',41),1)));
  expect(entry.activeBattle?.mapId).toBe('map:forest_ruins');
  const art = /\/(valley|arch|pine|ground)(-[\w-]+)?\.webp/;
  const requests = new Set<string>();
  page.on('request', r => { if (art.test(r.url())) requests.add(r.url()); });
  const game = page.locator('#game');
  await openSavedDungeon(page, entry);
  await expect(game).toHaveAttribute('data-phase','player');
  const original = await boardReport(page);
  await expect(page.locator('#battle-board-caption')).toContainText('Corners');
  await expect.poll(() => requests.size).toBe(4);
  await page.goto('./?game=dungeon&sky=still'); // A retired bookmark cannot opt out of motion.
  await expect(game).toHaveAttribute('data-phase','player');
  await expect(page.locator('#battle-weather')).toHaveAttribute('aria-pressed','true');
  const resumed = await boardReport(page);
  expect(resumed.tiles).toEqual(original.tiles);
  expect(resumed.activeId).toBe(original.activeId);
  expect(resumed.reachable).toEqual(original.reachable);
  expect(resumed.surfaceCornerError).toBeLessThan(.01);
  const destination = {x:3, y:8, elevation:1};
  const clickDestination = async () => {
    const {transform:t} = await boardReport(page);
    const x = t.x - 200 * t.scale, y = t.y + 196 * t.scale;
    if (hasTouch) await page.touchscreen.tap(x,y);
    else await page.mouse.click(x,y);
    await expect.poll(async () => (await boardReport(page)).selected).toEqual(destination);
    await expect(page.locator('#battle-review')).toBeEnabled();
  };
  if (!hasTouch) {
    await page.mouse.move(resumed.transform.x,resumed.transform.y);
    await page.mouse.wheel(0,-90);
    await expect.poll(async () => (await boardReport(page)).transform.scale).toBeGreaterThan(resumed.transform.scale);
  }
  await clickDestination();
  await page.locator('#battle-cancel').click();
  await page.route(art, route => route.abort());
  await page.reload();
  await expect(game).toHaveAttribute('data-phase','player');
  await clickDestination();
  await page.locator('#battle-review').click();
  await expect.poll(async () => (await boardReport(page)).commandCount).toBe(original.commandCount+1);
  await expect(game).toHaveAttribute('data-phase','player');
  const moved = (await boardReport(page)).units.find((u:{id:number}) => u.id === resumed.activeId);
  expect(moved.tile).toEqual(destination);
  expect(moved.anchorError).toBeLessThan(.01);
});

test('Sky Below weather can be stilled independently and honours live reduced motion', async ({page}) => {
  await page.emulateMedia({reducedMotion:'no-preference'});
  const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('forest-elite-visibility',41),1)));
  await openSavedDungeon(page,entry);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const control = page.locator('#battle-weather');
  await page.locator('#battle-overflow > summary').click();
  await expect(control).toHaveAttribute('aria-pressed','true');
  await control.click();
  await expect(control).toHaveAttribute('aria-pressed','false');
  await control.click();
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect(control).toBeDisabled();
  await expect(control).toHaveAttribute('aria-pressed','false');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await expect(control).toBeEnabled();
  await expect(control).toHaveAttribute('aria-pressed','true');
  expect((await boardReport(page)).commandCount).toBe(0);
});

test('Sky Below previews High Shot, withdraws and moves before a legal attack', async ({page,hasTouch}) => {
  const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('forest-elite-visibility',41),1)));
  await openSavedDungeon(page,entry);
  const game = page.locator('#game');
  await expect(game).toHaveAttribute('data-phase','player');
  const picker = page.locator('#battle-target');
  const confirm = page.locator('#battle-review');
  const shot = page.locator('.battle-actions [data-action="ability:high_shot"]');
  const press = (control: Locator) => hasTouch ? control.tap() : control.press('Enter');
  await expect(page.locator('#battle-board-caption')).toContainText('Ticks');
  await press(shot);
  await expect(page.locator('#battle-board-caption')).toContainText('unavailable');
  await picker.selectOption('8,5');
  await expect(confirm).toBeDisabled();
  await expect(page.locator('#battle-preview')).toContainText(/range/i);
  await press(page.locator('#battle-cancel'));
  expect((await boardReport(page)).targets).toEqual([]);
  expect((await boardReport(page)).commandCount).toBe(0);
  await press(page.locator('#battle-move'));
  await picker.selectOption('5,7');
  await press(confirm);
  await expect.poll(async () => (await boardReport(page)).commandCount).toBe(1);
  await expect(game).toHaveAttribute('data-phase','player');
  await press(shot);
  await picker.selectOption('8,5');
  await expect(page.locator('#battle-preview')).toContainText(/Hit .*%/);
  await expect(confirm).toBeEnabled();
  const ranger = async () => (await boardReport(page)).units.find((u:{unitId:string}) => u.unitId === 'ranger');
  const idle = await ranger();
  await press(confirm);
  await expect.poll(async () => (await boardReport(page)).commandCount).toBeGreaterThanOrEqual(2);
  await expect(game).toHaveAttribute('data-phase','player');
  expect(await ranger()).toMatchObject({assetId:idle.assetId, tile:idle.tile, origin:idle.origin, display:idle.display});
  expect((await ranger()).anchorError).toBeLessThan(.01);
});

dungeonTest('Sky Below lets the player inspect and dismiss a radial order', async ({page,hasTouch}) => {
  await page.addInitScript(key => localStorage.setItem(key,'radial'), COMBAT_CONTROLS_KEY);
  const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('forest-elite-visibility',41),1)));
  await openSavedDungeon(page,entry);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const {transform:t} = await boardReport(page);
  const x = t.x - 200*t.scale, y = t.y + 196*t.scale;
  if (hasTouch) await page.touchscreen.tap(x,y);
  else await page.mouse.click(x,y);
  const hub = page.locator('#battle-radial-hub');
  await expect(hub).toBeVisible();
  if (hasTouch) {
    await page.setViewportSize({width:640,height:240});
    // Rotation cancels an open menu. Re-open it against the new projection.
    await expect(hub).toBeHidden();
    await expect.poll(async () => (await boardReport(page)).viewport.width).toBe(640);
    const {transform:short} = await boardReport(page);
    await page.touchscreen.tap(short.x - 200*short.scale, short.y + 196*short.scale);
    await expect(page.locator('#battle-radial-plan')).toBeInViewport();
    for (const button of await page.locator('#battle-radial button:visible').all()) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(240);
    }
  }
  if (hasTouch) await hub.tap();
  else await page.keyboard.press('Escape');
  await expect(hub).toBeHidden();
  expect((await boardReport(page)).commandCount).toBe(0);
});
/** Observe the actual winning boundary before the natural timer, without holding or replacing it. */
async function observeDungeonReturn(page:Page) {
 await page.evaluate(()=>{
  const game=document.querySelector('#game')!;
  const evidence=window as unknown as {issue408Return:DungeonState|null};evidence.issue408Return=null;
  const observer=new MutationObserver(()=>{
   const state=JSON.parse(game.getAttribute('data-dungeon-snapshot')!) as DungeonState;
   if(state.phase==='battle')return;
   evidence.issue408Return=state;observer.disconnect();
  });
  observer.observe(game,{attributes:true,attributeFilter:['data-dungeon-snapshot']});
 });
}
async function checkSnares(page:Page, fitted=false) {
 const state=(await readSession(page)).state,r=await boardReport(page);
 for(const unit of state.units) {
  const rendered=r.units.find((u:any)=>u.id===unit.id),badge=rendered.snare;
  expect(badge.visible).toBe(unit.movementBlock?.abilityId==='ability:frost_snare'&&!!movementBlockSource(unit,state.units));
  expect(badge.interactive).toBe(false);
  if(!badge.visible)continue;
  expect(badge.width).toBeGreaterThanOrEqual(11.99);
  expect(badge.depth).toBeGreaterThan(rendered.depth);expect(badge.depth).toBeLessThan(10000);
  expect(badge.screen.y+badge.height/2).toBeLessThan(rendered.health.screen.y-4);
  expect(badge.screen.x).toBeCloseTo(r.transform.x+badge.position.x*r.transform.scale,4);
  expect(badge.screen.y).toBeCloseTo(r.transform.y+badge.position.y*r.transform.scale,4);
  if(fitted) {
   expect(badge.screen.x-badge.width/2).toBeGreaterThanOrEqual(r.region.x);
   expect(badge.screen.y-badge.height/2).toBeGreaterThanOrEqual(r.region.y);
   expect(badge.screen.x+badge.width/2).toBeLessThanOrEqual(r.region.x+r.region.width);
   expect(badge.screen.y+badge.height/2).toBeLessThanOrEqual(r.region.y+r.region.height);
  }
 }
}

test('dungeon statistics: active exploration excludes recovery, visibility, blur and menu sessions',async({page},info)=>{
 test.setTimeout(90000);await page.goto('./');await page.getByRole('button',{name:'New Game',exact:true}).click();
 await expect(page.locator('#dungeon-map')).toBeVisible();
 await page.getByRole('button',{name:'Save recovery',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Dungeon save recovery',exact:true})).toBeVisible();
 const clock=await checkActivePlaytime(page,DUNGEON_KEYS.primary,'#dungeon-close-recovery');
 await page.getByRole('link',{name:'Main menu',exact:true}).last().click({force:true});
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeVisible();
 const saved=await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary);
 await page.clock.fastForward(60000);expect(await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary)).toBe(saved);
 await page.clock.resume();await page.getByRole('button',{name:'Continue',exact:true}).click();
 await expect(page.locator('#dungeon-map')).toBeVisible();expect((await snapshot(page)).stats?.activeMs).toBe(clock.activeMs);
 await info.attach('active-playtime',{body:JSON.stringify({...clock,visibility:'synthetic hidden/blur; fake browser clock',navigation:'actual menu departure and Continue'}),contentType:'application/json'});
});

test('dungeon statistics: actual background tab pauses active exploration time',async({page},info)=>{
 test.setTimeout(60000);await page.goto('./');await page.getByRole('button',{name:'New Game',exact:true}).click();
 await expect(page.locator('#dungeon-map')).toBeVisible();
 const evidence=await checkBackgroundPlaytime(page,DUNGEON_KEYS.primary);
 await info.attach('actual-background-playtime',{body:JSON.stringify(evidence),contentType:'application/json'});
});
async function historyRows(page:Page){return page.evaluate(keys=>{
 const text=localStorage.getItem(keys.primary);return text?JSON.parse(text).records:[];
},RUN_RECORD_KEYS);}

// UI witnesses straddle the Frost Snare gate; exact XP/HP/caster projections and
// forged save rejection live in dungeonProgressionBoundary.test.ts.
for(const [xp,level] of [[0,1],[180,3]])test(`menu dungeon restores Mage XP ${xp}, caster level and exact active boundary`,async({page})=>{
 // Explicit boundary fixture; earned progression is covered by the extended journeys.
 const fresh=freshDungeon(`menu-caster-${xp}`,190,undefined,true);
 const progressed={...fresh,party:fresh.party.map(hero=>progressHero(hero.heroId,xp,1,dungeonContent.catalog))};
 const started=startDungeonBattle(atEncounter(progressed));if(!started.ok)throw Error(started.reason);
 const battle=started.state.activeBattle!,mage=battle.units.find(unit=>unit.defId==='mage')!;
 const boundary={...started.state,activeBattle:{...battle,activeIndex:battle.initiative.indexOf(mage.id)}};
 const encoded=encodeDungeon(boundary);if(!encoded.ok)throw Error(encoded.reason);
 await page.addInitScript(({key,text})=>localStorage.setItem(key,text),{key:DUNGEON_KEYS.primary,text:encoded.text});
 await page.goto('./?game=dungeon');await expectDungeonResumed(page);
 await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 expectSameProgress(await snapshot(page),boundary);
 const resumed=await readSession(page);
 expect(resumed.state).toEqual(boundary.activeBattle);expect(resumed.events).toEqual([]);
 await (await battleTool(page, '#battle-party')).click();
 await expect(page.locator('#battle-dialog-message')).toContainText(`Level ${level}`);
 await page.locator('#inspection-close').click();
 await expect(page.locator('#battle-ability option[value="ability:frost_snare"]')).toHaveCount(level>=3?1:0);
});

test('desktop Rail keeps Frost Snare controls visible and its target picker clickable', async ({page,isMobile}) => {
  test.skip(isMobile, 'Desktop fine-pointer rail geometry');
  await page.setViewportSize({width:1280,height:720});
  const fixture = stagedMageAbility('ability:frost_snare');
  await openSavedDungeon(page,fixture.state);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const target = fixture.state.activeBattle!.units.find(unit=>unit.id===fixture.command.target.unitId)!;
  await page.getByRole('button',{name:'Frost Snare',exact:true}).click();
  await page.locator('#battle-target').selectOption(`${target.cell.x},${target.cell.y}`);

  const preview = page.locator('#battle-preview');
  const confirm = page.getByRole('button',{name:'Confirm action',exact:true});
  const cancel = page.getByRole('button',{name:'Cancel action',exact:true});
  await expect(confirm).toBeEnabled();
  await expect(preview).toContainText('prevents movement');
  await expect(confirm).toBeInViewport({ratio:1});
  await expect(cancel).toBeInViewport({ratio:1});
  await expect(preview).toBeInViewport({ratio:1});
  const previewBounds = (await preview.boundingBox())!;
  const confirmBounds = (await confirm.boundingBox())!;
  expect(previewBounds.y + previewBounds.height).toBeLessThanOrEqual(confirmBounds.y);
  expect(await page.locator('#battle-scroll').evaluate(rail=>rail.scrollTop)).toBe(0);

  const inspect = page.getByRole('button',{name:'Inspect target',exact:true});
  await expect(inspect).toBeInViewport({ratio:1});
  await expect(page.getByRole('button',{name:'Magic Missile',exact:true})).toBeInViewport({ratio:1});
  await expect(page.getByRole('combobox',{name:'Ability',exact:true})).toBeHidden();
  await inspect.press('Enter');
  await expect(page.locator('#battle-dialog-title')).toContainText('Inspection only');
  await page.keyboard.press('Escape');
  await expect(inspect).toBeFocused();
  expect((await readSession(page)).pending).toEqual(fixture.command);

  // The confirmation row stays reachable when this same content exceeds the rail.
  await page.setViewportSize({width:1280,height:660});
  await expect(confirm).toBeInViewport({ratio:1});
  await expect(cancel).toBeInViewport({ratio:1});
  expect(await page.locator('#battle-scroll').evaluate(rail=>rail.scrollTop)).toBe(0);
  await preview.evaluate(element=>element.scrollIntoView({block:'nearest'}));
  const scrolledPreview = (await preview.boundingBox())!;
  const pinnedConfirm = (await confirm.boundingBox())!;
  expect(scrolledPreview.y + scrolledPreview.height).toBeLessThanOrEqual(pinnedConfirm.y);
  await expect(preview).toBeInViewport({ratio:1});
  await cancel.click();
  await expect(page.locator('#battle-move')).toBeFocused();
  expect((await readSession(page)).state).toEqual(fixture.state.activeBattle);

  // At the shortest height the prepared preview must still leave the picker clickable.
  await page.setViewportSize({width:1280,height:580});
  await page.getByRole('button',{name:'Frost Snare',exact:true}).click();
  const picker = page.locator('#battle-target');
  const bounds = (await picker.boundingBox())!;
  const point = {x:bounds.x+40,y:bounds.y+bounds.height-8};
  await picker.selectOption(`${target.cell.x},${target.cell.y}`);
  await expect(confirm).toBeEnabled();

  const hit = await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.id,point);
  expect(hit).toBe('battle-target');
  await page.mouse.click(point.x,point.y);
  await expect(picker).toBeFocused();
  expect((await readSession(page)).state).toEqual(fixture.state.activeBattle);
});

for (const skin of ['rail','radial'] as const) {
  dungeonTest(`desktop ${skin} stacks the turn queue under the acting unit at the top left`, async ({page,isMobile,browserName}) => {
    test.skip(isMobile, 'Desktop fine-pointer layout');
    await page.addInitScript(([key,value]) => localStorage.setItem(key,value), [COMBAT_CONTROLS_KEY,skin] as const);
    await page.setViewportSize({width:1280,height:800});
    const fixture = stagedMageAbility('ability:frost_snare');
    await openSavedDungeon(page,fixture.state);
    await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
    const battle = fixture.state.activeBattle!;
    const actor = page.locator('#battle-actor'), queue = page.locator('#battle-turn-queue');
    const upcoming = queue.locator('li[data-unit-id]:not([aria-current])');

    // The acting unit is number 1 in the card and is not repeated in the list below it.
    await expect(queue.locator('[aria-current=step]')).toBeHidden();
    await expect(page.locator('#battle-actor-name')).toHaveText('Mage');
    const order = battle.initiative.map((_,i) => battle.initiative[(battle.activeIndex+i) % battle.initiative.length])
      .filter(id => battle.units.find(unit => unit.id===id)!.hp>0);
    expect(await upcoming.evaluateAll(items => items.map(item => Number((item as HTMLElement).dataset.unitId)))).toEqual(order.slice(1));

    for (const height of [800,720,580]) {
      await page.setViewportSize({width:1280,height});
      await expect.poll(async () => (await boardReport(page)).viewport.height).toBe(height);
      const field = (await page.locator('#battlefield').boundingBox())!;
      const card = (await actor.boundingBox())!, list = (await queue.boundingBox())!;
      expect(card.x - field.x).toBeLessThan(20);
      expect(list.x - field.x).toBeLessThan(20);
      expect(list.y).toBeGreaterThanOrEqual(card.y + card.height);
      const tops = await upcoming.evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
      expect(tops).toEqual([...tops].sort((a,b) => a-b));

      // Neither piece hides a tile at the default fit.
      const {tiles,transform} = await boardReport(page);
      const covers = (box: typeof card, p: {x:number;y:number}) =>
        p.x>box.x && p.x<box.x+box.width && p.y>box.y && p.y<box.y+box.height;
      const covered = (tiles as Tile[]).filter(tile => tileFaces(tile).top.some(point => {
        const p = {x:transform.x+point.x*transform.scale,y:transform.y+point.y*transform.scale};
        return covers(card,p) || covers(list,p);
      }));
      expect(covered, `${skin} at 1280x${height}`).toEqual([]);
    }

    // The card holds its height, and so the queue its place, while an action resolves.
    const settled = (await actor.boundingBox())!.height;
    const cardWith = (active: string, budgets: string, resolving: boolean) => actor.evaluate((node,[turn,left,busy]) => {
      const texts = ['#battle-active','#battle-budgets'].map(id => node.querySelector(id)!), before = texts.map(text => text.textContent);
      texts[0].textContent = turn; texts[1].textContent = left; node.toggleAttribute('data-long-turn',busy);
      const {height} = node.getBoundingClientRect();
      texts.forEach((text,i) => { text.textContent = before[i]; }); node.removeAttribute('data-long-turn');
      return height;
    }, [active,budgets,resolving] as const);
    expect(await cardWith('Round 10 · Resolving action (Animating)','Move locked / Action locked',true)).toBe(settled);
    expect(await cardWith('Round 10 · Enemy turn','Move spent / Action ready',false)).toBe(settled);

    // The pointer reaches the board through the card.
    const glass = (await actor.boundingBox())!;
    await page.mouse.move(glass.x+200,glass.y+glass.height/2);
    const scale = async () => (await boardReport(page)).transform.scale;
    const fitted = await scale();
    await page.mouse.wheel(0,-300);
    await expect.poll(scale).toBeGreaterThan(fitted);

    // Long status text scrolls inside the card without pushing the budgets away.
    await page.locator('#battle-status').evaluate(node => { node.textContent = 'Taunted by Fighter #1 (only offensive target) · '.repeat(8); });
    expect((await actor.boundingBox())!.height).toBeLessThanOrEqual(190);
    expect(await actor.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    await expect(page.locator('#battle-budgets')).toBeInViewport({ratio:1});

    // Names open on hover and on keyboard focus.
    const name = upcoming.first().locator('strong');
    const width = () => name.evaluate(node => node.parentElement!.getBoundingClientRect().width);
    expect(await width()).toBeLessThanOrEqual(1);
    await upcoming.first().hover();
    expect(await width()).toBeGreaterThan(40);
    await page.mouse.move(1000,300);
    expect(await width()).toBeLessThanOrEqual(1);
    // A mouse click leaves no names open over the board.
    await upcoming.first().click();
    await page.mouse.move(1000,300);
    expect(await width()).toBeLessThanOrEqual(1);

    // Tab follows the visual order, from the card to the queue, with a light ring on the dark field for each.
    // Safari's default reaches these only with Option+Tab.
    const tab = browserName==='webkit' ? 'Alt+Tab' : 'Tab';
    await actor.focus();
    for (const part of [actor,queue]) {
      expect(await part.evaluate(node => getComputedStyle(node).getPropertyValue('--focus').trim())).toBe('#f5efdf');
    }
    await page.keyboard.press(tab);
    await expect(queue).toBeFocused();
    expect(await width()).toBeGreaterThan(40);

    // A queue taller than its space scrolls by keyboard and leaves the page alone.
    await page.locator('#battle-overview').evaluate(node => { node.style.maxHeight='300px'; });
    await expect.poll(() => queue.evaluate(node => node.scrollHeight-node.clientHeight)).toBeGreaterThan(0);
    await queue.press('End');
    await expect(queue.locator('li').last()).toBeInViewport({ratio:.9});
    expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
    await queue.press('Home');
    expect(await queue.evaluate(node => node.scrollTop)).toBe(0);
    expect((await readSession(page)).state).toEqual(battle);
  });
}

dungeonTest('reduced transparency never leaves clickable tiles hidden behind the solid Radial card', async ({page,isMobile,browserName}) => {
  test.skip(isMobile || browserName!=='chromium', 'Only Chromium can emulate reduced transparency; desktop layout');
  await page.addInitScript(key => localStorage.setItem(key,'radial'), COMBAT_CONTROLS_KEY);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-transparency',value:'reduce'}]});
  await openSavedDungeon(page,stagedMageAbility('ability:frost_snare').state);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const actor = page.locator('#battle-actor');
  for (const [width,height] of [[760,501],[800,600],[1000,620],[1039,799],[1280,800]]) {
    await page.setViewportSize({width,height});
    // The board refits after the resize, so wait for a settled answer.
    await expect.poll(async () => {
      const card = (await actor.boundingBox())!, {tiles,transform,viewport} = await boardReport(page);
      if (viewport.width!==width || viewport.height!==height) return -1;
      return (tiles as Tile[]).filter(tile => tileFaces(tile).top.some(point => {
        const x = transform.x+point.x*transform.scale, y = transform.y+point.y*transform.scale;
        return x>card.x && x<card.x+card.width && y>card.y && y<card.y+card.height;
      })).length;
    }, {message:`tiles behind the card at ${width}x${height}`}).toBe(0);
  }
  // Zooming can still bring tiles under the card, so it takes the pointer itself.
  const card = (await actor.boundingBox())!;
  expect(await page.evaluate(([x,y]) => Boolean(document.elementFromPoint(x,y)?.closest('#battle-actor')), [card.x+card.width/2,card.y+card.height/2])).toBe(true);
});

/** A fresh encounter two steps away in which an enemy wins initiative. */
function enemyOpeningContact() {
  for (let seed=1;seed<=60;seed++) for (const slot of [0,1,2]) {
    const contact = dungeonContactApproach(slot,seed);
    const battle = startDungeonBattle(atEncounter(contact.state,slot));
    if (!battle.ok) continue;
    const {units,initiative,activeIndex} = battle.state.activeBattle!;
    if (units.find(unit => unit.id===initiative[activeIndex])!.side==='enemy') return contact;
  }
  throw Error('No enemy-first encounter');
}

for (const reduced of [false,true]) dungeonTest(`desktop card holds its height through an enemy opening turn${reduced?' in the reduced-transparency column':''}`, async ({page,isMobile,browserName}) => {
  test.skip(isMobile || (reduced && browserName!=='chromium'), 'Desktop layout; only Chromium can emulate reduced transparency');
  await page.addInitScript(key => localStorage.setItem(key,'radial'), COMBAT_CONTROLS_KEY);
  if (reduced) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-transparency',value:'reduce'}]});
  }
  await page.setViewportSize(reduced ? {width:800,height:620} : {width:1280,height:800});
  // Record every frame in which the card is shown.
  await page.addInitScript(() => {
    const seen: Record<string,true> = {};
    Object.assign(window,{cardFrames:seen});
    const sample = () => {
      const card = document.querySelector('#battle-actor'), line = document.querySelector('#battle-active');
      const height = card?.getBoundingClientRect().height;
      if (height && line?.textContent && document.fonts.status==='loaded') seen[`${line.textContent}|${document.querySelector('#battle-actor-name')!.textContent}|${height.toFixed(1)}`] = true;
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const {state,approach,target} = enemyOpeningContact();
  await openSavedDungeon(page,state);
  await walkDungeon(page,approach,'keyboard');
  const delta = target-approach;
  await page.locator('#dungeon-map').focus();
  await page.keyboard.press(delta===-1 ? 'a' : delta===1 ? 'd' : delta<0 ? 'w' : 's');
  await confirmDungeonContact(page,false);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player',{timeout:30_000});
  const frames = Object.keys(await page.evaluate(() => (window as unknown as {cardFrames:Record<string,true>}).cardFrames));
  expect(frames.some(frame => frame.startsWith('Round 1 · Enemy opening turn (initiative)|'))).toBe(true);
  expect(frames.some(frame => frame.startsWith('Round 1 · Enemy opening turn (initiative) · Resolving action (Animating)|'))).toBe(true);
  // A long unit name may wrap in the narrow column, so there compare each unit with itself.
  const heights = new Set(frames.map(frame => frame.split('|').slice(reduced ? 1 : 2).join('|')));
  const units = new Set(frames.map(frame => frame.split('|')[1]));
  expect(heights.size, frames.join('\n')).toBe(reduced ? units.size : 1);
});

dungeonTest('desktop Radial keeps budgets visible and preserves aim through Battle tools', async ({page,isMobile}) => {
  test.skip(isMobile, 'Desktop fine-pointer Radial dock');
  await page.addInitScript(key => localStorage.setItem(key,'radial'), COMBAT_CONTROLS_KEY);
  const fixture = stagedMageAbility('ability:frost_snare');
  await openSavedDungeon(page,fixture.state);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  await expect(page.locator('body')).toHaveAttribute('data-combat-skin','radial');
  const budgets = page.locator('#battle-budgets');
  await expect(budgets).toHaveText('Move ready / Action ready');
  for (const height of [580,720]) {
    await page.setViewportSize({width:1280,height});
    for (const id of ['battle-active','battle-actor-name','battle-hp','battle-budgets','battle-next']) {
      await expect(page.locator('#'+id)).toBeInViewport({ratio:1});
    }
    expect(await page.locator('#battle-actor').evaluate(el => el.scrollTop)).toBe(0);
  }

  const {units} = fixture.state.activeBattle!;
  const mage = units.find(u => u.id===fixture.command.unitId)!;
  const target = units.find(u => u.id===fixture.command.target.unitId)!;
  await page.locator('canvas').focus();
  for (const axis of ['x','y'] as const) {
    const delta = target.cell[axis] - mage.cell[axis];
    const key = axis==='x' ? (delta>0?'ArrowRight':'ArrowLeft') : (delta>0?'ArrowDown':'ArrowUp');
    for (let i=0;i<Math.abs(delta);i++) await page.keyboard.press(key);
  }
  await page.keyboard.press('1');
  const spell = page.locator('[data-radial-ability="ability:frost_snare"]');
  await expect(spell).toBeFocused();
  const tools = page.locator('#battle-overflow > summary');
  await tools.press('Enter');
  const log = page.locator('#battle-log-open');
  await log.press('Enter');
  await expect(page.locator('#battle-log')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(log).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tools).toBeFocused();
  await expect(spell).toHaveAttribute('aria-pressed','true');
  expect((await readSession(page)).state).toEqual(fixture.state.activeBattle);
  await spell.press('c');
  await expect(budgets).toHaveText('Move ready / Action spent');
  await expect(budgets).toBeInViewport({ratio:1});
});

test('desktop Rail keeps #battle-scroll anchored when confirming a legal move or attack', async ({page,isMobile,browserName}) => {
  test.skip(isMobile, 'Desktop fine-pointer rail geometry');
  await page.setViewportSize({width:1280,height:800});
  const fixture = stagedMageAbility('ability:frost_snare');
  await openSavedDungeon(page, fixture.state);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');

  const scroll = page.locator('#battle-scroll');
  const expectControlsUnclipped = async (selectors: readonly string[]) => {
    const problems = await scroll.evaluate((rail, list) => {
      const sRect = rail.getBoundingClientRect();
      const issues: string[] = [];
      for (const selector of list) {
        const el = rail.querySelector<HTMLElement>(selector);
        if (!el) { issues.push(`${selector}: missing`); continue; }
        const r = el.getBoundingClientRect();
        if (r.top < sRect.top - 0.5 || r.bottom > sRect.bottom + 0.5) {
          issues.push(`${selector}: clipped (${Math.round(r.top - sRect.top)}..${Math.round(r.bottom - sRect.top)} vs 0..${Math.round(sRect.height)})`);
          continue;
        }
        const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        if (!hit || (hit !== el && !el.contains(hit))) issues.push(`${selector}: occluded`);
      }
      return issues;
    }, selectors);
    expect(problems).toEqual([]);
  };

  // Deliberate scrolling works before confirming, then return to scrollTop=0.
  await scroll.evaluate(rail => { rail.scrollTop = 160; });
  expect(await scroll.evaluate(rail => Math.round(rail.scrollTop))).toBe(160);
  await scroll.evaluate(rail => { rail.scrollTop = 0; });

  // 1. Legal Move confirmed via raw pointer coordinates (no Playwright auto-scroll).
  await page.locator('#battle-move').click();
  await page.locator('#battle-target').selectOption({ index: 1 });
  const confirm = page.locator('#battle-review');
  await expect(confirm).toBeEnabled();
  await expectControlsUnclipped(['#battle-move', '[data-action="basic"]', '#battle-next', '#battle-review']);
  expect(await scroll.evaluate(rail => rail.scrollTop)).toBe(0);

  const confirmBox = (await confirm.boundingBox())!;
  await page.mouse.click(confirmBox.x + confirmBox.width / 2, confirmBox.y + confirmBox.height / 2);
  expect(await scroll.evaluate(rail => rail.scrollTop)).toBe(0);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect(await scroll.evaluate(rail => rail.scrollTop)).toBe(0);
  await expect(scroll).toBeFocused();
  await expectControlsUnclipped(['#battle-move', '[data-action="basic"]', '#battle-next', '#battle-undo']);

  // Undo returns the hero to the staged attack range without jumping scrollTop.
  await page.locator('#battle-undo').click();
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect(await scroll.evaluate(rail => rail.scrollTop)).toBe(0);

  // 2. Legal attack/ability confirmed via keyboard Enter on #battle-review.
  const target = fixture.state.activeBattle!.units.find(unit => unit.id === fixture.command.target.unitId)!;
  await page.getByRole('button', { name: 'Frost Snare', exact: true }).click();
  await page.locator('#battle-target').selectOption(`${target.cell.x},${target.cell.y}`);
  await expect(confirm).toBeEnabled();
  await confirm.evaluate(el => (el as HTMLElement).focus({ preventScroll: true }));
  expect(await scroll.evaluate(rail => rail.scrollTop)).toBe(0);

  await page.keyboard.press('Enter');
  expect(await scroll.evaluate(rail => rail.scrollTop)).toBe(0);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect(await scroll.evaluate(rail => rail.scrollTop)).toBe(0);
  await expect(scroll).toBeFocused();
  await expectControlsUnclipped(['#battle-move', '[data-action="basic"]', '#battle-next']);
  // Keyboard Tab stays inside the battle controls rather than landing near Restart.
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('#battle-controls')))).toBe(true);
  if (browserName === 'chromium') await expect(page.locator('#battle-move')).toBeFocused();

  // Deliberate scrolling still works after confirming.
  await scroll.evaluate(rail => { rail.scrollTop = 120; });
  expect(await scroll.evaluate(rail => Math.round(rail.scrollTop))).toBe(120);
});

test('desktop Rail preserves a nonzero scroll offset through confirmation', async ({page,isMobile}) => {
  test.skip(isMobile, 'Desktop fine-pointer rail geometry');
  await page.setViewportSize({width:1280,height:800});
  const fixture = stagedMageAbility('ability:frost_snare');
  await openSavedDungeon(page, fixture.state);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  const before = await readSession(page);
  await page.locator('#battle-move').click();
  await page.locator('#battle-target').selectOption({index:1});
  const confirm = page.locator('#battle-review');
  await expect(confirm).toBeEnabled();
  await confirm.evaluate(el => (el as HTMLElement).focus({preventScroll:true}));
  const scroll = page.locator('#battle-scroll');
  const offset = await scroll.evaluate(el => {
    el.scrollTop = 48;
    return el.scrollTop;
  });
  expect(offset).toBeGreaterThan(0);
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await scroll.evaluate(el => el.scrollTop)).toBe(offset);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  await expect.poll(async () => (await readSession(page)).state.commandCount).toBe(before.state.commandCount+1);
  expect(await scroll.evaluate(el => el.scrollTop)).toBe(offset);
  await expect(scroll).toBeFocused();
});

test('the selected rail action stays marked in a light high-contrast theme', { tag:'@desktop-keyboard' }, async ({ page, browserName }) => {
 test.skip(browserName !== 'chromium', 'Playwright renders forced colors in Chromium.');
 await page.emulateMedia({ forcedColors:'active', colorScheme:'light' });
 await page.goto('./?game=battle&entry=new');
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 const attack = page.locator('.battle-actions button[data-action=basic]');
 await expect(attack).toHaveAttribute('aria-pressed', 'false');
 await expect(attack).not.toHaveCSS('border-top-style', 'double');
 const {height} = (await attack.boundingBox())!;
 await attack.click();
 await expect(attack).toHaveAttribute('aria-pressed', 'true');
 await expect(attack).toHaveCSS('border-top-style', 'double');
 expect((await attack.boundingBox())!.height).toBeCloseTo(height, 1);
});

test('desktop standalone battle dialog fallback keeps the rail anchored', async ({page,isMobile}) => {
  test.skip(isMobile, 'Desktop fine-pointer rail geometry');
  await page.setViewportSize({width:1280,height:800});
  await page.goto('./battle');
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const invoker = await battleTool(page, '#battle-party');
  await invoker.click();
  const dialog = page.locator('#battle-dialog');
  await expect(dialog).toBeVisible();
  // Simulate an unavailable invoker while the real standalone modal is open.
  // This forces BattleDialogs.close() through the scene-provided fallback.
  await invoker.evaluate(el => el.remove());
  const scroll = page.locator('#battle-scroll');
  const offset = await scroll.evaluate(el => {
    el.scrollTop = 48;
    return el.scrollTop;
  });
  expect(offset).toBeGreaterThan(0);
  const before = await readSession(page);
  await page.locator('#inspection-close').click();
  await expect(dialog).toBeHidden();
  await expect(scroll).toBeFocused();
  expect(await scroll.evaluate(el => el.scrollTop)).toBe(offset);
  expect((await readSession(page)).state).toEqual(before.state);
});

dungeonTest('mobile touch battle controls keep 44px tap targets in Auto Radial and explicit Rail', async ({page,isMobile}) => {
  test.skip(!isMobile, 'Mobile touch battle tap-target geometry');
  const fixture = stagedMageAbility('ability:frost_snare');
  await openSavedDungeon(page,fixture.state);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  await expect(page.locator('body')).toHaveAttribute('data-combat-skin','radial');

  const expectTargetsFit = async (selectors: readonly string[]) => {
    const issues = await page.locator('#battle-scroll').evaluate((scroll, list) => {
      const problems: string[] = [];
      if (scroll.scrollWidth > scroll.clientWidth) problems.push(`battle-scroll horizontal overflow (${scroll.scrollWidth} > ${scroll.clientWidth})`);
      for (const selector of list) {
        const el = scroll.querySelector<HTMLElement>(selector);
        if (!el) { problems.push(`${selector}: missing`); continue; }
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        const box = el.getBoundingClientRect();
        const scrollBox = scroll.getBoundingClientRect();
        if (box.width < 44 || box.height < 44) problems.push(`${selector}: ${box.width.toFixed(1)}x${box.height.toFixed(1)} < 44px`);
        if (box.top < scrollBox.top - 0.5 || box.bottom > scrollBox.bottom + 0.5) problems.push(`${selector}: outside battle-scroll after scrollIntoView`);
        const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2;
        const dx = Math.min(20, box.width / 2 - 1), dy = Math.min(20, box.height / 2 - 1);
        for (const [ox, oy] of [[0, 0], [dx, 0], [-dx, 0], [0, dy], [0, -dy]]) {
          const hit = document.elementFromPoint(cx + ox, cy + oy);
          if (!hit || (hit !== el && !el.contains(hit))) {
            problems.push(`${selector}: occluded at (${ox.toFixed(1)}, ${oy.toFixed(1)})`);
            break;
          }
        }
      }
      return problems;
    }, selectors);
    expect(issues).toEqual([]);
  };

  // Default Auto (Radial): Undo move and Show enemy danger stay top-level;
  // Inspect party, Battle log, and audio controls sit inside the More overflow.
  const overflow = page.locator('#battle-overflow');
  await expect(overflow).not.toHaveAttribute('open', '');
  for (const selector of ['#battle-party', '#battle-log-open', '#battle-sound']) {
    expect(await page.locator(selector).evaluate(el => Boolean(el.closest('#battle-overflow')))).toBe(true);
  }
  await expect(page.getByRole('button', { name: 'End turn', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo move', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show enemy danger', exact: true })).toBeVisible();
  await expectTargetsFit(['#battle-next', '#battle-undo', '#battle-danger', '#battle-overflow > summary', '#battle-shortcuts > summary']);

  await page.locator('#battle-overflow > summary').tap();
  await expect(overflow).toHaveAttribute('open', '');
  await expect(page.getByRole('button', { name: 'Inspect party', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Battle log', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mute effects', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mute music', exact: true })).toBeVisible();
  await expectTargetsFit(['#battle-party', '#battle-log-open', '#battle-sound', '.music-controls button[aria-pressed]']);

  // Switch to explicit Rail through the real preference control.
  await page.locator('[data-combat-controls]').getByText('Rail', { exact: true }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-combat-skin', 'rail');
  for (const selector of ['#battle-party', '#battle-log-open', '#battle-sound']) {
    expect(await page.locator(selector).evaluate(el => Boolean(el.closest('#battle-overflow')))).toBe(false);
  }
  await expect(page.getByRole('combobox', { name: 'Ability', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Target / destination', exact: true })).toBeVisible();
  await expectTargetsFit([
    '#battle-move',
    '[data-action="basic"]',
    '#battle-next',
    '#battle-ability',
    '#battle-target',
    '#battle-review',
    '#battle-cancel',
    '#battle-plan',
    '#battle-undo',
    '#battle-party',
    '#battle-danger',
    '#battle-log-open',
    '#battle-sound',
    '#battle-overflow > summary',
    '#battle-shortcuts > summary',
  ]);

  // Verify real touch interactions remain intact in explicit Rail.
  await page.locator('#battle-ability').selectOption('ability:frost_snare');
  await expect(page.locator('#battle-ability-info')).toContainText('blocks movement');
  // Like a terrain notice, Danger can wrap the caption and move the board
  // without resizing its minimum-height drawable area on a portrait phone.
  const expectBoardAligned = async () => {
    const top = await page.locator('#battle-board-region').evaluate(el => el.getBoundingClientRect().top);
    await expect.poll(async () => (await boardReport(page)).region.y).toBeCloseTo(top, 1);
  };
  const danger = page.getByRole('button', { name: 'Show enemy danger', exact: true });
  await danger.tap();
  const hideDanger = page.getByRole('button', { name: 'Hide enemy danger', exact: true });
  await expect(hideDanger).toHaveAttribute('aria-pressed', 'true');
  await expectBoardAligned();
  await hideDanger.tap();
  await expect(danger).toHaveAttribute('aria-pressed', 'false');
  await expectBoardAligned();
  await page.getByRole('button', { name: 'Inspect party', exact: true }).tap();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.locator('#inspection-close').tap();
  await expect(page.getByRole('dialog')).toBeHidden();
  expect((await readSession(page)).state).toEqual(fixture.state.activeBattle);
});

test('Rail Magic Missile requires explicit confirmation before damaging an ally', { tag: '@desktop-chromium-portrait-webkit' }, async({page,hasTouch})=>{
  const fixture=stagedMageAbility('ability:magic_missile','player');
  await openSavedDungeon(page,fixture.state);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const before=await readSession(page);
  const ally=before.state.units.find(unit=>unit.id===fixture.command.target.unitId)!;
  const value=`${ally.cell.x},${ally.cell.y}`;
  const activate=(control:Locator)=>hasTouch?control.tap():control.click();
  const ability=page.getByRole('button',{name:'Magic Missile',exact:true});
  const picker=page.locator('#battle-target');
  const review=page.getByRole('button',{name:'Confirm action',exact:true});
  const dialog=page.getByRole('dialog',{name:'Friendly fire?'});
  await activate(ability);
  await expect(picker.locator(`option[value="${value}"]`)).toContainText(' · Ally');

  const reviewShot=async()=>{
    await picker.selectOption(value);
    await expect(dialog).toBeHidden();
    expect((await readSession(page)).state).toEqual(before.state);
    if(hasTouch)await review.tap();else await review.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleDescription(new RegExp(`${ally.defId} #${ally.id}`));
    await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();
    expect((await readSession(page)).state).toEqual(before.state);
  };
  for(const dismiss of ['button','escape']) {
    await reviewShot();
    if(dismiss==='button')await activate(dialog.getByRole('button',{name:'Cancel',exact:true}));
    else await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(picker).toHaveValue('');
    await expect(picker).toBeFocused();
    await expect(ability).toHaveAttribute('aria-pressed','true');
    await expect(review).toBeDisabled();
    expect(await readSession(page)).toEqual(before);
  }

  await reviewShot();
  await activate(dialog.getByRole('button',{name:'Confirm friendly action',exact:true}));
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const after=await readSession(page);
  const expected=dispatch(before.state,fixture.command,dungeonBattle(fixture.state)!.catalog);
  if(!expected.ok)throw Error(expected.reason);
  expect(after.state.commandCount).toBe(before.state.commandCount+1);
  expect(after.state).toEqual(expected.state);
  expect(after.events).toEqual(expected.events);
});

test('staged Mage Frost Snare cancels invalid casts and restores the active badge',async({page,browserName},info)=>{
 test.setTimeout(60_000); // Keep targeting, reload and zoom checks in one uninterrupted journey.
 const abilityId='ability:frost_snare';
 // The level/position boundary is deliberately staged. The extended journey alone proves earned XP.
 const fixture=stagedMageAbility(abilityId),catalog=dungeonBattle(fixture.state)!.catalog;
 const expected=dispatch(fixture.state.activeBattle!,fixture.command,catalog);expect(expected.ok).toBe(true);if(!expected.ok)throw Error(expected.reason);
 await openSavedDungeon(page,fixture.state);await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 const before=await readSession(page);expect(before.state).toEqual(fixture.state.activeBattle);expect(before.events).toEqual([]);
 await checkSnares(page,true);
 const target=before.state.units.find(u=>u.id===fixture.command.target.unitId)!;
 await page.locator('[data-action="ability:frost_snare"]').click();
 await page.locator('#battle-target').selectOption(`${target.cell.x},${target.cell.y}`);
 await page.locator('#battle-cancel').click();await checkSnares(page,true);
 expect((await readSession(page)).state).toEqual(before.state);
 await page.locator('[data-action="ability:frost_snare"]').click();await page.locator('canvas').focus();
 // Native target selection moved the cursor; deliberately navigate back to the caster.
 const caster=before.state.units.find(u=>u.id===fixture.command.unitId)!;
 for(let i=0;i<Math.abs(caster.cell.x-target.cell.x);i++)await page.keyboard.press(caster.cell.x>target.cell.x?'ArrowRight':'ArrowLeft');
 for(let i=0;i<Math.abs(caster.cell.y-target.cell.y);i++)await page.keyboard.press(caster.cell.y>target.cell.y?'ArrowDown':'ArrowUp');
 await page.keyboard.press('Enter');await expect(page.locator('#battle-review')).toBeDisabled();
 await checkSnares(page,true);expect((await readSession(page)).state).toEqual(before.state);
 await page.locator('#battle-cancel').click();
 await playCommand(page,fixture.command);
 await expect.poll(async()=>(await readSession(page)).state.commandCount).toBe(before.state.commandCount+1);
 await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 const accepted=await readSession(page);expect(accepted.state).toEqual(expected.state);expect(accepted.events).toEqual(expected.events);
 await checkSnares(page,true);await page.screenshot({path:test.info().outputPath('snared-cast.png')});
 // Opening recovery flushes active playtime before capturing the exact save bytes.
 await page.getByRole('button',{name:'Save recovery',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Dungeon save recovery',exact:true})).toBeVisible();
 const saved=await settledDungeonSnapshot(page),slots=await page.evaluate(keys=>keys.map(key=>localStorage.getItem(key)),[DUNGEON_KEYS.primary,DUNGEON_KEYS.backup]);
 await page.reload();await expectDungeonResumed(page);await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 const resumed=await readSession(page);expectSameProgress(await snapshot(page),saved);expect(resumed.state).toEqual(accepted.state);expect(resumed.events).toEqual([]);
 expect(await page.evaluate(keys=>keys.map(key=>localStorage.getItem(key)),[DUNGEON_KEYS.primary,DUNGEON_KEYS.backup])).toEqual(slots);
 await checkSnares(page,true);expect((await boardReport(page)).feedbackBounds).toEqual([]);
 await page.screenshot({path:test.info().outputPath('snared-resumed.png')});
 await test.info().attach('staged-mage-boundary',{body:JSON.stringify({fixture:'staged level/position; not earned progression',command:fixture.command,before:before.state,after:accepted.state,events:accepted.events}),contentType:'application/json'});
 const state=(await readSession(page)).state,size=page.viewportSize()!;
 for(const viewport of [{width:320,height:568},{width:568,height:320},size]) {
  await page.setViewportSize(viewport);await expect.poll(async()=>(await boardReport(page)).viewport).toEqual(viewport);
  await checkSnares(page,true);
  await page.screenshot({path:info.outputPath(`snared-${viewport.width}x${viewport.height}.png`)});
 }
 const r=await boardReport(page),badge=r.units.find((u:any)=>u.id===fixture.command.target.unitId).snare;
 const center={x:badge.screen.x,y:badge.screen.y};
 if(info.project.use.hasTouch)await page.touchscreen.tap(center.x,center.y);else await page.mouse.click(center.x,center.y);
 expect((await readSession(page)).state).toEqual(state);
 if(browserName==='chromium'&&info.project.use.hasTouch) {
  const cdp=await page.context().newCDPSession(page),points=(d:number)=>[{x:center.x-d,y:center.y,id:1},{x:center.x+d,y:center.y,id:2}];
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(10)});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(20)});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();
 } else if(browserName==='webkit') {
  // WebKit's driver has no multipoint touch; exercise the production pointer handlers.
  await page.locator('canvas').evaluate((canvas,p)=>{
   const capture=canvas.setPointerCapture;canvas.setPointerCapture=()=>{};
   try {for(const [type,id,x] of [['pointerdown',91,-10],['pointerdown',92,10],['pointermove',92,20],['pointerup',92,20],['pointerup',91,-10]] as const)
    canvas.dispatchEvent(new PointerEvent(type,{pointerId:id,pointerType:'touch',button:0,clientX:p.x+x,clientY:p.y,bubbles:true}));
   } finally {canvas.setPointerCapture=capture;}
  },center);
 } else {await page.mouse.move(center.x,center.y);await page.mouse.wheel(0,-150);}
 await expect.poll(async()=>(await boardReport(page)).transform.scale).toBeGreaterThan(r.transform.scale);
 await checkSnares(page);
 const zoomed=await boardReport(page),p={x:r.region.x+r.region.width/2,y:r.region.y+r.region.height/2};
 await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(p.x+40,p.y+20,{steps:8});await page.mouse.up();
 await expect.poll(async()=>(await boardReport(page)).transform.x).not.toBe(zoomed.transform.x);
 await checkSnares(page);expect((await readSession(page)).state).toEqual(state);
 await page.screenshot({path:info.outputPath('snared-camera.png')});
 // Replace the scene while Snare is active, then enter a new battle with no stale badge.
 await page.locator('#fit-restart').click();await page.locator('#dungeon-confirm-new').click();
 await expect.poll(async()=>(await snapshot(page)).phase).toBe('ready');
 await walkDungeon(page);await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 await checkSnares(page,true);expect((await boardReport(page)).units.every((u:any)=>!u.snare.visible)).toBe(true);
});

test('Snared badge clears on legal source defeat', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 const f=snaredDefeatBoundary('source'),encoded=encodeDungeon(f.state);if(!encoded.ok)throw Error(encoded.reason);
 await page.clock.install();await page.goto('./');
 await page.evaluate(({key,text})=>localStorage.setItem(key,text),{key:DUNGEON_KEYS.primary,text:encoded.text});
 await page.clock.pauseAt(await page.evaluate(()=>Date.now()+1000));
 await page.goto('./?game=dungeon');
 // The saved battle lazily imports its engine; advance RAF while waiting for that
 // real scene, then sample its first presented snapshot before defeat settles.
 await expect.poll(async()=>{await page.clock.runFor(16);return await page.locator('#game').getAttribute('data-battle-report')!==null;},{timeout:60000}).toBe(true);
 expect((await boardReport(page)).units.find((u:any)=>u.id===f.targetId).snare.visible).toBe(true);
 await page.clock.runFor(1000);
 await expect.poll(async()=>(await readSession(page)).state.units.find(u=>u.id===f.defeatedId)!.hp).toBe(0);
 await expect.poll(async()=>(await boardReport(page)).units.find((u:any)=>u.id===f.targetId).snare.visible).toBe(false);
 await page.screenshot({path:test.info().outputPath('snared-source-defeated.png')});
 await test.info().attach('legal-defeat-boundary',{body:JSON.stringify(f),contentType:'application/json'});
});

for(const {saved,autoCollect,title} of [
 {saved:false,autoCollect:false,title:'testing dungeon legally clears a floor, descends and backtracks without accessing saves'},
 {saved:true,autoCollect:false,title:'saved menu dungeon keeps proof tools hidden across legal encounters'},
 {saved:true,autoCollect:true,title:'saved menu dungeon auto-collects loot across a complete first floor'},
])(saved?savedFirstFloorTest:fixedSeedTest)(title, { tag: '@full-first-floor' }, async({page,isMobile})=>{
 test.setTimeout(300000); // Three complete battles plus normal exploration and stair input.
 const activateWithKeyboard = async (control: Locator) => {
  await expect(control).toBeVisible();
  await expect(control).toBeEnabled();
  await control.press('Enter');
 };
 // Reuse the complete first floor of the existing legal Fighter journey.
 const errors:string[]=[];let taunted=false;const lootJourney:unknown[]=[];page.on('pageerror',error=>errors.push(error.message));
 // Exercise automatic pickup through a complete floor with reduced-motion combat.
 if(autoCollect && test.info().project.name==='mobile-portrait'){
  await page.emulateMedia({reducedMotion:'reduce'});
 }
 // Exercise manual pickup at Fast battle speed and automatic pickup at the default pace.
 if(!autoCollect)await page.addInitScript(key=>{
  localStorage.setItem(key,JSON.stringify({version:1,pace:'fast'}));
 },COMBAT_PACE_KEY);
 if(!saved)await page.addInitScript(preferenceKey=>{
  localStorage.setItem(preferenceKey,'off');
  const get=Storage.prototype.getItem,set=Storage.prototype.setItem,remove=Storage.prototype.removeItem;
  const gameKey=(key:string)=>key.startsWith('tactics-guru:phaser:')||key.startsWith('tactics-guru:records:')||key==='tactics-guru:menu-new-dungeon-review';
  Storage.prototype.getItem=function(key){if(gameKey(key))throw Error('Testing saved-game read');return get.call(this,key);};
  Storage.prototype.setItem=function(key,value){if(gameKey(key))throw Error('Testing saved-game write');set.call(this,key,value);};
  Storage.prototype.removeItem=function(key){if(gameKey(key))throw Error('Testing saved-game removal');remove.call(this,key);};
 },AUTO_COLLECT_LOOT_KEY);
 if(saved){
  await page.goto('./');
  await page.evaluate(({key,value})=>localStorage.setItem(key,value),{key:AUTO_COLLECT_LOOT_KEY,value:autoCollect?'on':'off'});
  if (!autoCollect) await page.evaluate(key => localStorage.setItem(key, 'sector-graph-v1'), DUNGEON_STARTING_LAYOUT_KEY);
  await page.getByRole('button',{name:'New Game',exact:true}).click();
 }
 else await page.goto('./dungeon');
 await expect(page.locator('#dungeon-map')).toBeVisible();
 const first = await snapshot(page);
 expect(first.seed).toBe(saved ? savedFirstFloorSeed : 28);
 expect(first.floors[0].descriptor.generator).toBe(saved && !autoCollect ? 'sector-graph-v1' : 'rooms-v1');
 expect((await snapshot(page)).stats).toEqual(saved?expect.objectContaining({coverage:'whole-run',movesTaken:0,enemiesKilled:0}):undefined);
 let expectedKills=0;
 for(let slot=0;slot<3;slot++){
  await walkDungeon(page,undefined,isMobile?'touch':'keyboard');
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const encounterEntry=await snapshot(page);
  await observeDungeonReturn(page);
  expectedKills+=encounterEntry.activeBattle!.units.filter(unit=>unit.side==='enemy').length;
  await expect(page.getByRole('complementary',{name:'Dungeon battle controls',exact:true})).toBeVisible();
  await expect(page.getByText('Board controls',{exact:true})).not.toBeVisible();
  await expect(page.getByText('Measurements',{exact:true})).not.toBeVisible();
  await expect(page.getByRole('button',{name:'Play test sound',exact:true})).not.toBeVisible();
  await expect(page.locator('#fit-restart')).toBeEnabled();
  await expect(await battleTool(page, '#battle-sound')).toBeVisible();
  if(saved&&slot===0){
   await page.getByRole('button',{name:'Save recovery',exact:true}).click();await page.locator('#dungeon-close-recovery').click();
   await page.locator('#fit-restart').click();await page.locator('#dungeon-cancel-new').click();
   await expect(page.locator('#fit-restart')).toBeFocused();
  }
  if(saved)await page.screenshot({path:test.info().outputPath(`gameplay-battle-${slot}.png`)});
  const catalog=dungeonBattle(encounterEntry)!.catalog;
  let state=(await readSession(page)).state;
  for(let step=0;step<500;step++){
   const command=fighterDecision(state,catalog,taunted);
   await playCommand(page, command, state, isMobile ? undefined : activateWithKeyboard);
   taunted ||= command.type==='useAbility'&&command.abilityId==='ability:taunt';
   const boundary=await page.waitForFunction(previousCount=>{
    if((window as unknown as {issue408Return:DungeonState|null}).issue408Return)return 'finished' as const;
    const game=document.querySelector<HTMLElement>('#game');
    if(game?.dataset.phase==='player'){
     const next:BattleState=JSON.parse(game.dataset.session!).state;
     if(next.commandCount>previousCount)return next;
    }
   },state.commandCount,{ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
   const next=await boundary.jsonValue();
   await boundary.dispose();
   if(next==='finished')break;
   state=next!;
  }
  const finished=await page.evaluate(()=>(window as unknown as {issue408Return:DungeonState|null}).issue408Return);
  if(!finished)throw Error('Missing observed dungeon return');
  expect(finished.phase).not.toBe('defeat');expect(finished.floors[0].completed).toBe(slot+1);
  expect(finished.phase).toBe('ready');expect(finished.offer).toBeNull();expect(finished.floors[0].loot).toHaveLength(slot+1);
  const entry=encounterEntry.encounterEntry!,entryFloor=encounterEntry.floors[0],reward=finished.floors[0].loot!.at(-1)!;
  expect(finished.floors[0].position).toBe(entry.origin);expect(reward).toMatchObject({slot:entry.slot,cell:entry.contact,quantity:1,remaining:1});
  expect(finished.floors[0].exploration.movement).toEqual(entryFloor.exploration.movement);
  await expect(page.getByRole('region',{name:'Rewards',exact:true})).toHaveCount(0);
  if(saved){expect(finished.stats?.enemiesKilled).toBe(expectedKills);expect(finished.stats!.movesTaken).toBeGreaterThan(0);}
  else expect(finished.stats).toBeUndefined();
  if(saved)expect(await historyRows(page)).toEqual([]);
  await expect(page.locator('#dungeon-map')).toBeVisible();
  if(autoCollect) {
   // No input, fake clock or timer hook: allow the real post-return step to run.
   await expect.poll(async()=>{const state=await snapshot(page);return {
    position:state.floors[0].position,remaining:state.floors[0].loot?.find(item=>item.id===reward.id)?.remaining,
   };}).toEqual({position:entry.contact,remaining:0});
  } else {
   // Observe beyond the 400 ms automatic window before any manual input cancels it.
   await page.waitForTimeout(500);
   const waiting=await snapshot(page);expect(waiting.floors[0]).toEqual(finished.floors[0]);
   expect(waiting.ownership).toEqual(finished.ownership);
   if(saved && slot === 2) {
    const stairs = page.locator('#dungeon-stair-descend');
    await expect(stairs).toHaveText('Downstairs: unlocked · walk onto the stairs');
    await page.reload();
    await expectDungeonResumed(page);
    await expect(stairs).toHaveText('Downstairs: unlocked · walk onto the stairs');
    await expect(page.locator(`#dungeon-map [data-cell="${reward.cell}"]`)).toHaveAttribute('data-loot','1');
   }
   await collectDungeonEncounterLoot(page,encounterEntry,isMobile?'touch':'keyboard');
  }
  // Materials reach the account just after the item itself is saved.
  if(reward.materials)await expect.poll(async()=>(await snapshot(page)).floors[0].loot!.find(item=>item.id===reward.id)!
   .materials!.every(material=>material.remaining===0)).toBe(true);
  const collected=await snapshot(page),collectedFloor=collected.floors[0];
  expect(collectedFloor.position).toBe(entry.contact);
  expect(collectedFloor.loot!.find(item=>item.id===reward.id)).toEqual({...reward,remaining:0,
   ...(reward.materials&&{materials:reward.materials.map(material=>({...material,remaining:0}))})});
  // Cleared floors have no enemy update; earlier pickups advance the ordinary enemy tick once.
  expect(collectedFloor.exploration.movement!.step).toBe(entryFloor.exploration.movement!.step+(slot<2?1:0));
  expect(collected.party).toEqual(finished.party);expect(collected.ownership.assignments).toEqual(finished.ownership.assignments);
  if(saved) {
   expect(collected.stats!.movesTaken).toBe(finished.stats!.movesTaken+1);
   const decoded=decodeDungeon((await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary))!);
   if(!decoded.ok)throw Error(`Pickup save is invalid: ${decoded.reason}`);
   expect({...decoded.state,stats:{...decoded.state.stats!,activeMs:collected.stats!.activeMs}}).toEqual(collected);
  }
  for(let i=0;i<20;i++){
   const s=await snapshot(page),command=journeyPreparation(s);if(!command)break;
   if(command.type==='claimReward')await page.getByRole('button',{name:`Claim ${dungeonContent.items[command.itemId].label}`,exact:true}).click();
   else if(command.type==='useItem'){await openDungeonInventory(page);const label=dungeonContent.items[command.itemId].label;await page.getByRole('combobox',{name:`${label} target`,exact:true}).selectOption(command.heroId);await page.getByRole('button',{name:`Use ${label}`,exact:true}).click();}
   else if(command.type==='equipItem'){await openDungeonInventory(page);const row=page.locator(`[data-instance-id="${command.instanceId}"]`);await row.locator('select').selectOption(command.heroId);const item=s.ownership.equipment.find(e=>e.instanceId===command.instanceId)!;await row.getByRole('button',{name:`Equip ${classGearCatalog[item.itemId].label}`,exact:true}).click();}
   else throw Error('Unexpected preparation command');await page.locator('#dungeon-item-confirm').click();
   await acceptedDungeonSnapshot(page,s);
  }
  const prepared=await snapshot(page);
  lootJourney.push({slot,origin:entry.origin,contact:entry.contact,reward,lootAfterPickup:collectedFloor.loot!.at(-1),
   enemyMovementBeforeBattle:entryFloor.exploration.movement,enemyMovementAfterPickup:collectedFloor.exploration.movement,
   movesBeforeBattle:encounterEntry.stats?.movesTaken,movesAfterBattle:finished.stats?.movesTaken,movesAfterPickup:collected.stats?.movesTaken,
   partyBeforeBattle:encounterEntry.party,partyAfterBattle:finished.party,partyAfterPreparation:prepared.party,
   ownershipAfterPickup:collected.ownership,ownership:prepared.ownership});
 }
 const cleared=await snapshot(page);await walkDungeon(page,cleared.floors[0].descriptor.downstairs,isMobile?'touch':'keyboard');
 const second=await snapshot(page);expect(second.depth).toBe(2);expect(second.party).toEqual(cleared.party);expect(second.ownership).toEqual(cleared.ownership);
 await reenterDungeonStair(page,'ascend',isMobile?'touch':'keyboard');
 const returned=await snapshot(page);expect(returned.depth).toBe(1);expect(returned.floors[0].completed).toBe(3);expect(returned.party).toEqual(cleared.party);expect(returned.ownership).toEqual(cleared.ownership);
 expect(returned.floors[0].descriptor).toEqual(first.floors[0].descriptor);
 expect(returned.floors[0].loot).toEqual(cleared.floors[0].loot);
 writeFileSync(test.info().outputPath('ground-loot-first-floor.json'),JSON.stringify({seed:returned.seed,saved,collection:autoCollect?'automatic':'manual',preference:autoCollect?'on':'off',encounters:lootJourney,returned},null,2));
 if(saved){expect(returned.stats?.enemiesKilled).toBe(cleared.stats?.enemiesKilled);expect(returned.stats!.movesTaken).toBeGreaterThan(cleared.stats!.movesTaken);}
 await expect(page.getByRole('button',{name:'Save recovery',exact:true})).toHaveCount(saved?1:0);
 if(saved){
  expect(await historyRows(page)).toEqual([]);
  await page.getByRole('link',{name:'Main menu',exact:true}).last().click();
  await page.getByRole('button',{name:'Hall of Records',exact:true}).click();
  await expect(page.getByRole('dialog').getByRole('status')).toHaveText('No finished journeys recorded yet.');
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'New Game',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Start new dungeon',exact:true}).click();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  await expect.poll(()=>historyRows(page)).toMatchObject([{id:returned.id,outcome:'abandoned',battlesWon:3,floorsCleared:1,
   stats:{coverage:'whole-run',enemiesKilled:returned.stats!.enemiesKilled,movesTaken:returned.stats!.movesTaken}}]);
  const rows=await historyRows(page);expect(rows[0].stats.activeMs).toBeGreaterThanOrEqual(returned.stats!.activeMs);
  const bests=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).bests.dungeon,RUN_RECORD_KEYS.primary);
  expect(Object.keys(bests)).toHaveLength(5);expect(rows[0].stats.activeMs).toBeGreaterThan(0);
  expect(Object.values(bests).every((row:any)=>row.id===returned.id)).toBe(true);
 }
 expect(errors).toEqual([]);
});

savedWetlandsTest('saved dungeon downloads only after explicit recovery export', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 test.setTimeout(120000);
 // Playtime checkpoints write saves when recovery opens or the page reloads.
 // Disable time accrual here so exact byte checks isolate export behavior.
 await page.addInitScript(()=>{document.hasFocus=()=>false;});
 const downloads:string[]=[];
 page.on('download',download=>downloads.push(download.suggestedFilename()));
 const activate=async(control:Locator)=>{if(isMobile)await control.tap();else await control.click();};
 const stored=()=>page.evaluate(keys=>({primary:localStorage.getItem(keys.primary),backup:localStorage.getItem(keys.backup)}),DUNGEON_KEYS);
 const dialog=page.getByRole('dialog'),recovery=page.getByRole('button',{name:'Save recovery',exact:true});

 await test.step('ordinary exploration, accepted movement and an enemy turn never download',async()=>{
  await page.goto('./');await activate(page.getByRole('button',{name:'New Game',exact:true}));
  await expect(page.locator('#dungeon-map')).toBeVisible();
  expect((await snapshot(page)).seed).toBe(savedWetlandsSeed);
  await walkDungeon(page,undefined,isMobile?'touch':'keyboard');
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const before=await readSession(page),actor=before.state.initiative[before.state.activeIndex];
  const reach=previewMovement(before.state,actor,dungeonBattle(await snapshot(page))!.catalog);
  if(!reach.ok)throw Error(reach.reason);
  const destination=reach.cells.find(cell=>cell.cost>0);
  if(!destination)throw Error('Legal opening battle has no movement destination');
  await activate(page.locator('#battle-move'));
  await page.locator('#battle-target').selectOption(`${destination.cell.x},${destination.cell.y}`);
  await activate(page.locator('#battle-review'));
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const moved=await readSession(page);
  expect(moved.state.commandCount).toBe(before.state.commandCount+1);
  expect(moved.state.units.find(unit=>unit.id===actor)?.cell).toEqual(destination.cell);
  expect(downloads).toEqual([]);

  const enemies=new Set(before.state.units.filter(unit=>unit.side==='enemy').map(unit=>unit.id));
  let enemyTurn=false;
  for(let turn=0;turn<before.state.initiative.length&&!enemyTurn;turn++){
   const previous=await readSession(page);
   await endTurn(page, selector=>activate(page.locator(selector)));
   await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
   const current=await readSession(page);
   expect(current.state.commandCount).toBeGreaterThan(previous.state.commandCount);
   enemyTurn=current.events.slice(previous.events.length).some(event=>event.type==='turnStarted'&&enemies.has(event.unitId));
   expect(downloads).toEqual([]);
  }
  expect(enemyTurn,'the legal witness must cross an enemy turn and return to player control').toBe(true);
 });

 const battle=(await readSession(page)).state;
 // Battle commands publish before their queued save settles. Compare export and
 // reload against the durable bytes for this exact accepted boundary.
 await expect.poll(async()=>(await snapshot(page)).activeBattle).toEqual(battle);
 const boundary=await snapshot(page);
 await expect.poll(async()=>JSON.parse((await stored()).primary ?? 'null')?.payload).toEqual(boundary);
 const saved=await stored();
 expect(saved.primary).not.toBeNull();expect(saved.backup).not.toBeNull();
 const unchanged=async()=>{
  expect(await stored()).toEqual(saved);
  expect(await snapshot(page)).toEqual(boundary);
  expect((await readSession(page)).state).toEqual(battle);
 };
 await test.step('recovery lists each live export once before reloading',async()=>{
  await activate(recovery);await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  for(const label of ['Export current progress','Export primary save','Export backup save']){
   await expect(dialog.getByRole('button',{name:label,exact:true})).toHaveCount(1);
  }
  await activate(page.locator('#dungeon-close-recovery'));await expect(dialog).not.toBeVisible();
  await unchanged();expect(downloads).toEqual([]);
 });

 await test.step('reload and Continue preserve the accepted boundary without downloading',async()=>{
  await page.reload();await expectDungeonResumed(page);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  await unchanged();expect(downloads).toEqual([]);
 });

 await test.step('native pointer or touch recovery open, close and removal cancel never download',async()=>{
  await activate(recovery);await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  await activate(page.locator('#dungeon-close-recovery'));await expect(dialog).not.toBeVisible();
  await activate(recovery);await activate(page.locator('#dungeon-remove-primary'));
  await expect(dialog).toHaveAccessibleName('Remove reviewed save?');
  await activate(page.locator('#dungeon-remove-cancel'));await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  await activate(page.locator('#dungeon-close-recovery'));await expect(dialog).not.toBeVisible();
  await unchanged();expect(downloads).toEqual([]);
 });

 await test.step('a fresh Enter after opening recovery or cancelling removal cannot export',async()=>{
  const heading=dialog.getByRole('heading',{name:'Dungeon save recovery'});
  await recovery.focus();await page.keyboard.press('Enter');
  await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  await expect(heading).toBeFocused();
  await page.keyboard.press('Enter');await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  await page.keyboard.press('Tab');await expect(dialog.getByRole('button').first()).toBeFocused();
  await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();
  await unchanged();expect(downloads).toEqual([]);

  await activate(recovery);await activate(page.locator('#dungeon-remove-primary'));
  await expect(dialog).toHaveAccessibleName('Remove reviewed save?');
  await page.locator('#dungeon-remove-cancel').focus();await page.keyboard.press('Enter');
  await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  await expect(heading).toBeFocused();
  await page.keyboard.press('Enter');await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();
  await unchanged();expect(downloads).toEqual([]);
 });

 for(const key of ['Enter','Space'])await test.step(`held ${key} cannot activate export across recovery or dialog replacement`,async()=>{
  await recovery.focus();await page.keyboard.down(key);
  if(key==='Enter')await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  else await expect(dialog).not.toBeVisible(); // Native Space activates on release.
  await page.keyboard.down(key);await page.keyboard.down(key);await page.keyboard.up(key);
  await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  await expect(dialog.getByRole('heading',{name:'Dungeon save recovery'})).toBeFocused();
  await unchanged();expect(downloads).toEqual([]);

  await activate(page.locator('#dungeon-remove-primary'));
  await expect(dialog).toHaveAccessibleName('Remove reviewed save?');
  await page.locator('#dungeon-remove-cancel').focus();await page.keyboard.down(key);
  await expect(dialog).toHaveAccessibleName(key==='Enter'?'Dungeon save recovery':'Remove reviewed save?');
  await page.keyboard.down(key);await page.keyboard.down(key);await page.keyboard.up(key);
  await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  await expect(dialog.getByRole('heading',{name:'Dungeon save recovery'})).toBeFocused();
  await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();
  await unchanged();expect(downloads).toEqual([]);
 });

 await test.step('one explicit export downloads the exact reviewed bytes without changing saves or state',async()=>{
  await activate(recovery);await expect(dialog).toHaveAccessibleName('Dungeon save recovery');
  const exportPrimary=page.getByRole('button',{name:'Export primary save',exact:true});
  const exportId=await exportPrimary.getAttribute('id');expect(exportId).toMatch(/^dungeon-export-\d+$/);
  const expectedName=`tactics-guru-dungeon-${exportId!.replace('dungeon-export-','')}.json`;
  expect(downloads).toEqual([]);
  const pending=page.waitForEvent('download');await activate(exportPrimary);
  const download=await pending,file=await download.path();
  expect(file).not.toBeNull();expect(await download.failure()).toBeNull();
  expect(download.suggestedFilename()).toBe(expectedName);
  expect(readFileSync(file!,'utf8')).toBe(saved.primary);
  await expect(dialog).not.toBeVisible();await unchanged();
  expect(downloads).toEqual([expectedName]);
 });
});

test('desert landmarks cover their grid outlines and sandstone stays opaque beside a Dune Archer', async ({ page, isMobile }, info) => {
 const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('landmark-test', 33, CURRENT_DUNGEON_ENCOUNTER_POLICY), 0)));
 const { catalog, battlefield, state } = dungeonBattle(entry)!;
 const battle = new BattleSession(catalog, state, state.seed, undefined, true, battlefield);
 // At command 12 the Dune Archer is beside the sloped sandstone edge, clear of the solid art.
 while (battle.state.commandCount < 12) {
  if (battle.phase === 'player') expect(battle.prepare(playerDecision(battle.state, catalog)).ok).toBe(true);
  const step = battle.phase === 'player' ? battle.confirm() : battle.nextEnemy();
  if (!step) throw Error('Desert landmark fixture did not advance');
  battle.finishPresentation(step.token);
 }
 expect(battle.phase).toBe('player');
 await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ version: 1, pace: 'fast' })), COMBAT_PACE_KEY);
 await openSavedDungeon(page, checkedDungeon(acceptDungeonBattle(entry, battle.state)));
 const game = page.locator('#game');
 await expect(game).toHaveAttribute('data-phase', 'player');
 await expect(page.locator('#battle-weather')).toContainText('Sand drift');
 await expect(page.locator('#battle-board-caption')).toContainText('Corners');
 await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource')
   .some(r => /\/desert(-[\w-]+)?\.webp/.test(r.name)))).toBe(true);
 const expectArcherBesideSandstone = async () => {
  const archer = (await readSession(page)).state.units.find(unit => unit.defId === 'dune_archer' && unit.hp > 0);
  expect(archer?.cell).toEqual({ x: 7, y: 3 });
 };
 await expectArcherBesideSandstone();
 const checkLandmarks = async () => {
  const { landmarks }: { landmarks: { tile: { x: number; y: number; desertLandmark: string }; depth: number; gridDepth: number; alpha: number }[] } = await boardReport(page);
  expect(new Set(landmarks.map(landmark => landmark.tile.desertLandmark))).toEqual(new Set(['sandstone', 'cactus']));
  expect(landmarks.find(({ tile }) => tile.x === 8 && tile.y === 3)?.tile.desertLandmark).toBe('sandstone');
  for (const landmark of landmarks) {
   expect(landmark.depth).toBeGreaterThan(landmark.gridDepth);
   expect(landmark.alpha).toBe(1);
  }
 };
 await checkLandmarks();
 await page.screenshot({ path: info.outputPath('desert-landmarks-adjacent.png') });
 await endTurn(page, selector => isMobile ? page.locator(selector).tap() : page.locator(selector).click());
 await expect(game).toHaveAttribute('data-phase', 'player');
 await expect.poll(async () => (await readSession(page)).state.commandCount).toBe(16);
 await expectArcherBesideSandstone();
 await checkLandmarks();
 await page.screenshot({ path: info.outputPath('desert-landmarks-after-end-turn.png') });
});

test('Forest Elite keeps a living goblin visible behind raised terrain', async ({ page }, info) => {
 const dungeon = atEncounter(freshDungeon('forest-elite-visibility', 41), 1);
 expect(dungeon.floors[0].descriptor.encounters[1].selection.kind).toBe('elite');
 const entered = checkedDungeon(startDungeonBattle(dungeon));
 const { catalog, battlefield, state } = dungeonBattle(entered)!;
 const battle = new BattleSession(catalog, state, state.seed, undefined, true, battlefield);
 while (battle.state.commandCount < 21) {
  if (battle.phase === 'player') expect(battle.prepare(playerDecision(battle.state, catalog)).ok).toBe(true);
  const step = battle.phase === 'player' ? battle.confirm() : battle.nextEnemy();
  if (!step) throw Error('Forest Elite visibility fixture did not advance');
  battle.finishPresentation(step.token);
 }
 expect(battle.phase).toBe('player');
 expect(battle.state.round).toBe(2);
 expect(battle.state.units.filter(unit => unit.side === 'enemy' && unit.hp > 0).map(unit => unit.defId))
  .toEqual(['goblin_grunt', 'goblin_archer', 'goblin_shaman']);
 await openSavedDungeon(page, checkedDungeon(acceptDungeonBattle(entered, battle.state)));
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 expect((await readSession(page)).state).toEqual(battle.state);
 const board = await boardReport(page);
 const archer = board.units.find((unit: { id: number }) => unit.id === 5);
 expect(archer.tile).toEqual({ x: 5, y: 2, elevation: 0 });
 await page.screenshot({ path: info.outputPath('forest-elite-archer.png') });
 expect(board.fadedTerrain).toEqual(expect.arrayContaining([
  expect.objectContaining({ x: 5, y: 3 }),
  expect.objectContaining({ x: 6, y: 3 }),
 ]));
});

test('Forest Elite keeps the round-seven Shaman visible behind overlapping terrain', async ({ page, isMobile }, info) => {
 if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
 const dungeon = atEncounter(freshDungeon('forest-elite-visibility', 41), 1);
 const entry = checkedDungeon(startDungeonBattle(dungeon));
 const { catalog, battlefield, state } = dungeonBattle(entry)!;
 const battle = new BattleSession(catalog, state, state.seed, undefined, true, battlefield);
 // Hold position until round five, then retreat along the west edge. The
 // Shaman follows the surviving heroes behind both raised columns.
 const retreats = [
  { round: 5, unitId: 2, to: { x: 2, y: 4 } },
  { round: 5, unitId: 3, to: { x: 0, y: 11 } },
  { round: 5, unitId: 1, to: { x: 0, y: 11 } },
  { round: 6, unitId: 2, to: { x: 0, y: 2 } },
 ];
 while (battle.state.commandCount < 65) {
  if (battle.phase === 'player') {
   const move = retreats.find(({ round, unitId }) => round === battle.state.round && unitId === battle.active.id);
   const command = move && !battle.active.hasMoved
    ? { type: 'move' as const, unitId: move.unitId, to: move.to }
    : { type: 'endTurn' as const, unitId: battle.active.id };
   expect(battle.prepare(command).ok).toBe(true);
  }
  const step = battle.phase === 'player' ? battle.confirm() : battle.nextEnemy();
  if (!step) throw Error('Forest Elite round-seven fixture did not advance');
  battle.finishPresentation(step.token);
 }
 expect(battle.state.round).toBe(7);
 expect(battle.state.units.filter(unit => unit.hp > 0).map(unit => unit.defId))
  .toEqual(['fighter', 'ranger', 'goblin_grunt', 'goblin_archer', 'goblin_shaman']);
 await openSavedDungeon(page, checkedDungeon(acceptDungeonBattle(entry, battle.state)));
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 expect((await readSession(page)).state).toEqual(battle.state);
 const board = await boardReport(page);
 const shaman = board.units.find((unit: { unitId: string }) => unit.unitId === 'goblin_shaman');
 expect(shaman.tile).toMatchObject({ x: 3, y: 3 });
 await page.screenshot({ path: info.outputPath('forest-elite-round-seven.png') });
 for (const [x, y] of [[4, 3], [4, 4]]) {
  const tile = board.fadedTerrain.find((tile: { x: number; y: number }) => tile.x === x && tile.y === y);
  expect(tile).toBeDefined();
  // Both draws can cover the same pixel. Their combined opacity is bounded.
  expect(1 - (1 - tile.columnAlpha) * (1 - tile.surfaceAlpha)).toBeCloseTo(0.3, 5);
 }
});

test('Forest Elite shows a reachable tile that raised terrain hides', async ({ page }, info) => {
 const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('forest-elite-visibility', 41), 1)));
 const { catalog, battlefield, state } = dungeonBattle(entry)!;
 const hidden = { x: 3, y: 4 }, rock = { x: 4, y: 5 };
 const reaches = (battle: BattleSession) => {
  const movement = previewMovement(battle.state, battle.active.id, catalog);
  return movement.ok && movement.cells.some(({ cell }) => cell.x === hidden.x && cell.y === hidden.y);
 };
 const battle = new BattleSession(catalog, state, state.seed, undefined, true, battlefield);
 while (battle.phase !== 'player' || !reaches(battle)) {
  if (battle.state.round > 3) throw Error('Hidden tile fixture never came into reach');
  if (battle.phase === 'player') {
   const step = battle.active.defId === 'ranger' && !battle.active.hasMoved
    ? { type: 'move' as const, unitId: battle.active.id, to: { x: 2, y: 5 } }
    : { type: 'endTurn' as const, unitId: battle.active.id };
   expect(battle.prepare(step).ok).toBe(true);
  }
  const step = battle.phase === 'player' ? battle.confirm() : battle.nextEnemy();
  if (!step) throw Error('Hidden tile fixture did not advance');
  battle.finishPresentation(step.token);
 }
 await openSavedDungeon(page, checkedDungeon(acceptDungeonBattle(entry, battle.state)));
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 const board = await boardReport(page);
 await page.screenshot({ path: info.outputPath('forest-elite-hidden-tile.png') });
 expect(board.reachable).toContainEqual(hidden);
 expect(board.fadedTerrain).toContainEqual(expect.objectContaining(rock));
 // Ending the turn clears the highlight, so the foreground becomes solid again.
 await endTurn(page);
 await expect.poll(async () => (await boardReport(page)).fadedTerrain).not.toContainEqual(expect.objectContaining(rock));
});

test('Forest Elite keeps a living Grunt visible behind overlapping trees', async ({ page, isMobile }, info) => {
 if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
 const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('forest-elite-visibility', 41), 1)));
 const { catalog, battlefield, state } = dungeonBattle(entry)!;
 const battle = new BattleSession(catalog, state, state.seed, undefined, true, battlefield);
 while (battle.state.commandCount < 9) {
  if (battle.phase === 'player') expect(battle.prepare({ type: 'endTurn', unitId: battle.active.id }).ok).toBe(true);
  const step = battle.phase === 'player' ? battle.confirm() : battle.nextEnemy();
  if (!step) throw Error('Forest Elite tree fixture did not advance');
  battle.finishPresentation(step.token);
 }
 await openSavedDungeon(page, checkedDungeon(acceptDungeonBattle(entry, battle.state)));
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 expect((await readSession(page)).state).toEqual(battle.state);
 const board = await boardReport(page);
 const grunt = board.units.find((unit: { unitId: string }) => unit.unitId === 'goblin_grunt');
 expect(grunt.tile).toMatchObject({ x: 8, y: 6 });
 expect(grunt.health.hp).toBeGreaterThan(0);
 const faded: { alpha: number }[] = board.canopies.filter(({ alpha }: { alpha: number }) => alpha < 1);
 expect(faded.length).toBeGreaterThan(1);
 // At least two crowns stack over the Grunt, so each needs less than one full fade.
 for (const { alpha } of faded) expect(alpha).toBeLessThanOrEqual(stackedLayerAlpha(2, CANOPY_ART.fadedAlpha));
 if (isMobile) await page.screenshot({ path: info.outputPath('forest-elite-trees.png') });
 else await expectLivingUnitsDrawn(page, catalog, info.outputPath('forest-elite-trees.png'));
});

test('Forest Elite draws every living unit from battle start through round seven', async ({ page, isMobile }, info) => {
 test.skip(isMobile, 'Phone sprites are too small for the pixel comparison.');
 test.setTimeout(240_000);
 await page.setViewportSize({ width: 1280, height: 800 });
 await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ version: 1, pace: 'fast' })), COMBAT_PACE_KEY);
 const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('forest-elite-visibility', 41), 1)));
 const { catalog } = dungeonBattle(entry)!, game = page.locator('#game');
 await openSavedDungeon(page, entry);
 await expect(game).toHaveAttribute('data-phase', 'player', { timeout: 60_000 });
 // Hold position until round five, then retreat. The goblins cross open ground,
 // trees and raised terrain, and all three are still alive in round seven.
 const retreats = [
  { round: 5, unitId: 2, to: { x: 2, y: 4 } },
  { round: 5, unitId: 3, to: { x: 0, y: 11 } },
  { round: 5, unitId: 1, to: { x: 0, y: 11 } },
  { round: 6, unitId: 2, to: { x: 0, y: 2 } },
 ];
 let { state } = await readSession(page);
 while (state.round < 7) {
  await expectLivingUnitsDrawn(page, catalog, info.outputPath(`command-${state.commandCount}.png`));
  const actor = state.units.find(unit => unit.id === state.initiative[state.activeIndex])!;
  const move = retreats.find(({ round, unitId }) => round === state.round && unitId === actor.id);
  const command: Command = move && !actor.hasMoved
   ? { type: 'move', unitId: actor.id, to: move.to } : { type: 'endTurn', unitId: actor.id };
  const before = state.commandCount;
  await playCommand(page, command, state);
  await expect.poll(async () => {
   const session = await readSession(page);
   state = session.state;
   return session.phase === 'player' && !session.pending && state.commandCount > before;
  }, { timeout: 60_000 }).toBe(true);
 }
 const goblins = ['goblin_grunt', 'goblin_archer', 'goblin_shaman'];
 const living = await expectLivingUnitsDrawn(page, catalog, info.outputPath('round-seven.png'));
 expect(living.filter(unit => unit.side === 'enemy').map(unit => unit.unitId)).toEqual(goblins);
 // A saved round-seven battle must also draw them on its first ready frame.
 await page.reload();
 await expectDungeonResumed(page);
 await expect(game).toHaveAttribute('data-phase', 'player', { timeout: 60_000 });
 const resumed = await expectLivingUnitsDrawn(page, catalog, info.outputPath('round-seven-resumed.png'));
 expect(resumed.map(unit => unit.unitId)).toEqual(living.map(unit => unit.unitId));
});

async function openResumedBattleLog(page: Page, isMobile: boolean) {
 test.setTimeout(90_000);
 if (!isMobile) await page.setViewportSize({width:1280,height:800});
 await page.addInitScript(key => {
   localStorage.setItem(key,JSON.stringify({version:1,pace:'fast'}));
 },COMBAT_PACE_KEY);
 // Resume after the Fighter's first Guarded Strike. Its next End Turn lets the
 // Shaman heal and the Grunt attack while the Fighter's Weakened status expires.
 const witness = shamanJourney(189);
 const { catalog, state: initial } = dungeonBattle(witness.entry)!;
 const guarded = witness.commands.findIndex(command => command.type === 'useAbility' && command.abilityId === 'ability:guarded_strike');
 expect(guarded).toBeGreaterThanOrEqual(0);
 let state = initial;
 for (const command of witness.commands.slice(0,guarded+1)) {
   const next = dispatch(state,command,catalog);
   if (!next.ok) throw Error(next.reason);
   state = next.state;
 }
 await openSavedDungeon(page,checkedDungeon(acceptDungeonBattle(witness.entry,state)));
 const game = page.locator('#game');
 await expect(game).toHaveAttribute('data-phase','player',{timeout:15_000});
 const resumed = await readSession(page);

 const activate = async (button: Locator) => {
   if (isMobile) await button.tap();
   else await button.press('Enter');
 };
 const dialog = page.getByRole('dialog',{name:'Battle log',exact:true});
 const filters = dialog.getByRole('group',{name:'Filter battle log'});
 const filterButton = (name: string) => filters.getByRole('button',{name,exact:true});
 const hide = dialog.getByRole('button',{name:'Hide',exact:true});
 const groups = dialog.locator('#battle-log > li > strong');
 const lines = dialog.locator('#battle-log > li > ol > li');
 const openLog = async () => {
   const launcher = await battleTool(page,'#battle-log-open');
   await activate(launcher);
   await expect(filters.getByRole('button',{pressed:true})).toHaveText('All');
   return launcher;
 };
 const selectFilter = async (name: string) => {
   await activate(filterButton(name));
   await expect(filters.getByRole('button',{pressed:true})).toHaveText(name);
 };
 const expectControlsFit = async () => {
   await expect.poll(() => dialog.evaluate(element =>
     element.scrollWidth <= element.clientWidth && [...element.querySelectorAll('button')].every(button => {
       const {width,height} = button.getBoundingClientRect();
       return width >= 44 && height >= 44;
     }),
   )).toBe(true);
 };

 const launcher = await openLog();
 await expect(lines).toHaveText([/^Round 2: Fighter #1's turn$/]);
 if (!isMobile) {
   await filterButton('All').press('Tab');
   await expect(filterButton('Actions')).toBeFocused();
 }
 await selectFilter('Status & Saves');
 await expect(lines).toHaveCount(0);
 await expect(dialog.getByRole('status')).toHaveText('No events for this filter.');
 await expectControlsFit();
 await activate(hide);
 await expect(dialog).toBeHidden();
 if (!isMobile) await expect(launcher).toBeFocused();

 return { state, game, resumed, activate, dialog, filters, hide, groups, lines, openLog, selectFilter, expectControlsFit };
}

test('battle log controls fit and reset the filter when reopened', { tag: '@battle-log-controls' }, async ({ page, isMobile }) => {
 const { openLog, lines, resumed } = await openResumedBattleLog(page, isMobile);
 await openLog();
 await expect(lines).toHaveText([/^Round 2: Fighter #1's turn$/]);
 expect(await readSession(page)).toEqual(resumed);
});

test('battle log filters and keeps history across Hide and reopen', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page, isMobile }) => {
 const { state, game, activate, dialog, filters, hide, groups, lines, openLog, selectFilter, expectControlsFit } =
   await openResumedBattleLog(page, isMobile);
 await endTurn(page,selector => activate(page.locator(selector)));
 await expect.poll(async () => (await readSession(page)).state.commandCount).toBeGreaterThan(state.commandCount);
 await expect(game).toHaveAttribute('data-phase','player',{timeout:15_000});
 const before = await readSession(page);
 const launcher = await openLog();
 await expect(lines).toContainText([/^Round 2:/,/Fighter #1 waits/,/Weakened expires/,/uses Heal Goblin/,/heals \d+ HP/,/: miss \(/]);
 await expect(groups).toContainText([/Round 2 · Fighter #1 · End turn/, /Goblin Shaman.* · Heal Goblin/]);
 const history = await lines.allTextContents();
 const damageLine = /(heals \d+ HP|: miss \()/;
 const statusLine = / expires$/;
 await selectFilter('Actions');
 await expect(lines).toHaveText(history.filter(line => !damageLine.test(line) && !statusLine.test(line)));
 await selectFilter('All');
 await expect(lines).toHaveText(history);
 await selectFilter('Damage & Healing');
 await expect(lines).toHaveText(history.filter(line => damageLine.test(line)));
 await selectFilter('Status & Saves');
 await expect(lines).toHaveText(history.filter(line => statusLine.test(line)));
 await expect(groups).toContainText([/Round 2 · Fighter #1 · End turn/]);

 const exported = await downloadCombatLog(page,activate);
 expect(exported).toMatchObject({
   format:'tactics-guru-combat-log', version:1,
   build:{commit:expect.stringMatching(/^[0-9a-f]{40}$/),dirty:expect.any(Boolean)},
   versions:before.state.versions, history:{limit:40,resumed:true,truncated:false},
 });
 expect(exported.groups.flatMap(group => group.entries.map(entry => entry.text))).toEqual(history);
 expect(exported.groups).toContainEqual(expect.objectContaining({
   actor:expect.objectContaining({name:expect.stringMatching(/Goblin Shaman/)}),
   action:expect.objectContaining({abilityId:'ability:heal_goblin'}),
   entries:expect.arrayContaining([expect.objectContaining({
     type:'healed', unit:expect.objectContaining({name:expect.stringMatching(/Goblin Grunt/)}),
     result:{healing:expect.any(Number),hp:expect.any(Number)},
   })]),
 }));
 await expect(filters.getByRole('button',{pressed:true})).toHaveText('Status & Saves');
 await expect.poll(() => dialog.evaluate(element => element.matches(':modal'))).toBe(true);
 if (!isMobile) await expect(dialog.getByRole('button',{name:'Export combat log'})).toBeFocused();
 expect(await readSession(page)).toEqual(before);

 if (!isMobile) await page.setViewportSize({width:360,height:600});
 await expectControlsFit();
 if (isMobile) await activate(hide);
 else {
   await page.keyboard.press('w');
   await expect(hide).toBeVisible();
   await page.keyboard.press('Escape');
 }
 await expect(dialog).toBeHidden();
 if (!isMobile) await expect(launcher).toBeFocused();
 expect(await readSession(page)).toEqual(before);

 await openLog();
 await expect(lines).toHaveText(history);
 expect(await readSession(page)).toEqual(before);
 await activate(hide);
 await settledDungeonSnapshot(page);
 await page.reload();
 await expectDungeonResumed(page);
 await expect(game).toHaveAttribute('data-phase','player',{timeout:15_000});
 expect((await readSession(page)).state).toEqual(before.state);
 await openLog();
 await expect(lines).toHaveText([new RegExp(`^Round ${before.state.round}: .+'s turn$`)]);
 await expect(lines).toHaveCount(1);
});

dungeonTest('combat log exports when local storage is unavailable', { tag: '@desktop-chromium-portrait-webkit' }, async ({page,isMobile}) => {
 test.setTimeout(90_000);
 await page.addInitScript(() => {
   Object.defineProperty(window,'localStorage',{get(){throw new DOMException('denied','SecurityError');}});
 });
 await page.goto('./dungeon');
 await walkDungeon(page,undefined,isMobile?'touch':'keyboard');
 await expect(page.locator('#game')).toHaveAttribute('data-phase','player',{timeout:15_000});
 if (isMobile) await expect(page.locator('body')).toHaveClass(/battle-skin-radial/);
 const before = await readSession(page);
 const activate = (button: Locator) => isMobile ? button.tap() : button.press('Enter');
 await activate(await battleTool(page,'#battle-log-open'));
 const dialog = page.getByRole('dialog',{name:'Battle log',exact:true});
 const log = await downloadCombatLog(page,activate);
 expect(log).toMatchObject({
   format:'tactics-guru-combat-log', versions:before.state.versions,
   history:{limit:40,resumed:false,truncated:false},
 });
 expect(log.groups.at(-1)?.entries.at(-1)).toMatchObject({type:'turnStarted'});
 await expect(dialog).toBeVisible();
 await activate(dialog.getByRole('button',{name:'Hide',exact:true}));
 await expect(dialog).toBeHidden();
 expect(await readSession(page)).toEqual(before);
});

async function expectSavedBattle(page: Page, state: BattleState) {
 await expect.poll(async () => {
  const raw = await page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary);
  if (!raw) return null;
  const saved = decodeDungeon(raw);
  return saved.ok ? saved.state.activeBattle : null;
 }).toEqual(state);
}

const quarryTest = test.extend({ pinDungeonSeed:918 });
quarryTest('Quarry Berserker charges once, shows both effects and resumes through victory', {
  tag:'@desktop-chromium-portrait-webkit',
}, async ({page,isMobile})=>{
  test.setTimeout(180_000);
  await page.addInitScript(key=>localStorage.setItem(key,JSON.stringify({version:1,pace:'fast'})),COMBAT_PACE_KEY);
  const activate=(control:Locator)=>isMobile?control.tap():control.click();
  await page.goto('./');
  await activate(page.getByRole('button',{name:'New Game',exact:true}));
  await expect(page.locator('#dungeon-map')).toHaveAttribute('data-biome','quarry');
  const dungeon=await snapshot(page), floor=dungeon.floors[0];
  expect(dungeon.seed).toBe(919);
  const patrol=floor.exploration.pois.find(p=>p.encounterSlot===0)!;
  await walkDungeon(page,poiCell(patrol,floor.descriptor.size??20),isMobile?'touch':'keyboard');
  const game=page.locator('#game');
  await expect(game).toHaveAttribute('data-phase','player',{timeout:15_000});
  const source=dungeonBattle(await snapshot(page))!;
  expect(source.selection).toMatchObject({compositionId:'quarry_berserker'});
  let resumed=false;
  for (let i=0;i<50 && (await snapshot(page)).phase==='battle';i++) {
    const before=await readSession(page);
    const orc=before.state.units.find(u=>u.defId==='orc_berserker')!;
    if (!resumed && orc.recklessExposure) {
      expect(orc.frenzyStacks).toBe(1);
      expect(before.events.filter(e=>e.type==='abilityUsed' && e.abilityId==='ability:reckless_charge')).toHaveLength(1);
      await activate(await battleTool(page,'#battle-party'));
      await activate(page.locator(`#inspect-unit-${orc.id}`));
      const dialog=page.getByRole('dialog');
      await expect(dialog).toContainText('Blood Frenzy 1/3');
      await expect(dialog).toContainText('Reckless Exposure (−2 AC)');
      await activate(page.locator('#inspection-close'));
      await activate(await battleTool(page,'#battle-log-open'));
      await expect(dialog).toContainText('Reckless Charge');
      await expect(dialog).toContainText('Blood Frenzy 1/3');
      await activate(page.locator('#log-close'));
      await expectSavedBattle(page,before.state);
      await page.reload();
      await expectDungeonResumed(page);
      await expect(game).toHaveAttribute('data-phase','player',{timeout:15_000});
      expect((await readSession(page)).state).toEqual(before.state);
      resumed=true;
    }
    await playCommand(page,playerDecision(before.state,source.catalog),before.state,activate);
    await expect.poll(async()=>{
      const saved=await snapshot(page);
      return saved.phase!=='battle' || saved.activeBattle!.commandCount>before.state.commandCount &&
        await game.getAttribute('data-phase')==='player';
    },{timeout:15_000}).toBe(true);
  }
  expect(resumed).toBe(true);
  expect(JSON.parse((await game.getAttribute('data-dungeon-battle-record'))!).state.outcome).toBe('playerWin');
});

const graveyardTest = test.extend({ pinDungeonSeed:128 });
graveyardTest('Graveyard Skeleton Archer fires Bone Arrow and the battle continues after reload', {
  tag:'@desktop-chromium-portrait-webkit',
}, async ({ page, isMobile }, info) => {
  test.setTimeout(180_000);
  await page.addInitScript(key => localStorage.setItem(key,JSON.stringify({ version:1, pace:'fast' })),COMBAT_PACE_KEY);
  await page.goto('./');
  await page.getByRole('button',{ name:'New Game', exact:true }).click();
  await expect(page.locator('#dungeon-map')).toHaveAttribute('data-biome','graveyard');
  const dungeon = await snapshot(page);
  expect(dungeon.seed).toBe(129);
  const floor = dungeon.floors[0];
  const patrol = floor.exploration.pois.find(p => p.encounterSlot === 0)!;
  await walkDungeon(page,poiCell(patrol,floor.descriptor.size ?? 20),isMobile ? 'touch' : 'keyboard');
  const game = page.locator('#game');
  await expect(game).toHaveAttribute('data-phase','player',{ timeout:15_000 });
  const entry = await snapshot(page);
  const source = dungeonBattle(entry)!;
  expect(source.selection).toMatchObject({ biome:'graveyard', compositionId:'graveyard_patrol_1' });
  const archer = source.state.units.find(u => u.defId === 'skeleton_archer')!;
  await (await battleTool(page,'#battle-party')).click();
  await page.locator(`#inspect-unit-${archer.id}`).click();
  const dialog = page.getByRole('dialog');
  for (const detail of ['Bone Arrow deals piercing damage at range 2–4','Takes half piercing damage','Takes double bludgeoning damage',
    'Immune to Weakened','Immune to debuff-tagged statuses']) await expect(dialog).toContainText(detail);
  await page.screenshot({ path:info.outputPath('skeleton-archer-inspection.png') });
  await page.locator('#inspection-close').click();

  let prefix: Command[] | undefined;
  for (let i = 0; i < 80; i++) {
    if ((await snapshot(page)).phase !== 'battle') break;
    await expect(game).toHaveAttribute('data-phase','player',{ timeout:15_000 });
    const before = await readSession(page);
    if (!prefix && before.events.some(e => e.type === 'abilityUsed' && e.unitId === archer.id && e.abilityId === 'ability:bone_arrow')) {
      await (await battleTool(page,'#battle-log-open')).click();
      await expect(page.getByRole('dialog')).toContainText('Bone Arrow');
      await page.locator('#log-close').click();
      prefix = before.replay!.commands.filter((command): command is Command => command.type !== 'undoMove');
      expect(prefix).toHaveLength(before.replay!.commands.length);
      await expectSavedBattle(page,before.state);
      await page.reload();
      await expectDungeonResumed(page);
      await expect(game).toHaveAttribute('data-phase','player',{ timeout:15_000 });
      expect((await readSession(page)).state).toEqual(before.state);
    }
    await playCommand(page,playerDecision(before.state,source.catalog),before.state);
    await expect.poll(async () => {
      const current = await snapshot(page);
      return current.phase !== 'battle' || current.activeBattle!.commandCount > before.state.commandCount &&
        await game.getAttribute('data-phase') === 'player';
    }, { timeout:15_000 }).toBe(true);
  }
  expect(prefix).toBeDefined();
  const record: { state: BattleState; continuation: { commands: Command[]; events: BattleEvent[] } } =
    JSON.parse((await game.getAttribute('data-dungeon-battle-record'))!);
  expect(record.state.outcome).toBe('playerWin');
  let replayed = source.state;
  const events: BattleEvent[] = [];
  for (const command of [...prefix!, ...record.continuation.commands]) {
    const result = dispatch(replayed,command,source.catalog);
    if (!result.ok) throw Error(result.reason);
    replayed = result.state;
    events.push(...result.events);
  }
  expect(record.state).toEqual(replayed);
  expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ type:'damaged',physical:{type:'piercing'} })]));
  expect((await snapshot(page)).floors[0].completed).toBe(1);
});

async function inspectShaman(page: Page) {
 await (await battleTool(page, '#battle-party')).click();
 await page.locator('#inspect-unit-6').click();
 return page.getByRole('dialog');
}

test('resumed Shaman Hex shows the Weakened hero and accuracy penalty', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page }, info) => {
 const errors: string[] = [];
 page.on('pageerror', error => errors.push(error.message));
 const witness = shamanJourney(189);
 const { catalog, state: initial } = dungeonBattle(witness.entry)!;
 let state = initial;
 let lastPlayerTurn: BattleState | undefined;
 for (const command of witness.commands) {
  if (state.units.find(unit => unit.id === state.initiative[state.activeIndex])?.side === 'player') {
   lastPlayerTurn = state;
  }
  const result = dispatch(state, command, catalog);
  if (!result.ok) throw Error(result.reason);
  state = result.state;
  const actor = state.units.find(unit => unit.id === state.initiative[state.activeIndex]);
  const weakened = state.units.find(unit => unit.weakenedBy !== undefined);
  if (actor?.side !== 'player' || !weakened) continue;

  if (!lastPlayerTurn) throw Error('No player turn before the Shaman cast');
  expect(lastPlayerTurn.units.every(unit => unit.weakenedBy === undefined)).toBe(true);
  await openSavedDungeon(page, checkedDungeon(acceptDungeonBattle(witness.entry, lastPlayerTurn)));
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  await expect(async () => {
   const board = await boardReport(page);
   const shaman = board?.units.find((unit: { unitId: string }) => unit.unitId === 'goblin_shaman');
   expect(shaman).toMatchObject({ assetId: 'asset:goblin_shaman_sprite' });
   expect(shaman.anchorError).toBeLessThan(0.001);
  }).toPass();
  await page.screenshot({ path: info.outputPath('shaman-production-board.png') });

  const inspection = await inspectShaman(page);
  for (const detail of ['Weakening Hex range 2–4', 'Heal Goblin range 1–4', 'Fighter #1 50%', 'Ranger #2 45%', 'Mage #3 55%']) {
   await expect(inspection).toContainText(detail);
  }
  await page.screenshot({ path: info.outputPath('shaman-abilities-inspection.png') });
  await page.locator('#inspection-close').click();

  await playCommand(page, playerDecision(lastPlayerTurn, catalog), lastPlayerTurn);
  await expectSavedBattle(page, state);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect((await readSession(page)).events.some(event => event.type === 'saveRolled' && !event.saved)).toBe(true);
  await (await battleTool(page, '#battle-log-open')).click();
  const log = page.getByRole('dialog');
  await expect(log).toContainText('Will save fails');
  await expect(log).toContainText('50% save chance');
  await page.screenshot({ path: info.outputPath('shaman-will-save-log.png') });
  await page.locator('#log-close').click();

  await page.reload();
  await expectDungeonResumed(page);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  const resumed = await readSession(page);
  expect(resumed.state).toEqual(state);
  expect(resumed.events).toEqual([]);
  await (await battleTool(page, '#battle-party')).click();
  await page.locator(`#inspect-unit-${weakened.id}`).click();
  await expect(page.getByRole('dialog')).toContainText('Weakened by Goblin Shaman #6');
  await expect(page.getByRole('dialog')).toContainText('−2 accuracy');
  await page.screenshot({ path: info.outputPath('shaman-weakened-inspection.png') });
  expect(errors).toEqual([]);
  return;
 }
 throw Error('Shaman journey never reached a player turn with a Weakened hero');
});

test('Weakened attack explains the accuracy penalty in the Dungeon preview and log', async ({ page, hasTouch }) => {
 const witness = shamanJourney(189);
 const { catalog, state: initial } = dungeonBattle(witness.entry)!;
 const attack = {type:'useAbility',unitId:1,abilityId:'ability:basic_attack',target:{unitId:6}} as const;
 let state = initial;
 for (const command of witness.commands) {
  if (state.units.find(unit => unit.id === attack.unitId)?.weakenedBy !== undefined && previewAttack(state, attack, catalog).ok) break;
  const result = dispatch(state, command, catalog);
  if (!result.ok) throw Error(result.reason);
  state = result.state;
 }
 const target = state.units.find(unit => unit.id === attack.target.unitId)!;
 expect(state.units.find(unit => unit.id === attack.unitId)?.weakenedBy).toBe(target.id);
 await openSavedDungeon(page, checkedDungeon(acceptDungeonBattle(witness.entry, state)));
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 const activate = async (control: Locator) => {
  if (hasTouch) await control.tap();
  else { await control.focus(); await page.keyboard.press('Enter'); }
 };
 await activate(page.locator('[data-action="basic"]'));
 await page.locator('#battle-target').selectOption(`${target.cell.x},${target.cell.y}`);
 const preview = page.locator('#battle-preview');
 await preview.scrollIntoViewIfNeeded();
 await expect(preview).toBeInViewport();
 await expect(preview).toContainText('attack +2');
 await expect(preview).toContainText('Base accuracy +4 · Weakened −2');
 await activate(page.getByRole('button', {name:'Confirm action'}));
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 await activate(await battleTool(page, '#battle-log-open'));
 await expect(page.locator('#battle-log').getByText(/Fighter #1: .*Base accuracy \+4 · Weakened −2/)).toBeVisible();
});

test('Shaman inspection shows spent Heal Goblin casts and preserves them on reload', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page }, info) => {
 const witness = shamanJourney(189);
 const { catalog, state: initial } = dungeonBattle(witness.entry)!;
 let state = initial;
 let beforeFirstCast: BattleState | undefined;
 let afterFirstCast: BattleState | undefined;
 let exhausted: BattleState | undefined;
 for (const command of witness.commands) {
  const actor = state.units.find(unit => unit.id === state.initiative[state.activeIndex]);
  if (actor?.side === 'player') {
   const remaining = state.units.find(unit => unit.id === 6)?.healGoblinRemaining;
   if (remaining === HEAL_GOBLIN_CAST_LIMIT) beforeFirstCast = state;
   if (remaining === 1) afterFirstCast ??= state;
   if (remaining === 0) {
    exhausted = state;
    break;
   }
  }
  const result = dispatch(state, command, catalog);
  if (!result.ok) throw Error(result.reason);
  state = result.state;
 }

 if (!beforeFirstCast || !afterFirstCast || !exhausted) throw Error('Shaman journey did not reach both Heal Goblin cast checkpoints');

 const openCheckpoint = async (state: BattleState) => {
  await openSavedDungeon(page, checkedDungeon(acceptDungeonBattle(witness.entry, state)));
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 };
 const expectCasts = async (remaining: number, screenshot?: string) => {
  const inspection = await inspectShaman(page);
  await expect(inspection).toContainText(`Heal Goblin: ${remaining}/${HEAL_GOBLIN_CAST_LIMIT} casts remaining`);
  if (screenshot) await page.screenshot({ path: info.outputPath(screenshot) });
  await page.locator('#inspection-close').click();
 };

 await openCheckpoint(beforeFirstCast);
 await expectCasts(HEAL_GOBLIN_CAST_LIMIT);
 await playCommand(page, playerDecision(beforeFirstCast, catalog), beforeFirstCast);
 await expectSavedBattle(page, afterFirstCast);
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 await expectCasts(1, 'shaman-one-cast.png');
 await page.reload();
 await expectDungeonResumed(page);
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 expect((await readSession(page)).state).toEqual(afterFirstCast);
 await expectCasts(1, 'shaman-one-cast-after-continue.png');

 await openCheckpoint(exhausted);
 await expectCasts(0, 'shaman-casts-exhausted.png');
});

test('Hobgoblin formation affects Shield Bash, displaces the hero and survives Continue', { tag: '@desktop-chromium-portrait-webkit' }, async ({ page }) => {
  const fixture = hobgoblinDungeonBoundary();
  await openSavedDungeon(page, fixture.entry);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  await (await battleTool(page, '#battle-party')).click();
  await page.locator('#inspect-unit-4').click();
  await expect(page.getByRole('dialog')).toContainText('Formation Fighting (+1 accuracy)');
  await page.locator('#inspection-close').click();

  await playCommand(page, { type: 'endTurn', unitId: 1 });
  await expect.poll(async () => (await readSession(page)).state.commandCount).toBe(3);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  const session = await readSession(page);
  expect(session.state.units[0].cell).toEqual({ x: 3, y: 5 });
  const saved = await snapshot(page);
  expect(saved.activeBattle).toEqual(session.state);

  await expect.poll(() => page.evaluate(key => {
    const raw = localStorage.getItem(key);
    return raw && JSON.parse(raw).payload.activeBattle;
  }, DUNGEON_KEYS.primary)).toEqual(session.state);
  await page.reload();
  await expectDungeonResumed(page);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect((await snapshot(page)).activeBattle).toEqual(saved.activeBattle);
  expect((await readSession(page)).events).toEqual([]);
});

function fixture(slot: number) {
 const seed = slot === 2 ? 5 : 1;
 const boundary = dungeonVictoryBoundary(seed, slot);
 if (!boundary) throw Error(`Missing legal victory at seed ${seed}, slot ${slot}`);
 return boundary;
}
function declineReward(state: DungeonState) {
 return checkedDungeon(dungeonItem(state, { ...dungeonBoundary(state), type: 'declineReward', offerId: state.offer!.id }));
}
fixedSeedTest('dungeon battle undo survives reload', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 await page.goto('./?game=dungeon&entry=new');
 await walkDungeon(page,undefined,isMobile?'touch':'keyboard');await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 const entry=await snapshot(page);const restored=await playUndo(page,dungeonBattle(entry)!.catalog,isMobile);
 // Returning to player input completes the animation. The save confirmation is the durable boundary.
 await expect(page.locator('#battle-persistence span')).toContainText('Dungeon saved on this device');
 expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).payload.activeBattle,DUNGEON_KEYS.primary)).toEqual(restored);
 await page.reload();await expectDungeonResumed(page);
 await expect(page.locator('#game')).toHaveAttribute('data-phase','player');expect((await readSession(page)).state).toEqual(restored);
 await expect(page.locator('#battle-undo')).toBeDisabled();
});
for (const { biome, label, profileVersion, terrains, materials } of [
 { biome: 'grassland', label: 'Grassland', profileVersion: 'grassland-v1', terrains: ['grass', 'grass_path', 'forest'], materials: [] },
 { biome: 'forest', label: 'Forest', profileVersion: 'forest-v1', terrains: ['grass', 'grass_path', 'forest'], materials: [] },
 { biome: 'ember-wastes', label: 'Ember Wastes', profileVersion: 'ember-wastes-v2', terrains: ['ash', 'lava_flow', 'rubble', 'stone'], materials: ['ash', 'lava'] },
 { biome: 'winter-tundra', label: 'Winter Tundra', profileVersion: 'winter-tundra-v1', terrains: ['ice', 'rubble', 'snow'], materials: [] },
] as const) {
 const seed = Array.from({ length: 128 }, (_, index) => index + 1)
  .find(seed => dungeonBiome(seed, 1, CURRENT_DUNGEON_ENCOUNTER_POLICY) === biome)!;
 const savedGeneratedTest = test.extend({ pinDungeonSeed: seed - 1 });
 savedGeneratedTest(`generated ${label} renders, saves a real action and reloads the same battlefield`, {
  tag: '@desktop-chromium-portrait-webkit',
 }, async ({ page, isMobile }) => {
  const textures = new Set<string>();
  page.on('response', response => {
   const material = /\/textures\/terrain\/runtime\/([a-z]+)-top-down-v1\.png$/.exec(new URL(response.url()).pathname);
   if (response.ok() && material) textures.add(material[1]);
  });
  await page.goto('./');
  await page.getByRole('button', { name: 'New Game', exact: true }).click();
  await expect(page.locator('#dungeon-map')).toHaveAttribute('data-biome', biome);
  await expect.poll(async () => (await snapshot(page)).seed).toBe(seed);
  await walkDungeon(page, undefined, isMobile ? 'touch' : 'keyboard');
  const game = page.locator('#game');
  await expect(game).toHaveAttribute('data-phase', 'player');
  const entry = await snapshot(page);
  expect(entry.battlefield).toMatchObject({ kind: 'generated', biome, profileVersion });
  expect(entry.activeBattle!.mapId).toBe(entry.battlefield!.mapId);
  const map = dungeonBattle(entry)!.catalog.maps[entry.battlefield!.mapId];
  expect(new Set(map.cells.map(cell => cell.terrainId))).toEqual(new Set(terrains));
  for (const material of materials) expect(textures.has(material)).toBe(true);

  await endTurn(page);
  await expect(game).toHaveAttribute('data-phase', 'player');
  await expect.poll(async () => (await snapshot(page)).activeBattle!.commandCount).toBeGreaterThan(entry.activeBattle!.commandCount);
  const saved = await settledDungeonSnapshot(page);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).payload.activeBattle, DUNGEON_KEYS.primary))
   .toEqual(saved.activeBattle);

  await page.reload();
  await expectDungeonResumed(page);
  await expect(game).toHaveAttribute('data-phase', 'player');
  const restored = await snapshot(page);
  expectSameProgress(restored, saved);
  expect(dungeonBattle(restored)!.catalog.maps[restored.battlefield!.mapId]).toEqual(map);
 });
}

savedWetlandsTest('read-only entry, keyboard new dungeon, real action and active resume', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{
  // Record mounts, including nodes inserted and removed before Playwright can poll.
  const mounted=new Set<string>();
  Object.defineProperty(window,'dungeonStartupMounts',{get:()=>[...mounted]});
  new MutationObserver(records=>{
   for(const {addedNodes} of records)for(const node of addedNodes){
    if(!(node instanceof Element))continue;
    const headings=node.matches('h1')?[node]:[...node.querySelectorAll('h1')];
    for(const heading of headings)if(heading.textContent==='Dungeon floors')mounted.add('continuation');
    if(node.matches('#dungeon-map')||node.querySelector('#dungeon-map'))mounted.add('map');
   }
  }).observe(document,{childList:true,subtree:true});
 });
 const mounts=()=>page.evaluate(()=>Reflect.get(window,'dungeonStartupMounts') as string[]);
 const menu=page.locator('#main-menu'),map=page.locator('#dungeon-map'),game=page.locator('#game');
 // The accepted dungeon snapshot can precede the deferred Phaser scene on both entry and resume.
 const expectPlayerBattle=async()=>{
  await expect(game).toHaveAttribute('data-ready','true',{timeout:15_000});
  await expect(game).toHaveAttribute('data-phase','player');
 };
 const resume=page.getByRole('button',{name:'Continue',exact:true});
 await page.goto('./');
 await expect(menu).toBeVisible();await expect(resume).toBeDisabled();
 await page.goto('./?game=dungeon');
 await expect(menu).toBeVisible();await expect(resume).toBeDisabled();
 expect(await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))).toEqual({[COMBAT_CONTROLS_KEY]:'rail'});
 const newGame=page.getByRole('button',{name:'New Game',exact:true});
 await newGame.focus();await page.keyboard.press('Enter');
 await expect(map).toBeVisible();
 const exploration=await snapshot(page);
 expect(exploration.encounterPolicy).toBe(CURRENT_DUNGEON_ENCOUNTER_POLICY);
 await expect(map).toHaveAttribute('data-biome', 'wetlands');
 await page.getByRole('link',{name:'Main menu',exact:true}).click();
 await expect(menu).toBeVisible();await expect(resume).toBeEnabled();
 expect(await mounts()).toEqual([]);
 await page.goto('./?game=dungeon');
 await expect(map).toBeVisible();
 expectSameProgress(await snapshot(page),exploration);
 await page.locator('#dungeon-art').selectOption('legacy-8bit');
 await expect(map.locator('[data-player]')).toHaveCSS('background-image', /wetlands-open\.png/);
 await expect(page.locator('#dungeon-descend')).toHaveCount(0);await expect(page.locator('#dungeon-ascend')).toHaveCount(0);
 const frame=await page.locator('#dungeon-screen').boundingBox();expect(frame!.y).toBe(0);expect(frame!.height).toBe(page.viewportSize()!.height);
 expect(await page.locator('#dungeon-screen').evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
 await page.screenshot({path:test.info().outputPath('floor-entry.png'),fullPage:true});
 await walkDungeon(page,undefined,isMobile?'touch':'keyboard');
 await expectPlayerBattle();
 expect(await mounts()).not.toContain('continuation');
 const shortcutEntry=await snapshot(page);
 const theme = page.locator('#battle-controls audio');
 await expect(page.locator('#dungeon-screen audio')).toHaveCount(0);
 await expect(theme).toHaveAttribute('src','/audio/themes/wetlands.mp3');
 await expect(page.locator('#battle-music-status')).toHaveText('Music playing');
 expect(shortcutEntry.battlefield).toMatchObject({ kind: 'generated', biome: 'wetlands', profileVersion: 'wetlands-v1' });
 await page.locator('canvas').focus();await page.keyboard.press('a');
 await expect(page.locator('[data-action=basic]')).toHaveAttribute('aria-pressed','true');
 await page.keyboard.press('m');await expect(page.locator('#battle-move')).toHaveAttribute('aria-pressed','true');
 expect(await snapshot(page)).toEqual(shortcutEntry);
 await (await battleTool(page, '#battle-party')).focus();
 if(isMobile)await page.locator('#fit-restart').tap();else await page.locator('#fit-restart').click();
 await expect(theme).toHaveJSProperty('paused',true);
 await page.locator('#dungeon-cancel-new').click();await expect(page.locator('#fit-restart')).toBeFocused();
 await expect(theme).toHaveJSProperty('paused',false);
 const before=await snapshot(page),cmd=playerDecision((await readSession(page)).state,dungeonBattle(before)!.catalog);
 await playCommand(page,cmd);await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 const saved=await snapshot(page);
 await page.goto('./');
 await expect(menu).toBeVisible();await expect(resume).toBeEnabled();
 await expect(page.locator('canvas')).toHaveCount(0);
 await page.goto('./?game=dungeon');
 await expectPlayerBattle();
 expect(await mounts()).toEqual([]);
 expect((await readSession(page)).state).toEqual(saved.activeBattle);expect((await readSession(page)).events).toEqual([]);
 await page.screenshot({path:test.info().outputPath('battle-resumed.png')});expect(errors).toEqual([]);
 await expect(theme).toHaveCount(0);
 const control = page.locator('#battle-overflow > summary');
 if (isMobile) await control.tap(); else await control.press('Space');
 await expect(theme).toHaveAttribute('src','/audio/themes/wetlands.mp3');
 await expect(page.locator('#battle-music-status')).toHaveText('Music playing');
 const mute = page.getByRole('button',{name:'Mute music'});
 if (isMobile) await mute.tap(); else await mute.press('Space');
 await expect(theme).toHaveCount(0);
 await expect(page.locator('#battle-sound')).toHaveAttribute('aria-pressed','true');
 expect((await readSession(page)).state).toEqual(saved.activeBattle);
});
const cutsceneTest = test.extend({ routineCutscenes: true });
function watchCutsceneRequests(page: Page) {
 const requests: string[] = [];
 page.on('request', request => {
  const path = new URL(request.url()).pathname;
  if (path.includes('/cutscenes/')) requests.push(path.split('/').at(-1)!);
 });
 return requests;
}

for (const mode of ['skip', 'complete', 'disabled', 'reduced', 'missing', 'autoplay blocked', 'tab preference', 'slow', 'stalled', 'hidden'] as const) {
 cutsceneTest(`dungeon victory cutscene: ${mode} preserves the earned loot`, async ({page,isMobile}) => {
  cutsceneTest.setTimeout(45000);
  const battle = dungeonGroundVictoryBoundary(1);
  if (!battle) throw Error('Missing legal ground-loot victory boundary');
  const requests = watchCutsceneRequests(page);
  const clip = page.locator('video.cutscene-video');
  const skip = page.getByRole('button', {name:'Skip cutscene'});
  if (mode === 'missing') await page.route('**/cutscenes/*.mp4', route => route.fulfill({status:404}));
  // A slow clip is held until the test releases it; a stalled clip never responds.
  let clipRequested = () => {}, releaseClip = () => {};
  const requested = new Promise<void>(resolve => { clipRequested = resolve; });
  const released = new Promise<void>(resolve => { releaseClip = resolve; });
  if (mode === 'slow' || mode === 'stalled' || mode === 'hidden') await page.route('**/cutscenes/*.mp4', async route => {
   clipRequested();
   if (mode === 'stalled') return;
   await released;
   await route.continue().catch(() => {});
  });
  if (mode === 'autoplay blocked') await page.addInitScript(() => {
   const play = HTMLMediaElement.prototype.play;
   HTMLMediaElement.prototype.play = function () {
    if (!this.matches('video.cutscene-video')) return play.call(this);
    document.documentElement.dataset.cutsceneAutoplayBlocked = 'true';
    return Promise.reject(new DOMException('Autoplay denied', 'NotAllowedError'));
   };
  });
  await page.emulateMedia({reducedMotion:mode === 'reduced' ? 'reduce' : 'no-preference'});
  if (mode === 'tab preference') {
   await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (storageKey, value) {
     if (this === localStorage && storageKey === key && !sessionStorage.getItem('test-allow-cutscene-save')) {
      throw new DOMException('Preference write denied', 'QuotaExceededError');
     }
     setItem.call(this,storageKey,value);
    };
   }, ROUTINE_CUTSCENES_KEY);
   const encoded = encodeDungeon(battle.snapshot);
   if (!encoded.ok) throw Error(encoded.reason);
   await openDungeonWithStorage(page,{[DUNGEON_KEYS.primary]:encoded.text},'./');
   const settings = page.getByRole('button',{name:'Settings',exact:true});
   const toggle = page.getByRole('checkbox',{name:'Play routine cutscenes'});
   await settings.click();
   await expect(toggle).toBeChecked();
   await toggle.uncheck();
   await expect(page.getByText('Your cutscene preference applies in this tab.')).toBeVisible();
   await page.reload();
   await settings.click();
   await expect(toggle).not.toBeChecked();
   await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
   await page.getByRole('button',{name:'Continue',exact:true}).click();
   await expectDungeonResumed(page);
  } else await openSavedDungeon(page,battle.snapshot);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  const autoCollect = mode === 'skip';
  if (mode === 'skip') {
   const tools = page.locator('#battle-overflow > summary');
   const toggle = () => isMobile ? tools.tap() : tools.press('Space');
   await toggle();
   await expect(page.locator('#battle-music-status')).toHaveText('Music playing');
   await toggle();
  }
  await page.evaluate(({cutsceneKey,lootKey,enabled,autoCollect}) => {
   if (enabled !== null) localStorage.setItem(cutsceneKey,enabled ? 'on' : 'off');
   localStorage.setItem(lootKey,autoCollect ? 'on' : 'off');
   document.addEventListener('ended', event => {
    if (event.target instanceof HTMLVideoElement && event.target.matches('.cutscene-video')) {
     document.documentElement.dataset.cutsceneEnded = 'true';
    }
   },true);
   // Record the clip source when the cutscene first enters the page.
   new MutationObserver(records => {
    for (const node of records.flatMap(record => [...record.addedNodes])) {
     if (node instanceof HTMLVideoElement && node.matches('.cutscene-video')) {
      document.documentElement.dataset.cutsceneInitialSource = node.getAttribute('src') ?? 'none';
     }
    }
   }).observe(document.body,{childList:true,subtree:true});
  },{cutsceneKey:ROUTINE_CUTSCENES_KEY,lootKey:AUTO_COLLECT_LOOT_KEY,enabled:mode === 'tab preference' ? null : mode !== 'disabled',autoCollect});
  await playCommand(page,battle.command);
  if (mode === 'slow' || mode === 'stalled' || mode === 'hidden') {
   // The battle has ended while the clip downloads, but no empty cutscene is shown.
   await requested;
   await expect(page.locator('#game')).toHaveAttribute('data-phase','ended');
   // One-shot checks: polling would wait out the startup limit and hide an empty cutscene.
   expect(await page.locator('html').getAttribute('data-cutscene-initial-source')).toBeNull();
   expect(await skip.count()).toBe(0);
   expect(await page.locator('#dungeon-map').isVisible()).toBe(false);
  }
  if (mode === 'hidden') {
   // Dispatch the same lifecycle events as a quick switch to another tab and back.
   await page.evaluate(() => {
    for (const hidden of [true, false]) {
     Object.defineProperty(document, 'hidden', {configurable:true, value:hidden});
     document.dispatchEvent(new Event('visibilitychange'));
    }
    Reflect.deleteProperty(document, 'hidden');
   });
  }
  if (mode === 'slow' || mode === 'hidden') releaseClip();
  if (mode === 'stalled') {
   // A dialog opened during the wait keeps ownership when the download gives up.
   const abandoned = page.waitForEvent('requestfailed', request => request.url().includes('/cutscenes/'));
   await page.getByRole('button',{name:'Save recovery',exact:true}).click();
   const close = page.locator('#dungeon-close-recovery');
   await expect(close).toBeVisible();
   await abandoned;
   await expect(close).toBeVisible();
   expect(await page.locator('html').getAttribute('data-cutscene-initial-source')).toBeNull();
   expect(await page.locator('#dungeon-map').isVisible()).toBe(false);
   await close.click();
  }
  if (mode === 'skip' || mode === 'complete' || mode === 'slow') {
   await expect(skip).toBeFocused();
   await expect(page.locator('.music-controls audio')).toHaveCount(0);
   await expect(page.locator('html')).toHaveAttribute('data-cutscene-initial-source',/^blob:/);
   await expect.poll(() => clip.evaluate(video => (video as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
   await expect(page.locator('#dungeon-map')).toBeHidden();
   if (mode === 'slow') {
    await expect.poll(() => clip.evaluate(video => (video as HTMLVideoElement).currentTime)).toBeGreaterThan(0.3);
    await page.screenshot({path:cutsceneTest.info().outputPath('playing-cutscene.png')});
   }
   if (mode === 'skip' || mode === 'slow') {
    if (isMobile) await skip.tap();
    else await page.keyboard.press('Enter');
   } else {
    await expect(page.locator('html')).toHaveAttribute('data-cutscene-ended','true');
   }
  }
  await expect(page.locator('#dungeon-map')).toBeVisible();
  await expect(clip).toHaveCount(0);
  if (mode === 'autoplay blocked') await expect(page.locator('html')).toHaveAttribute('data-cutscene-autoplay-blocked','true');
  if (mode === 'stalled' || mode === 'hidden') {
   expect(await page.locator('html').getAttribute('data-cutscene-initial-source')).toBeNull();
  }
  if (mode === 'stalled') await page.screenshot({path:cutsceneTest.info().outputPath('stalled-cutscene-result.png')});
  expect([...requests]).toEqual(mode === 'disabled' || mode === 'reduced' || mode === 'tab preference' ? [] : ['victory.mp4']);
  if (mode === 'skip') {
   await expect(page.locator('#dungeon-music-status')).toHaveText('Music playing');
   await expect(page.locator('.music-controls audio')).toHaveCount(1);
  }
  const entry = battle.snapshot.encounterEntry!;
  await expect.poll(async () => (await snapshot(page)).floors[0]).toMatchObject({
   completed:1,position:autoCollect ? entry.contact : entry.origin,
   loot:[{slot:entry.slot,cell:entry.contact,remaining:autoCollect ? 0 : 1}],
  });
  const notice = page.locator('.dungeon-status');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Victory! Encounter cleared.');
  const settled = (await snapshot(page)).floors[0];
  requests.length = 0;
  await page.reload();
  await expectDungeonResumed(page);
  await expect(page.locator('#dungeon-map')).toBeVisible();
  await expect(clip).toHaveCount(0);
  expect((await snapshot(page)).floors[0]).toEqual(settled);
  expect(requests.length).toBe(0);
  if (mode === 'tab preference') {
   await page.evaluate(() => sessionStorage.setItem('test-allow-cutscene-save','yes'));
   await page.getByRole('link',{name:'Main menu',exact:true}).click();
   const settings = page.getByRole('button',{name:'Settings',exact:true});
   const toggle = page.getByRole('checkbox',{name:'Play routine cutscenes'});
   await settings.click();
   await expect(toggle).not.toBeChecked();
   await toggle.check();
   const saved = await page.evaluate(key => [localStorage.getItem(key), sessionStorage.getItem(key)],ROUTINE_CUTSCENES_KEY);
   expect(saved).toEqual(['on',null]);
   await page.reload();
   await settings.click();
   await expect(toggle).toBeChecked();
  }
 });
}

for (const mode of ['skip', 'disabled', 'reload'] as const) {
 cutsceneTest(`dungeon defeat cutscene: ${mode} reaches the main menu summary`, async ({page,isMobile}) => {
  cutsceneTest.setTimeout(45000);
  const battle = dungeonDefeatBoundary(28);
  const requests = watchCutsceneRequests(page);
  const clip = page.locator('video.cutscene-video');
  const skip = page.getByRole('button',{name:'Skip cutscene'});
  await page.emulateMedia({reducedMotion:'no-preference'});
  await openSavedDungeon(page,battle.snapshot);
  await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
  await page.evaluate(({key,enabled}) => localStorage.setItem(key,enabled ? 'on' : 'off'),
   {key:ROUTINE_CUTSCENES_KEY,enabled:mode !== 'disabled'});
  await playCommand(page,battle.command);
  if (mode !== 'disabled') {
   await expect(page.getByRole('dialog',{name:'Defeat',exact:true})).toBeVisible();
   await expect(skip).toBeFocused();
   await expect.poll(() => clip.evaluate(video => (video as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
   if (mode === 'reload') {
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).payload.phase,
     DUNGEON_KEYS.primary)).toBe('defeat');
    expect([...requests]).toEqual(['defeat.mp4']);
    requests.length = 0;
    await page.reload();
    await expectDungeonResumed(page);
   } else if (isMobile) await skip.tap();
   else await page.keyboard.press('Enter');
  }
  const result = page.locator('#dungeon-screen');
  await expect(result.getByRole('heading',{name:'Dungeon defeat',exact:true})).toBeVisible();
  await expect(result.getByRole('button',{name:'Export combat log',exact:true})).toBeEnabled();
  if (mode === 'reload') {
   const log = await downloadCombatLog(page, button => isMobile ? button.tap() : button.press('Enter'));
   expect(log.groups.at(-1)?.entries.at(-1)).toMatchObject({
    type:'battleEnded', result:{outcome:'playerLoss'}, text:'Defeat',
   });
  }
  const proceed = result.getByRole('button',{name:'Continue',exact:true});
  if (isMobile) await proceed.tap();
  else await proceed.click();
  const summary = page.getByRole('dialog',{name:'Dungeon defeat',exact:true});
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('Active playtime');
  await expect(clip).toHaveCount(0);
  expect([...requests]).toEqual(mode === 'skip' ? ['defeat.mp4'] : []);
  await expect.poll(() => historyRows(page)).toMatchObject([{id:battle.snapshot.id,outcome:'defeat'}]);
  if (mode === 'reload') {
   await page.reload();
   await expect(page.locator('#main-menu')).toBeVisible();
   await expect(summary).toHaveCount(0);
   expect(await historyRows(page)).toMatchObject([{id:battle.snapshot.id,outcome:'defeat'}]);
  }
 });
}

for (const mode of ['recovers the result', 'keeps a replacement save', 'rejects a different defeat', 'accepts an identical concurrent save', 'rechecks after writer admission is denied'] as const) {
 cutsceneTest(`dungeon defeat cutscene: reload with a pending save ${mode}`,
  { tag: '@desktop-chromium-portrait-webkit' }, async ({page,isMobile}) => {
   cutsceneTest.setTimeout(45000);
   const battle = dungeonDefeatBoundary(28);
   const requests = watchCutsceneRequests(page);
   const holder = await page.context().newPage();
   if (mode === 'rechecks after writer admission is denied') {
    await page.addInitScript(key => {
     const prototype = Object.getPrototypeOf(navigator.locks) as LockManager;
     prototype.request = new Proxy(prototype.request, {apply(target, locks, args) {
      if (args[0] !== key || !args[1]?.ifAvailable) return Reflect.apply(target, locks, args);
      return Reflect.apply(target, locks, [args[0],args[1],(lock: Lock | null) => {
       if (!lock) document.documentElement.dataset.defeatWriterDenied = 'true';
       return args[2](lock);
      }]);
     }});
    },DUNGEON_KEYS.primary+':writer');
   }
   try {
    await holder.goto('./');
    await page.bringToFront();
    await page.emulateMedia({reducedMotion:'no-preference'});
    await openSavedDungeon(page,battle.snapshot);
    await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
    await holder.evaluate(key => new Promise<void>(acquired => {
     void navigator.locks.request(key, () => new Promise<void>(release => {
      window.addEventListener('release-defeat-save', () => release(), {once:true});
      acquired();
     }));
    }),mode === 'rechecks after writer admission is denied' ? DUNGEON_KEYS.primary+':writer' : DUNGEON_KEYS.primary);

    await playCommand(page,battle.command);
    const clip = page.locator('video.cutscene-video');
    // A clip that does not start within two seconds closes by itself. The pending save does not depend on playback.
    await expect(page.getByRole('dialog',{name:'Defeat',exact:true})).toBeVisible();
    const savedPhase = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).payload.phase,DUNGEON_KEYS.primary);
    expect(await savedPhase()).toBe('battle');
    const defeated = await snapshot(page);
    expect(defeated.phase).toBe('defeat');
    expect([...requests]).toEqual(['defeat.mp4']);
    requests.length = 0;

    const commitFromOtherTab = async (state: DungeonState) => {
     const encoded = encodeDungeon(state);
     if (!encoded.ok) throw Error(encoded.reason);
     if (mode === 'accepts an identical concurrent save') {
      await expect.poll(() => page.evaluate(async key => {
       const {held, pending} = await navigator.locks.query();
       const writer = held?.find(lock => lock.name === key + ':writer');
       return !!writer && pending?.some(lock => lock.name === key && lock.clientId === writer.clientId);
      },DUNGEON_KEYS.primary)).toBe(true);
      await holder.evaluate(({key,text}) => localStorage.setItem(key,text),{key:DUNGEON_KEYS.primary,text:encoded.text});
      // Lock handoff can precede cross-tab storage visibility. The queued retry must
      // see the other tab's exact defeat before it can acknowledge it without rotating backup.
      await expect.poll(() => page.evaluate(key => localStorage.getItem(key),DUNGEON_KEYS.primary)).toBe(encoded.text);
      await holder.evaluate(() => window.dispatchEvent(new Event('release-defeat-save')));
     } else {
      await holder.evaluate(({key,text}) => {
       localStorage.setItem(key,text);
       window.dispatchEvent(new Event('release-defeat-save'));
      },{key:DUNGEON_KEYS.primary,text:encoded.text});
     }
     return encoded.text;
    };
    const result = page.locator('#dungeon-screen');
    if (mode === 'keeps a replacement save') {
     await commitFromOtherTab(freshDungeon('replacement-after-defeat',13));
     await page.reload();
     await expectDungeonResumed(page);
     await expect(page.locator('#dungeon-map')).toBeVisible();
     expect((await snapshot(page)).id).toBe('replacement-after-defeat');
     expect(await savedPhase()).toBe('ready');
    } else if (mode === 'rejects a different defeat') {
     const other = {...defeated, stats:{...defeated.stats!, enemiesKilled:defeated.stats!.enemiesKilled+1}};
     const saved = await commitFromOtherTab(other);
     await page.reload();
     await expect(page.locator('#main-menu')).toBeVisible();
     await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeDisabled();
     await expect(page.getByRole('button',{name:'Export combat log',exact:true})).toHaveCount(0);
     expect(await page.evaluate(key => localStorage.getItem(key),DUNGEON_KEYS.primary)).toBe(saved);
    } else {
     await page.reload();
     await expectDungeonResumed(page);
     await expect(result.getByRole('heading',{name:'Dungeon defeat',exact:true})).toBeFocused();
     expect(await snapshot(page)).toEqual(defeated);
     expect(await savedPhase()).toBe('battle');
     const activate = (button: Locator) => isMobile ? button.tap() : button.press('Enter');
     const log = await downloadCombatLog(page,activate);
     expect(log.groups.at(-1)?.entries.at(-1)).toMatchObject({
      type:'battleEnded',result:{outcome:'playerLoss'},text:'Defeat',
     });
     const proceed = result.getByRole('button',{name:'Continue',exact:true});
     if (mode === 'accepts an identical concurrent save' || mode === 'rechecks after writer admission is denied') {
      if (mode === 'rechecks after writer admission is denied') {
       await expect(page.locator('html')).toHaveAttribute('data-defeat-writer-denied','true');
      }
      const rollback = await page.evaluate(key => localStorage.getItem(key),DUNGEON_KEYS.backup);
      const saved = await commitFromOtherTab(defeated);
      const warnings: string[] = [];
      page.on('dialog', async dialog => { warnings.push(dialog.message()); await dialog.accept(); });
      await activate(proceed);
      await expect(page.getByRole('dialog',{name:'Dungeon defeat',exact:true})).toBeVisible();
      expect(warnings).toEqual([]);
      const slots = await page.evaluate(keys => [localStorage.getItem(keys.primary),localStorage.getItem(keys.backup)],DUNGEON_KEYS);
      expect(slots).toEqual([saved,rollback]);
     } else {
      await activate(proceed);
      await expect(page.locator('#main-menu')).toHaveCount(0);
      await holder.evaluate(() => window.dispatchEvent(new Event('release-defeat-save')));
      await expect(page.getByRole('dialog',{name:'Dungeon defeat',exact:true})).toBeVisible();
     }
     expect(await savedPhase()).toBe('defeat');
     await expect.poll(() => historyRows(page)).toMatchObject([{id:battle.snapshot.id,outcome:'defeat'}]);
    }
    await expect(clip).toHaveCount(0);
    expect(requests.length).toBe(0);
   } finally { await holder.close(); }
 });
}

test('legal guardian reward, travel reload, backtracking and isolated saves', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 test.setTimeout(180000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const slot=2;
 const f=fixture(slot);writeFileSync(test.info().outputPath(`legal-boundary-${slot}.json`),JSON.stringify(f));
 await openSavedDungeon(page,f.snapshot);await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 await (await battleTool(page, '#battle-party')).click();
 await page.locator('#inspect-unit-1').click();
 await expect(page.getByRole('dialog')).toContainText('Second Wind 1/1');
 await page.locator('#inspection-close').click();
 await expect(page.locator('#dungeon-progress')).not.toBeVisible();
 await playCommand(page,f.command);await expect(page.locator('#dungeon-screen')).toBeVisible({ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
 const s=await snapshot(page),result=dispatch(f.snapshot.activeBattle!,f.command,dungeonBattle(f.snapshot)!.catalog);expect(result.ok).toBe(true);
 if(result.ok){const expected=acceptDungeonBattle(f.snapshot,result.state);expect(expected.ok).toBe(true);if(expected.ok){expect(s).toEqual({...expected.state,stats:expect.objectContaining({coverage:'since-upgrade',enemiesKilled:1,movesTaken:0})});expect(s.stats?.boundary).toEqual({battle:slot,command:result.state.commandCount});}}
 const rewards=page.getByRole('region',{name:'Rewards',exact:true});
 const progress=page.locator('#dungeon-encounter-progress'),stairs=page.locator('#dungeon-stair-descend');
 const status=page.locator('.dungeon-status');
 await expect(progress).toHaveText(`Encounters: ${slot+1} / 3 cleared`);
 await expect(stairs).toHaveText('Downstairs: locked · resolve reward');
 await expect(page.locator('#dungeon-stair-ascend')).toHaveText('Upstairs: unavailable on floor 1');
 await expect(rewards).toBeInViewport({ratio:1});
 await expect(status).toContainText('Dungeon saved on this device');
 const exportName = 'Export last battle log';
 const terminalLog = await downloadCombatLog(page,button=>isMobile?button.tap():button.press('Enter'),exportName);
 expect(terminalLog.groups.at(-1)?.entries.at(-1)).toMatchObject({
   type:'battleEnded', result:{outcome:'playerWin'}, text:'Victory',
 });
 await page.reload();await expectDungeonResumed(page);expectSameProgress(await snapshot(page),s);
 await expect(page.getByRole('button',{name:exportName,exact:true})).toHaveCount(0);
 await expect(progress).toHaveText(`Encounters: ${slot+1} / 3 cleared`);
 await expect(stairs).toHaveText('Downstairs: locked · resolve reward');
 await page.screenshot({path:test.info().outputPath(`floor-progress-reward-${slot}.png`),fullPage:true});
 await expect(rewards).toBeInViewport({ratio:1});
 await expect(page.locator('#dungeon-map').getByText('↓',{exact:true})).toHaveCount(0);
 for(const direction of ['north','east','south','west'])await expect(page.locator(`#dungeon-step-${direction}`)).toBeDisabled();
 const claim=rewards.getByRole('button',{name:/^Claim /}).first();
 const item=(await claim.textContent())!.replace(/^Claim /,'');
 const choose=async()=>{if(isMobile)await claim.tap();else await claim.click();};
 await choose();await expect(page.locator('#battle-dialog-message')).toHaveText(`Claim ${item} and unlock descent?`);
 await page.locator('#dungeon-item-cancel').click();expectSameProgress(await settledDungeonSnapshot(page),s);
 await choose();await page.locator('#dungeon-item-confirm').click();
 const claimed=await acceptedDungeonSnapshot(page,s);
 await expect(status).toContainText('Dungeon saved on this device');
 await expect(progress).toHaveText(`Encounters: ${slot+1} / 3 cleared`);
 await expect(stairs).toHaveText('Downstairs: unlocked · walk onto the stairs');
 await expect(stairs).toBeVisible();
 await page.reload();await expectDungeonResumed(page);expectSameProgress(await snapshot(page),claimed);
 await expect(rewards).toHaveCount(0);
 await page.evaluate(()=>localStorage.setItem('tactics-guru:phaser:run:primary:v1','preserved-short-run'));
 await walkDungeon(page,s.floors[s.depth-1].descriptor.downstairs,isMobile?'touch':'keyboard');expect((await snapshot(page)).depth).toBe(2);const second=await snapshot(page);
 await expect(progress).toHaveText('Encounters: 0 / 3 cleared');
 await expect(stairs).toHaveText('Downstairs: locked · clear 3 more encounters');
 await expect(page.locator('#dungeon-stair-ascend')).toContainText('Upstairs: available');
 await page.screenshot({path:test.info().outputPath('automatic-descent.png'),fullPage:true});
 await page.reload();await expectDungeonResumed(page);expectSameProgress(await snapshot(page),second);
 await expect(progress).toHaveText('Encounters: 0 / 3 cleared');
 await reenterDungeonStair(page,'ascend');const returned=await snapshot(page);expect(returned.depth).toBe(1);expect(returned.floors[0].completed).toBe(3);expect(returned.ownership).toEqual(second.ownership);expect(returned.floors[0].position).toBe(returned.floors[0].descriptor.downstairs);
 await expect(progress).toHaveText('Encounters: 3 / 3 cleared');
 await expect(stairs).toHaveText('Downstairs: unlocked · Step off the downstairs and back onto it to descend.');
 await page.reload();await expectDungeonResumed(page);expectSameProgress(await snapshot(page),returned);
 await expect(progress).toHaveText('Encounters: 3 / 3 cleared');
 await expect(page.locator('#dungeon-start-encounter')).toHaveCount(0);await reenterDungeonStair(page,'descend');const revisited=await snapshot(page);expect(revisited.floors.map(f=>f.descriptor)).toEqual(second.floors.map(f=>f.descriptor));expect(revisited.floors.map(f=>f.completed)).toEqual(second.floors.map(f=>f.completed));
 expect((await snapshot(page)).depth).toBe(2);expect((await snapshot(page)).party).toEqual(second.party);expect((await snapshot(page)).ownership).toEqual(second.ownership);
 expect(await page.evaluate(()=>localStorage.getItem('tactics-guru:phaser:run:primary:v1'))).toBe('preserved-short-run');
 await page.screenshot({path:test.info().outputPath('floor-two-revisited.png'),fullPage:true});
 expect(errors).toEqual([]);
});
test('corrupt bytes stay exportable and uncertain travel requires explicit recovery', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 // Keep elapsed playtime from changing the fixture during refused travel.
 await page.addInitScript(()=>{document.hasFocus=()=>false;});
 test.setTimeout(90000);const f=fixture(2),result=dispatch(f.snapshot.activeBattle!,f.command,dungeonBattle(f.snapshot)!.catalog);if(!result.ok)throw Error('fixture failed');
 const cleared=acceptDungeonBattle(f.snapshot,result.state);if(!cleared.ok)throw Error(cleared.reason);
 const approach=atStairApproach(declineReward(cleared.state));await openSavedDungeon(page,approach);
 await page.evaluate(key=>{
  const write=Storage.prototype.setItem;
  Storage.prototype.setItem=function(k,v){
   write.call(this,k,v);
   if(k===key&&JSON.parse(v).payload.depth===2){
    Storage.prototype.setItem=write;
    throw Error('uncertain travel write');
   }
  };
 },DUNGEON_KEYS.primary);
 const stairs=page.locator(`#dungeon-map [data-cell="${approach.floors[0].descriptor.downstairs}"]`);
 if(isMobile)await stairs.tap();else await stairs.click();
 await expect(page.locator('.dungeon-status')).toContainText('Travel not published');
 expect((await snapshot(page)).depth).toBe(approach.depth);
 await page.getByRole('button',{name:'Save recovery',exact:true}).click();await page.locator('#dungeon-continue-primary').click();expect((await snapshot(page)).depth).toBe(2);
 await page.evaluate(key=>localStorage.setItem(key,'broken save bytes'),DUNGEON_KEYS.primary);await page.reload();
 await page.getByRole('button',{name:'Save recovery',exact:true}).click();
 const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Export primary save',exact:true}).click();
 const download=await downloadPromise,file=await download.path();expect(file).not.toBeNull();
 expect(readFileSync(file!,'utf8')).toBe('broken save bytes');
 expect(await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary)).toBe('broken save bytes');
 await page.getByRole('button',{name:'Save recovery',exact:true}).click();await page.locator('#dungeon-remove-primary').click();await page.locator('#dungeon-remove-cancel').click();
 expect(await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary)).toBe('broken save bytes');
});

test('declining a dungeon reward preserves inventory and updates stair progress', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 const initial=dungeonCapacityFixture();await openSavedDungeon(page,initial);
 const progress=page.locator('#dungeon-encounter-progress'),stairs=page.locator('#dungeon-stair-descend');
 await expect(progress).toHaveText('Encounters: 1 / 3 cleared');
 await expect(stairs).toHaveText('Downstairs: locked · resolve reward');
 const viewport=page.viewportSize()!;
 const rewards=page.getByRole('region',{name:'Rewards',exact:true});
 for(const size of [{width:393,height:852},{width:740,height:360}]){
  await page.setViewportSize(size);
  await page.screenshot({path:test.info().outputPath(`saved-reward-choice-${size.width}x${size.height}.png`)});
  await expect(rewards).toBeInViewport({ratio:1});
 }
 await page.setViewportSize(viewport);
 const decline=page.getByRole('button',{name:'Decline reward',exact:true});
 const activate=async()=>{if(isMobile)await decline.tap();else await decline.press('Enter');};
 await activate();await page.locator('#dungeon-item-cancel').click();
 expect(await settledDungeonSnapshot(page)).toEqual(initial);
 await activate();await page.locator('#dungeon-item-confirm').click();
 await expect(progress).toHaveText('Encounters: 1 / 3 cleared');
 await expect(stairs).toHaveText('Downstairs: locked · clear 2 more encounters');
 await expect(rewards).toHaveCount(0);
 await expect(page.locator('.dungeon-status')).toContainText('Dungeon saved on this device');

});

test('confirmed charm discard frees full capacity without cancelling or duplicating the pending reward', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 const initial=dungeonCapacityFixture();await openSavedDungeon(page,initial);
 const rewards=page.getByRole('region',{name:'Rewards',exact:true});
 const manage=rewards.getByRole('button',{name:'Manage owned items',exact:true});
 const inventory=page.locator('#dungeon-inventory');
 const saved=await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary);
 await expect(rewards).toContainText('Equipment inventory is full');
 for (const choice of await rewards.getByRole('button',{name:/^Claim /}).all())
   await expect(choice).toHaveAccessibleDescription(/.+/);
 await expect(inventory).toHaveJSProperty('open',false);
 await rewards.getByRole('button',{name:/^Claim /}).first().click();
 await page.locator('#dungeon-item-confirm').click();
 await expect(page.locator('.dungeon-status')).toContainText('Choice refused: capacity');
 expect(await snapshot(page)).toEqual(initial);
 expect(await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary)).toBe(saved);
 if(isMobile)await manage.tap();else await manage.press('Enter');
 await expect(inventory).toHaveJSProperty('open',true);
 await expect(inventory.locator('summary')).toBeFocused();
 const target=initial.ownership.equipment[0].instanceId;
 const discard=()=>page.locator(`[data-instance-id="${target}"]`).getByRole('button',{name:'Discard Warding Charm',exact:true});
 for(const cancellation of ['Cancel','Escape']){
  if(isMobile)await discard().tap();else await discard().click();
  await expect(page.getByRole('dialog')).toContainText('unequip it from fighter');await expect(page.locator('#dungeon-discard-cancel')).toBeFocused();
  if(cancellation==='Cancel'){await page.screenshot({path:test.info().outputPath('discard-confirmation.png')});await page.locator('#dungeon-discard-cancel').click();}else await page.keyboard.press('Escape');
  expect(await settledDungeonSnapshot(page)).toEqual(initial);expect(await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary)).toBe(saved);
 }
 await discard().click();await page.locator('#dungeon-discard-confirm').click();
 const disposed=await acceptedDungeonSnapshot(page,initial);
 await expect(manage).toHaveCount(0);
 await expect(page.locator('#dungeon-descend')).toHaveCount(0);
 await page.reload();await expectDungeonResumed(page);expect(await snapshot(page)).toEqual(disposed);
 await page.getByRole('button',{name:/^Claim /}).first().click();await page.locator('#dungeon-item-confirm').click();
 const claimed=await acceptedDungeonSnapshot(page,disposed);
 await expect(rewards).toHaveCount(0);
 const savedClaim=await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary);
 expect(savedClaim).not.toBeNull();
 const decoded=decodeDungeon(savedClaim!);if(!decoded.ok)throw Error(decoded.reason);
 expectSameProgress(decoded.state,claimed);
 await page.screenshot({path:test.info().outputPath('discard-capacity-recovered.png'),fullPage:true});
 await openDungeonInventory(page);
 await page.getByRole('button',{name:/^Discard /}).first().click();await page.locator('#dungeon-discard-confirm').click();
 const prepared=await acceptedDungeonSnapshot(page,claimed);expect(prepared.phase).toBe('ready');expect(prepared.ownership.equipment).toHaveLength(5);
});

const reviveKitEffect = 'Revive a fallen hero at 35% HP (rounded down, minimum 1)';

function reviveKitReward(seed: number) {
 const witness = dungeonVictoryBoundary(seed);
 if (!witness) throw Error('Missing victory witness');
 const { snapshot: entry, command } = witness;
 const result = dispatch(entry.activeBattle!, command, dungeonBattle(entry)!.catalog);
 if (!result.ok) throw Error(result.reason);
 const victory = checkedDungeon(acceptDungeonBattle(entry, result.state));
 if (!victory.offer?.options.some(option => option.itemId === 'item:revive_kit')) throw Error('Missing Revive Kit reward');
 return victory;
}

test('Dungeon explains an owned Revive Kit when everyone is standing', { tag: '@desktop-chromium-portrait-webkit' }, async ({page}) => {
 const victory = reviveKitReward(5);
 expect(victory.party.every(hero => hero.hp > 0)).toBe(true);
 const owned = checkedDungeon(dungeonItem(victory, {
   ...dungeonBoundary(victory), type: 'claimReward', offerId: victory.offer!.id, itemId: 'item:revive_kit',
 }));
 await openSavedDungeon(page, owned);
 await openDungeonInventory(page);
 const inventory = page.locator('#dungeon-inventory');
 await expect(inventory.getByText(reviveKitEffect, { exact: true })).toBeVisible();
 await expect(inventory.getByRole('button', { name: 'Use Revive Kit', exact: true })).toBeDisabled();
});

test('a claimed Revive Kit restores a fallen dungeon hero across Continue', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 const victory = reviveKitReward(13);
 expect(victory.party.find(hero => hero.heroId === 'mage')?.hp).toBe(0);
 await openSavedDungeon(page,victory);
 const mageHealth = page.locator('meter[aria-label="Mage health"]');
 await expect(mageHealth).toHaveAttribute('aria-valuetext','0 of 11 hit points, defeated');
 await expect(page.locator('#dungeon-hero-mage')).toBeEnabled();
 const activate=async(name:string)=>{const button=page.getByRole('button',{name,exact:true});if(isMobile)await button.tap();else await button.click();};
 const rewards = page.getByRole('region', { name: 'Rewards', exact: true });
 await expect(rewards.getByText(reviveKitEffect, { exact: true })).toBeVisible();
 await expect(rewards.getByRole('button', { name: 'Claim Revive Kit', exact: true })).toHaveAccessibleDescription(reviveKitEffect);
 await activate('Claim Revive Kit');await activate('Confirm');
 await openDungeonInventory(page);
 const inventory = page.locator('#dungeon-inventory');
 await expect(inventory.getByText(reviveKitEffect, { exact: true })).toBeVisible();
 await expect(inventory.getByRole('combobox',{name:'Revive Kit target'})).toHaveValue('mage');
 await activate('Use Revive Kit');
 await expect(page.getByRole('dialog')).toContainText('mage will have 3/11 HP');
 await activate('Cancel');
 await expect(mageHealth).toHaveAttribute('aria-valuetext','0 of 11 hit points, defeated');
 await expect(inventory.getByText('Revive Kit ×1', { exact: true })).toBeVisible();
 await activate('Use Revive Kit');
 await activate('Confirm');
 await expect(mageHealth).toHaveAttribute('aria-valuetext','3 of 11 hit points, injured');
 await page.reload();await expectDungeonResumed(page);
 await expect(mageHealth).toHaveAttribute('aria-valuetext','3 of 11 hit points, injured');
});

test('fresh dungeon keeps the map and party in view and opens the selected character sheet', async ({page,isMobile}) => {
 const legacyKeys = [BATTLE_STORAGE_KEYS.primary, RUN_STORAGE_KEYS.primary];
 await page.route('**/battle/portraits/mage.png', route => route.abort());
 await page.goto('./');
 await page.evaluate(keys => { for (const key of keys) localStorage.setItem(key, key); }, legacyKeys);
 const newGame = page.getByRole('button',{name:'New Game',exact:true});
 if (isMobile) await newGame.tap(); else await newGame.click();
 const map = page.locator('#dungeon-map'), party = page.getByRole('region',{name:'Party',exact:true});
 await expect(page.locator('#dungeon-encounter-progress')).toHaveText('Encounters: 0 / 3 cleared');
 await expect(page.locator('#dungeon-stair-descend')).toHaveText('Downstairs: locked · clear 3 more encounters');
 await expect(page.locator('#dungeon-stair-ascend')).toHaveText('Upstairs: unavailable on floor 1');
 const initialLayout=await expectDungeonMovementVisible(page);
 await expect(map).toBeInViewport();
 await expect(party).toBeInViewport();
 expect(await page.locator('#dungeon-screen').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
 const saveNote=page.locator('.dungeon-save-note');
 await expect(saveNote).toHaveText('Dungeon saved on this device');
 await expect(page.locator('#dungeon-screen')).toContainText('Floor 1');
 await expect(page.locator('dialog')).not.toBeVisible();
 await expect.poll(() => page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary)).not.toBeNull();
 expect(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), legacyKeys)).toEqual(legacyKeys);
 // Header content is the title and floor progress; the quiet live region takes no layout space.
 const headerBottom=await page.locator('.dungeon-header').evaluate(header=>{
  const progress=header.querySelector<HTMLElement>('#dungeon-progress')!;
  return {header:header.getBoundingClientRect().bottom,content:progress.getBoundingClientRect().bottom+parseFloat(getComputedStyle(progress).marginBottom)};
 });
 expect(headerBottom.header,'Routine save feedback must not take space above the map').toBeLessThanOrEqual(headerBottom.content+0.5);
 await expect(saveNote).toBeInViewport({ratio:1});
 expect(await saveNote.evaluate(node=>node.getBoundingClientRect().bottom)).toBeCloseTo(page.viewportSize()!.height,0);
 await page.screenshot({path:test.info().outputPath('floor-progress-fresh.png'),fullPage:true});
 const fighter = party.getByRole('button',{name:'Fighter',exact:true});
 const mage = party.getByRole('button',{name:'Mage',exact:true});
 await expect(fighter.locator('img')).toHaveJSProperty('naturalWidth',96);
 await expect(mage.locator('img')).toHaveCount(0);
 await expect(party.locator('meter[aria-label="Fighter health"]')).toHaveAttribute('aria-valuetext','18 of 18 hit points');
 const before = await snapshot(page);
 const direction = await page.locator('.dungeon-directions button:enabled').first().getAttribute('aria-label');
 const arrow = {North:'ArrowUp',East:'ArrowRight',South:'ArrowDown',West:'ArrowLeft'}[direction as 'North'|'East'|'South'|'West'];
 expect(arrow).toBeDefined();
 if (isMobile) await fighter.tap();
 else { await fighter.focus(); await page.keyboard.press('Enter'); }
 const dialog = page.getByRole('dialog',{name:'Fighter character sheet'});
 await expect(dialog.locator('img')).toHaveJSProperty('naturalWidth',192);
 await expect(dialog).toContainText('18/18 HP');
 await expect(dialog).toContainText('Level 1');
 await expect(dialog).toContainText('Accuracy');
 await expect(dialog).toContainText('Armor class');
 await page.screenshot({path:test.info().outputPath('character-sheet.png')});
 await page.keyboard.press(arrow);
 expect(await snapshot(page)).toEqual(before);
 await page.keyboard.press('Escape');
 await expect(dialog).not.toBeVisible();
 await expect(fighter).toBeFocused();
 expect((await expectDungeonMovementVisible(page)).scrollTop).toBe(initialLayout.scrollTop);
 if (isMobile) await mage.tap(); else await mage.click();
 const mageSheet = page.getByRole('dialog',{name:'Mage character sheet'});
 await expect(mageSheet.locator('.dungeon-sheet > dl dd')).toHaveText(['11/11 HP', '3', '13', '2']);
 await mageSheet.getByRole('button',{name:'Close',exact:true}).click();
 await expect(mage).toBeFocused();
 expect((await expectDungeonMovementVisible(page)).scrollTop).toBe(initialLayout.scrollTop);
 expect(await snapshot(page)).toEqual(before);
});

test('hero progression commits once, heals at a threshold and survives inspection and reload', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 test.setTimeout(90000);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const f=fixture(1);
 writeFileSync(test.info().outputPath('legal-boundary-1.json'),JSON.stringify(f));
 await openSavedDungeon(page,f.snapshot);await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 await (await battleTool(page, '#battle-party')).click();await expect(page.getByRole('dialog')).toContainText('Level 1');await page.locator('#inspection-close').click();
 await playCommand(page,f.command);
 await expect(page.locator('#dungeon-screen')).toBeVisible({ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
 const reward=await snapshot(page);
 const leveled=reward.party.find((hero,i)=>hero.level>f.snapshot.party[i].level);
 if(!leveled)throw Error('Expected a hero to reach level 2');
 await page.locator(`#dungeon-hero-${leveled.heroId}`).click();
 await expect(page.getByRole('dialog')).toContainText('Level 2');
 await expect(page.getByRole('dialog')).toContainText('XP');
 await page.locator('#dungeon-sheet-close').click();
 await expect(page.locator('.dungeon-status')).toContainText('reached level 2');
 await expect(page.locator('.dungeon-status')).toContainText('learned Second Wind');
 await expect(page.locator('.dungeon-status')).not.toContainText('ability:');
 await page.locator('section[aria-label="Party"]').scrollIntoViewIfNeeded();
 await expect(page.locator('section[aria-label="Party"]')).toBeVisible();
 expect(await page.locator('#dungeon-screen').evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
 await page.screenshot({path:test.info().outputPath('hero-level-up.png'),fullPage:true});
 const saved=await snapshot(page);await page.reload();await expectDungeonResumed(page);
 expectSameProgress(await snapshot(page),saved);
 await expect(page.locator('.dungeon-status')).not.toContainText('reached level');
 const rewards=page.getByRole('region',{name:'Rewards',exact:true});
 await expect(rewards).toBeInViewport({ratio:1});
 await expect(page.locator('#dungeon-encounter-progress')).toHaveText('Encounters: 2 / 3 cleared');
 await expect(page.locator('#dungeon-stair-descend')).toHaveText('Downstairs: locked · resolve reward');
 await page.screenshot({path:test.info().outputPath('floor-progress-reward-1.png'),fullPage:true});
 const item=dungeonContent.items[saved.offer!.options[0].itemId].label;
 await rewards.getByRole('button',{name:`Claim ${item}`,exact:true}).click();
 await expect(page.locator('#battle-dialog-message')).toHaveText(`Claim ${item} and prepare the next encounter?`);
 await page.locator('#dungeon-item-confirm').click();
 const claimed=await acceptedDungeonSnapshot(page,saved);
 expect(claimed.party).toEqual(saved.party);
 expect(claimed).toMatchObject({phase:'ready',offer:null});
 expect(claimed.ownership).not.toEqual(saved.ownership);
 await expect(page.locator('#dungeon-stair-descend')).toHaveText('Downstairs: locked · clear 1 more encounter');
 expect(errors).toEqual([]);
});

test('a level-up names its attack and Will gains, and the character sheet keeps them after reload', { tag: '@desktop-chromium-portrait-webkit' }, async ({page,isMobile}) => {
 const seed = 52; // The second victory takes all three living heroes to level 2.
 const boundary = dungeonVictoryBoundary(seed, 1, true, freshLocalDungeon('class-stats-browser', seed));
 if (!boundary) throw Error('Missing legal level-up boundary');
 await openSavedDungeon(page, boundary.snapshot);
 await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 await playCommand(page, boundary.command);
 const status = page.locator('#dungeon-screen .dungeon-status');
 // Automatic collection moves the party onto the loot, and the level-up text outlasts that step.
 await expect(status).toContainText('Exploration saved on this device', { timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
 await expect(status).toContainText('fighter reached level 2: healed to 24 HP; accuracy +1; learned Second Wind');
 await expect(status).toContainText('mage reached level 2: healed to 15 HP; accuracy +1; Will +1');
 const mage = page.getByRole('region',{name:'Party',exact:true}).getByRole('button',{name:'Mage',exact:true});
 const facts = page.getByRole('dialog',{name:'Mage character sheet'}).locator('.dungeon-sheet > dl');
 const inspect = async () => {
  if (isMobile) await mage.tap(); else await mage.click();
  await expect(facts.locator('dt')).toHaveText(['Health','Accuracy','Armor class','Will']);
  await expect(facts.locator('dd')).toHaveText(['15/15 HP','4','13','3']);
 };
 await inspect();
 await page.screenshot({path:test.info().outputPath('class-stats-sheet.png')});
 await page.reload();
 await expectDungeonResumed(page);
 await inspect();
});

test('character sheets switch heroes and show equipped charms through equip, resume, and unequip', { tag: '@desktop-chromium-portrait-webkit' }, async ({page,isMobile}) => {
 const initial = dungeonCapacityFixture();
 await openSavedDungeon(page, initial);
 const party = page.getByRole('region',{name:'Party',exact:true});
 const fighter = party.getByRole('button',{name:'Fighter',exact:true});
 const ranger = party.getByRole('button',{name:'Ranger',exact:true});
 const dialog = page.getByRole('dialog');
 const close = dialog.getByRole('button',{name:'Close',exact:true});
 const open = async (portrait: Locator) => {
  if (isMobile) await portrait.tap();
  else { await portrait.focus(); await page.keyboard.press('Enter'); }
 };
 const activate = async (control: Locator) => {
  if (isMobile) await control.tap();
  else { await expect(control).toBeFocused(); await page.keyboard.press('Enter'); }
 };
 const expectSheet = async (hero: string, stats: string[], expected: string) => {
  await expect(dialog).toHaveAccessibleName(`${hero} character sheet`);
  await expect(dialog.locator('.dungeon-sheet > dl dd')).toHaveText(stats);
  const image = dialog.locator('img');
  await expect(image).toHaveAttribute('src', new RegExp(`/${hero.toLowerCase()}[.-]`));
  await expect(image).toHaveJSProperty('naturalWidth',192);
  const equipment = dialog.getByRole('region',{name:'Equipment',exact:true});
  await expect(equipment.locator('dt')).toHaveText('Charm');
  await expect(equipment.locator('dd')).toHaveText(expected);
 };
 const previous = dialog.getByRole('button',{name:'Previous hero',exact:true});
 const next = dialog.getByRole('button',{name:'Next hero',exact:true});
 const charm = 'Warding Charm · +1 armor class';
 await open(fighter);
 await expectSheet('Fighter', ['18/18 HP','4','15','1'], charm);
 await dialog.evaluate(element => {
  element.addEventListener('close', () => element.setAttribute('data-closed-during-switch', 'true'), { once: true });
 });
 if (!isMobile) await page.keyboard.press('Tab');
 await activate(previous);
 await expectSheet('Mage', ['11/11 HP','3','11','2'], 'Empty');
 if (!isMobile) { await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); }
 await activate(next);
 await expectSheet('Fighter', ['18/18 HP','4','15','1'], charm);
 if (!isMobile) { await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); }
 await activate(next);
 await expectSheet('Ranger', ['12/12 HP','5','12','0'], 'Empty');
 await expect(dialog).toBeVisible();
 await expect(dialog).not.toHaveAttribute('data-closed-during-switch', 'true');
 await page.keyboard.press('Escape');
 await expect(dialog).not.toBeVisible();
 await expect(fighter).toBeFocused();
 const unassigned = initial.ownership.equipment[1];
 const row = page.locator(`[data-instance-id="${unassigned.instanceId}"]`);
 await openDungeonInventory(page);
 await row.getByRole('combobox').selectOption('ranger');
 await row.getByRole('button',{name:'Equip Warding Charm',exact:true}).click();
 await page.locator('#dungeon-item-confirm').click();
 await expect.poll(async () => (await snapshot(page)).ownership.assignments)
  .toContainEqual({ heroId: 'ranger', slot: 'charm', instanceId: unassigned.instanceId });
 await openDungeonInventory(page);
 await expect(row).toContainText('Equipped by Ranger');
 await expect(row.getByRole('combobox')).toHaveCount(0);
 await open(ranger);
 await expectSheet('Ranger', ['12/12 HP','5','13','0'], charm);
 if (!isMobile) { await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); }
 await activate(next);
 await expectSheet('Mage', ['11/11 HP','3','11','2'], 'Empty');
 if (isMobile) await close.tap();
 else { await page.keyboard.press('Shift+Tab'); await activate(close); }
 await expect(dialog).not.toBeVisible();
 await expect(ranger).toBeFocused();
 await page.reload();
 await expectDungeonResumed(page);
 await open(ranger);
 await expectSheet('Ranger', ['12/12 HP','5','13','0'], charm);
 await close.click();
 await openDungeonInventory(page);
 await row.getByRole('button',{name:'Unequip Warding Charm',exact:true}).click();
 await page.locator('#dungeon-item-confirm').click();
 await expect.poll(async () => (await snapshot(page)).ownership.assignments)
  .not.toContainEqual({ heroId: 'ranger', slot: 'charm', instanceId: unassigned.instanceId });
 await open(ranger);
 await expectSheet('Ranger', ['12/12 HP','5','12','0'], 'Empty');
 if (!isMobile) await page.keyboard.press('Tab');
 await activate(previous);
 await expectSheet('Fighter', ['18/18 HP','4','15','1'], charm);
 await close.click();
});

test('dungeon recovery separates status and preserves exploration scroll', async ({page}) => {
 await page.goto('./?game=dungeon&entry=new');
 await expect(page.locator('#dungeon-map')).toBeVisible();
 await page.locator('#dungeon-recovery').focus();
 const before=await page.locator('#dungeon-screen').evaluate(node=>node.scrollTop);
 await page.keyboard.press('Enter');
 await expect(page.getByRole('dialog',{name:'Dungeon save recovery'})).toBeVisible();
 const message=await page.locator('#battle-dialog-message').boundingBox();
 const actions=await page.locator('#battle-dialog .fit-controls').boundingBox();
 expect(actions!.y-message!.y-message!.height).toBeGreaterThanOrEqual(15);
 expect(await page.locator('#dungeon-screen').evaluate(node=>node.scrollTop)).toBe(before);
 await page.screenshot({path:test.info().outputPath('recovery-spacing.png')});
 await page.locator('#dungeon-close-recovery').click();
 await expect(page.locator('#dungeon-screen h1')).toBeFocused();
});

test('battle log close stays hit-testable after a turn', async ({page,isMobile}) => {
 const {game,openLog,dialog,hide} = await openResumedBattleLog(page,isMobile);
 const before = await readSession(page);
 await endTurn(page);
 await expect.poll(async () => (await readSession(page)).state.commandCount).toBeGreaterThan(before.state.commandCount);
 await expect(game).toHaveAttribute('data-phase','player',{timeout:15000});
 const launcher = await openLog();
 const measure = () => hide.evaluate(button => {
   const r = button.getBoundingClientRect();
   const x = r.x+r.width/2, y = r.y+r.height/2;
   return {button:{x:r.x,y:r.y,width:r.width,height:r.height}, viewport:{height:innerHeight}, hit:document.elementFromPoint(x,y)?.id ?? null};
 });
 const ready=await measure();
 expect(ready.hit).toBe('log-close');
 expect(ready.button.y).toBeGreaterThanOrEqual(0);
 expect(ready.button.y + ready.button.height).toBeLessThanOrEqual(ready.viewport.height);
 await page.mouse.click(ready.button.x+ready.button.width/2,ready.button.y+ready.button.height/2);
 await expect(dialog).toBeHidden(); await expect(launcher).toBeFocused();
 const next=page.locator('#battle-next'); await expect(next).toBeEnabled();
 await openLog(); await page.keyboard.press('Escape'); await expect(dialog).toBeHidden(); await expect(launcher).toBeFocused(); await expect(next).toBeEnabled();
});

function regularDungeonSlots(page:Page) {
 return page.evaluate(keys=>keys.map(key=>localStorage.getItem(key)),[...Object.values(DUNGEON_KEYS),...Object.values(RUN_RECORD_KEYS)]);
}

test('Dungeon tutorial: skip with New Game, cancel entry, resume and preserve regular saves', async ({page,isMobile}) => {
 const activate=(control:Locator)=>isMobile ? control.tap() : control.press('Enter');
 await page.goto('./');
 await activate(page.getByRole('button',{name:'New Game',exact:true}));
 await expect(page.locator('#dungeon-map')).toBeVisible();
 const ordinary=await snapshot(page);
 expect(ordinary.floors[0].completed).toBe(0);
 await activate(page.getByRole('link',{name:'Dungeon tutorial'}));
 await expect(page.locator('#dungeon-title')).toContainText('Dungeon tutorial');
 const saved=await regularDungeonSlots(page);
 expect(saved[0]).not.toBeNull();
 const first=await snapshot(page);
 expect(first.id).not.toBe(ordinary.id);
 await expectDungeonMovementVisible(page);
 await activate(page.locator('#dungeon-travel-summary'));
 await expect(page.locator('#dungeon-travel')).toContainText('defeating N and then G');
 await activate(page.locator('#dungeon-travel-summary'));
 const east=async()=>isMobile ? page.locator('#dungeon-step-east').tap() : page.locator('#dungeon-map').press('ArrowRight');
 await east();
 const approach=await acceptedDungeonSnapshot(page, first);
 await expect(page.getByRole('list',{name:'Adjacent encounters'})).toContainText('East · Normal');
 await east();
 await expect(page.getByRole('dialog',{name:'Enter encounter?'})).toContainText('Normal');
 await activate(page.locator('#dungeon-cancel-encounter'));
 expectSameProgress(await settledDungeonSnapshot(page),approach);
 await page.reload();
 await expect(page.locator('#dungeon-map')).toBeVisible();
 expectSameProgress(await snapshot(page),approach);
 await expectDungeonMovementVisible(page);
 await activate(page.locator('#dungeon-restart'));
 await activate(page.locator('#dungeon-confirm-new'));
 await expect(page.locator('#dungeon-encounter-progress')).toContainText('Scouts');
 expect((await snapshot(page)).id).not.toBe(first.id);
 expect(await regularDungeonSlots(page)).toEqual(saved);
 await activate(page.getByRole('link',{name:'Main menu'}));
 await activate(page.getByRole('button',{name:'Continue',exact:true}));
 await expect(page.locator('#dungeon-map')).toBeVisible();
 expectSameProgress(await snapshot(page),ordinary);
});

test('Dungeon tutorial: play both encounters, heal, descend and reload completion', {tag:'@desktop-chromium-portrait-webkit'}, async ({page,isMobile})=>{
 test.setTimeout(180_000);
 const activate=(control:Locator)=>isMobile ? control.tap() : control.press('Enter');
 await page.goto('./');
 if(!isMobile){
  await activate(page.getByRole('button',{name:'New Game',exact:true}));
  await expect(page.locator('#dungeon-map')).toBeVisible();
  await activate(page.getByRole('link',{name:'Main menu'}));
  await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeEnabled();
 }
 const regular=await regularDungeonSlots(page);
 expect(regular[0]===null).toBe(isMobile);
 await page.evaluate(({loot,pace,touch})=>{
  localStorage.setItem(loot,touch?'on':'off');
  localStorage.setItem(pace,JSON.stringify({version:1,pace:'fast'}));
 },{loot:AUTO_COLLECT_LOOT_KEY,pace:COMBAT_PACE_KEY,touch:isMobile});
 await activate(page.getByRole('link',{name:'Dungeon tutorial'}));
 await expect(page.locator('#dungeon-map')).toBeVisible();
 const exit=(await snapshot(page)).floors[0].descriptor.downstairs;
 const mode=isMobile?'touch':'keyboard';
 let taunted=false;
 for(const slot of [0,2]){
  await walkDungeon(page,undefined,mode);
  const game=page.locator('#game');
  await expect(game).toHaveAttribute('data-phase','player');
  const encounter=await snapshot(page);
  expect(encounter.encounterEntry?.slot).toBe(slot);
  await page.reload();
  await expect(game).toHaveAttribute('data-phase','player');
  expectSameProgress(await snapshot(page),encounter);
  const catalog=dungeonBattle(encounter)!.catalog;
  for(let decision=0;decision<100;decision++){
   const {state}=await readSession(page);
   const command=fighterDecision(state,catalog,taunted);
   await playCommand(page,command,state,activate);
   taunted ||= command.type==='useAbility'&&command.abilityId==='ability:taunt';
   await page.waitForFunction(count=>{
    const game=document.querySelector<HTMLElement>('#game')!;
    return JSON.parse(game.dataset.dungeonSnapshot!).phase!=='battle' ||
      game.dataset.phase==='player' && JSON.parse(game.dataset.session!).state.commandCount>count;
   },state.commandCount,{timeout:DUNGEON_OUTCOME_TIMEOUT_MS});
   if((await snapshot(page)).phase!=='battle')break;
  }
  await expect(page.locator('#dungeon-map')).toBeVisible({timeout:DUNGEON_OUTCOME_TIMEOUT_MS});
  if(slot===0){
   const lesson=page.locator('#dungeon-encounter-progress');
   await expect(lesson).toContainText('25% of missing HP');
   if(!isMobile)await walkDungeon(page,exit-2,mode);
   await expect(lesson).toContainText('Owned items');
   const before=await snapshot(page);
   await openDungeonInventory(page);
   await activate(page.getByRole('button',{name:'Use Healing Draught'}));
   await activate(page.locator('#dungeon-item-confirm'));
   const healed=await acceptedDungeonSnapshot(page,before);
   expect(healed.party.some((hero,i)=>hero.hp>before.party[i].hp)).toBe(true);
   await expect(lesson).toContainText('Guardian');
   await page.reload();
   await expect(page.locator('#dungeon-map')).toBeVisible();
   expectSameProgress(await snapshot(page),healed);
  }
 }
 await expect(page.locator('#dungeon-stair-descend')).toContainText('unlocked');
 if(isMobile)await expect.poll(async()=> (await snapshot(page)).floors[0].position).toBe(exit-1);
 await activate(page.getByRole('button',{name:'Play music'}));
 const soundtrack=page.locator('#dungeon-music-status');
 await expect(soundtrack).toHaveText('Music playing');
 await walkDungeon(page,exit,mode);
 await expect(page.locator('#tutorial-complete')).toBeVisible();
 await expect(soundtrack).toBeHidden();
 await expect(page.locator('#dungeon-screen audio')).toHaveCount(0);
 await page.reload();
 await expect(page.locator('#tutorial-complete')).toBeVisible();
 await expect(soundtrack).toBeHidden();
 await activate(page.getByRole('link',{name:'Main menu'}));
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeEnabled({enabled:!isMobile});
 expect(await regularDungeonSlots(page)).toEqual(regular);
});

test('dungeon music: one voice follows a floor through travel, pause and return', {tag:'@desktop-chromium-portrait-webkit'}, async({page,isMobile})=>{
 const base=freshDungeon('music-stairs',6074);
 const approach=atStairApproach({...base,floors:[{...base.floors[0],completed:3}]});
 await openSavedDungeon(page,approach);
 const voice=page.locator('#dungeon-screen audio');
 const status=page.locator('#dungeon-music-status');
 await page.locator('#dungeon-title').click();
 await expect(status).toHaveText('Music playing');
 const first=await voice.getAttribute('src');
 const original=await voice.elementHandle();
 await walkDungeon(page,approach.floors[0].descriptor.downstairs,isMobile?'touch':'keyboard');
 await expect(status).toHaveText('Music playing');
 await expect(voice).toHaveCount(1);
 expect(await voice.getAttribute('src')).not.toBe(first);
 expect(await original!.evaluate(node=>(node as HTMLAudioElement).paused&&!node.isConnected)).toBe(true);
 await reenterDungeonStair(page,'ascend',isMobile?'touch':'keyboard');
 await expect(voice).toHaveAttribute('src',first!);
 await expect(status).toHaveText('Music playing');
 await page.evaluate(()=>{
   Object.defineProperty(document,'hidden',{value:true,configurable:true});
   document.dispatchEvent(new Event('visibilitychange'));
 });
 await expect(voice).toHaveJSProperty('paused',true);
 await page.evaluate(()=>{
   Reflect.deleteProperty(document,'hidden');
   document.dispatchEvent(new Event('visibilitychange'));
 });
 await expect(voice).toHaveJSProperty('paused',false);
 await expect(voice).toHaveCount(1);
});

fixedSeedTest('dungeon music: refusal, missing media and stalled play never hold input or replay stale audio', {tag:'@desktop-chromium-portrait-webkit'}, async({page})=>{
 await page.addInitScript(()=>{
   const play=HTMLMediaElement.prototype.play;
   let attempts=0;
   HTMLMediaElement.prototype.play=function(){
     if(this.src.includes('/audio/music/')){
       attempts++;
       if(attempts===1)return Promise.reject(new DOMException('blocked','NotAllowedError'));
       // Native WebKit media can bypass page.route. Point the retry at a
       // genuinely missing file so it cannot replay the cached valid track.
       if(attempts===2)this.src=new URL('missing-track.mp3',this.src).href;
       if(attempts===3||attempts===4)return new Promise<void>(resolve=>window.addEventListener('test:late',()=>resolve(),{once:true}));
     }
     return play.call(this);
   };
 });
 await page.goto('./dungeon');
 const status=page.locator('#dungeon-music-status');
 const retry=page.getByRole('button',{name:'Retry music'});
 await page.locator('#dungeon-title').click();
 await expect(status).toHaveText('Music blocked by browser');
 await page.route('**/audio/music/*.mp3',route=>route.fulfill({status:404}));
 await retry.click();
 await expect(status).toHaveText('Music unavailable');
 await page.unroute('**/audio/music/*.mp3');
 await retry.click();
 await expect(status).toHaveText('Starting music');
 await page.getByRole('button',{name:'Mute music'}).click();
 await page.evaluate(()=>window.dispatchEvent(new Event('test:late')));
 await expect(status).toHaveText('Music off');
 await expect(page.locator('#dungeon-screen audio')).toHaveCount(0);
 await page.getByRole('button',{name:'Enable music'}).click();
 await page.locator('#dungeon-travel summary').click();
 await expect(page.locator('#dungeon-travel')).toHaveJSProperty('open',true);
 await expect(status).toHaveText('Music timed out',{timeout:10000});
 await retry.click();
 await expect(status).toHaveText('Music playing');
 await page.evaluate(()=>window.dispatchEvent(new Event('test:late')));
 await expect(page.locator('#dungeon-screen audio')).toHaveCount(1);
});

fixedSeedTest('dungeon music: a track that fails at its repeat plays again, but not when broken or paused', {tag:'@desktop-chromium-portrait-webkit'}, async({page})=>{
 await page.goto('./dungeon');
 const status=page.locator('#dungeon-music-status'),voice=page.locator('#dungeon-screen audio');
 const retry=page.getByRole('button',{name:'Retry music'});
 // WebKit reports a failed repeat this way when the host ignores byte ranges.
 const failTrack=()=>voice.evaluate(node=>{node.dispatchEvent(new Event('error'));});
 const played=()=>expect.poll(()=>voice.evaluate(node=>(node as HTMLAudioElement).currentTime),{timeout:15000}).toBeGreaterThan(3.2);
 const hide=async()=>{
   await page.evaluate(()=>{
     Object.defineProperty(document,'hidden',{value:true,configurable:true});
     document.dispatchEvent(new Event('visibilitychange'));
   });
   await expect(voice).toHaveJSProperty('paused',true);
 };
 const show=()=>page.evaluate(()=>{
   Reflect.deleteProperty(document,'hidden');
   document.dispatchEvent(new Event('visibilitychange'));
 });
 await page.locator('#dungeon-title').click();
 await expect(status).toHaveText('Music playing');
 for(let repeat=0;repeat<2;repeat++) {
   await played();
   if(repeat===1){await hide();await show();await expect(status).toHaveText('Music playing');}
   await failTrack();
   await expect.poll(()=>voice.evaluate(node=>(node as HTMLAudioElement).currentTime)).toBeLessThan(3);
   await expect(status).toHaveText('Music playing');
   await expect(voice).toHaveJSProperty('paused',false);
 }
 await failTrack();
 await expect(status).toHaveText('Music unavailable');
 await expect(voice).toHaveCount(0);
 await retry.click();
 await expect(status).toHaveText('Music playing');
 await played();
 await hide();
 await failTrack();
 await expect(voice).toHaveCount(0);
});
