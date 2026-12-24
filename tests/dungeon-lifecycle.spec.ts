import type { Locator } from '@playwright/test';
import type { ContentCatalog } from '../src/content/types';
import { neighbors, poiCell } from '../src/domain/exploration';
import { MOVEMENT_DIRECTIONS } from '../src/domain/constants';
import { previewMovement } from '../src/domain/grid';
import { LEGACY_ENCOUNTER_POLICY } from '../src/domain/dungeonEncounters';
import { atEncounter, checkedDungeon, priorDungeonEnvelope } from './helpers/dungeonFixtures';
import { DUNGEON_OUTCOME_TIMEOUT_MS,openSavedDungeon,openDungeonWithStorage,expectDungeonResumed,expectSameProgress,walkDungeon} from './helpers/dungeonTraversal';
import {expect,railTest as test,type Page} from './helpers/dungeonEntropy';
import {dungeonVictoryBoundary} from './helpers/dungeonFixtures';
import {acceptDungeonBattle,freshDungeon,freshLocalDungeon,startDungeonBattle,dungeonBattle,floorMap,type DungeonState} from '../src/domain/dungeon';
import {dispatch} from '../src/domain/turns';
import type {Command} from '../src/domain/types';
import {BattleSession} from '../src/app/BattleSession';
import {encodeDungeon} from '../src/domain/dungeonSaveEnvelope';
import {DUNGEON_KEYS} from '../src/persistence/dungeonStorage';
import {downloadCombatLog,endTurn,playCommand,playerDecision,readSession} from './helpers/battlePolicy';
import { readFileSync } from 'node:fs';
import { canonical, hashJson } from '../src/domain/contentIdentity';
import { RUN_RECORD_KEYS } from '../src/persistence/runRecordsStorage';
import { AUTO_COLLECT_LOOT_KEY } from '../src/ui/autoCollectLootPreference';

test('boxed-in hero can cancel Wait before acting and end immediately after acting', { tag: '@desktop-chromium-portrait-webkit' }, async ({page, isMobile}) => {
 const base = freshDungeon('boxed-in-wait', 1);
 const ready = {...base, party: base.party.map(hero => ({...hero, hp: hero.maxHp - 1})),
  ownership: {...base.ownership, consumables: [{itemId: 'item:healing_draught' as const, quantity: 1}]}};
 const made = startDungeonBattle(atEncounter(ready));
 if (!made.ok) throw Error(made.reason);
 const battle = made.state.activeBattle!;
 const catalog: ContentCatalog = dungeonBattle(made.state)!.catalog;
 const map = catalog.maps[battle.mapId];
 const walkable = map.cells.filter(cell => catalog.terrains[cell.terrainId].walkable);
 const origin = walkable.find(cell => cell.x === 0 && cell.y === 0) ?? walkable[0];
 const adjacent = walkable.filter(cell => MOVEMENT_DIRECTIONS.some(delta =>
  cell.x === origin.x + delta.x && cell.y === origin.y + delta.y));
 const placements = [origin, ...adjacent, ...walkable.filter(cell => cell !== origin && !adjacent.includes(cell))];
 const actor = battle.units.find(unit => unit.side === 'player')!;
 const units = [actor, ...battle.units.filter(unit => unit.id !== actor.id)].map((unit, index) => ({
  ...unit, cell: {x: placements[index].x, y: placements[index].y},
 })).sort((a, b) => a.id - b.id);
 const activeBattle = {...battle, units, activeIndex: battle.initiative.indexOf(actor.id)};
 const movement = previewMovement(activeBattle, actor.id, catalog);
 expect(movement.ok && movement.cells.map(cell => cell.cost)).toEqual([0]);
 await openSavedDungeon(page, {...made.state, activeBattle});
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 const before = await readSession(page);
 const wait = page.getByRole('button', {name: 'Wait / End turn', exact: true});
 if (isMobile) await wait.tap(); else await wait.click();
 const dialog = page.getByRole('dialog', {name: 'End Turn?'});
 await expect(dialog).toHaveAccessibleDescription('This unit has not acted. End turn anyway?');
 const cancel = dialog.getByRole('button', {name: 'Cancel', exact: true});
 if (isMobile) await cancel.tap(); else await cancel.click();
 await expect(dialog).toBeHidden();
 expect(await readSession(page)).toEqual(before);
 // Drinking spends the action while keeping every adjacent cell occupied.
 await playCommand(page, {type:'drinkDraught', unitId:actor.id});
 const acted = (await readSession(page)).state;
 expect(acted.units.find(unit => unit.id === actor.id)?.hasActed).toBe(true);
 await expect(page.locator('#battle-draught')).toHaveText('Healing Draught ×0 · None left');
 await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).payload.activeBattle.commandCount,
  DUNGEON_KEYS.primary)).toBe(acted.commandCount);
 await page.reload(); await expectDungeonResumed(page);
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 expect((await readSession(page)).state).toEqual(acted);
 if (isMobile) await wait.tap(); else await wait.click();
 await expect(dialog).toBeHidden();
 await expect.poll(async () => (await readSession(page)).state.commandCount).toBeGreaterThan(acted.commandCount);
});

for (const automatic of [false, true]) test(`battle turn: ${automatic ? 'the setting ends' : 'the default keeps'} a turn after movement and action are spent`, async ({page, isMobile}) => {
 test.setTimeout(60_000);
 const entry = checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('auto-end-turn', 1))));
 const {catalog, battlefield, state} = dungeonBattle(entry)!;
 const battle = new BattleSession(catalog, state, state.seed, undefined, true, battlefield);
 // Stop where the ordinary policy moves a hero and then attacks with the same hero.
 let decisions: Command[] = [];
 while (battle.state.outcome === 'ongoing') {
  if (battle.phase === 'player') {
   const move = playerDecision(battle.state, catalog), moved = dispatch(battle.state, move, catalog);
   if (move.type === 'move' && moved.ok) {
    const action = playerDecision(moved.state, catalog);
    if (action.type === 'useAbility' && action.unitId === move.unitId) { decisions = [move, action]; break; }
   }
   expect(battle.prepare(move).ok).toBe(true);
  }
  const step = battle.phase === 'player' ? battle.confirm() : battle.nextEnemy();
  if (!step) throw Error('Auto end turn fixture did not advance');
  battle.finishPresentation(step.token);
 }
 const [move, action] = decisions;
 expect(move, 'a move followed by an attack').toBeDefined();
 const activate = (control: Locator) => isMobile ? control.tap() : control.click();
 const setting = page.getByRole('checkbox', {name: 'End turns automatically'});
 await page.goto('./');
 await activate(page.getByRole('button', {name: 'Settings', exact: true}));
 await expect(setting).not.toBeChecked();
 await expect(setting).toHaveAccessibleDescription(/no movement or action is left.*hazardous terrain/);
 if (automatic) {
  await activate(setting);
  await page.reload();
  await activate(page.getByRole('button', {name: 'Settings', exact: true}));
  await expect(setting).toBeChecked();
 }
 await openSavedDungeon(page, checkedDungeon(acceptDungeonBattle(entry, battle.state)));
 const game = page.locator('#game');
 await expect(game).toHaveAttribute('data-phase', 'player');
 const before = battle.state.commandCount;
 await playCommand(page, move, battle.state, activate);
 await expect(game).toHaveAttribute('data-phase', 'player');
 // Movement alone never ends the turn.
 const moved = (await readSession(page)).state;
 expect(moved.commandCount).toBe(before + 1);
 expect(moved.initiative[moved.activeIndex]).toBe(move.unitId);
 await playCommand(page, action, moved, activate);
 // The HUD may name a single missile target differently from the policy.
 const commands = async () => {
  const {continuation, phase} = await readSession(page);
  return {phase, commands: continuation!.commands.slice(0, 3).map(({type, unitId}) => ({type, unitId}))};
 };
 const spent = [{type: 'move', unitId: move.unitId}, {type: 'useAbility', unitId: move.unitId}];
 const ended = [...spent, {type: 'endTurn', unitId: move.unitId}];
 if (automatic) {
  await expect.poll(async () => (await commands()).commands).toEqual(ended);
  return;
 }
 await expect.poll(commands).toEqual({phase: 'player', commands: spent});
 const waiting = (await readSession(page)).state;
 await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)));
 expect((await readSession(page)).state).toEqual(waiting);
 // Nothing is left, so Wait / End turn needs no confirmation.
 await activate(page.locator('#battle-next'));
 await expect.poll(async () => (await commands()).commands).toEqual(ended);
});

test('dungeon statistics: confirmed replacement pauses pending enemy turns through history', { tag: '@desktop-chromium-portrait-webkit' }, async({page},info)=>{
 test.setTimeout(60000);
 const made=startDungeonBattle(atEncounter(freshDungeon('enemy-replacement',1)));if(!made.ok)throw Error(made.reason);
 const battle=made.state.activeBattle!,order=battle.initiative;
 const activeIndex=order.findIndex((id,index)=>battle.units.find(unit=>unit.id===id)!.side==='player'&&battle.units.find(unit=>unit.id===order[(index+1)%order.length])!.side==='enemy');
 if(activeIndex<0)throw Error('Missing player-to-enemy boundary');
 await openSavedDungeon(page,{...made.state,activeBattle:{...battle,activeIndex}});await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 await page.evaluate(key=>new Promise<void>(granted=>{void navigator.locks.request(key,()=>new Promise<void>(release=>{(window as any).releaseHistoryBoundary=release;granted();}));}),RUN_RECORD_KEYS.primary);
 try {
  const oldId=(await snapshot(page)).id;await endTurn(page);
  await page.locator('#fit-restart').click();await page.locator('#dungeon-confirm-new').click();
  await expect(page.getByRole('heading',{name:'Preparing new dungeon',exact:true})).toBeVisible();
  const before=await page.evaluate(key=>localStorage.getItem(key)!,DUNGEON_KEYS.primary),frozen=JSON.parse(before).payload;
  await page.clock.install();await page.clock.pauseAt(await page.evaluate(()=>Date.now()+1000));await page.clock.fastForward(60000);
  expect(await page.evaluate(key=>localStorage.getItem(key),DUNGEON_KEYS.primary)).toBe(before);
  await page.evaluate(()=>(window as any).releaseHistoryBoundary());await expect(page.locator('#dungeon-map')).toBeVisible();
  expect((await snapshot(page)).id).not.toBe(oldId);
  await expect.poll(()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).records,RUN_RECORD_KEYS.primary)).toMatchObject([{id:oldId,outcome:'abandoned'}]);
  const record=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).records[0],RUN_RECORD_KEYS.primary),{boundary:_,...stats}=frozen.stats;
  expect(record.stats).toEqual(stats);
  await info.attach('paused-replacement',{body:JSON.stringify({fixture:'staged valid player-to-enemy boundary',oldId,stats}),contentType:'application/json'});
 }finally{await page.evaluate(()=>(window as any).releaseHistoryBoundary?.());await page.clock.resume();}
});

test('dungeon previous-format recovery preserves and exports both original slots', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 const encoded=encodeDungeon(freshDungeon('previous-format-dungeon',1));
 if(!encoded.ok)throw Error(encoded.reason);
 // Explicit version-boundary fixtures, not a claim that a current payload ran in
 // the historical build. Recompute the digest so corruption is not the trigger.
 const {digest,...body}=JSON.parse(encoded.text);
 body.format=5;
 const old=canonical({...body,digest:hashJson(body)});
 const legacy=priorDungeonEnvelope(freshDungeon('legacy-browser',13,LEGACY_ENCOUNTER_POLICY),1);
 const texts={primary:` \n${legacy}\n `,backup:`\t${old}\n`};
 const keys=DUNGEON_KEYS;
 await openDungeonWithStorage(page, {
  [keys.primary]: texts.primary, [keys.backup]: texts.backup, 'issue164-unrelated': 'retain',
 });
 const stored=()=>page.evaluate(keys=>({primary:localStorage.getItem(keys.primary),backup:localStorage.getItem(keys.backup),unrelated:localStorage.getItem('issue164-unrelated')}),keys);
 await expect(page.locator('#main-menu')).toBeVisible();
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Save recovery',exact:true}).click();
 await page.getByRole('dialog').getByRole('link',{name:/Dungeon/}).click();
 await expect(page.getByRole('dialog')).toContainText('primary: invalid. backup: invalid.');
 await expect(page.getByRole('button',{name:'Export current progress',exact:true})).toHaveCount(0);
 for(const slot of ['primary','backup'] as const) {
  const pending=page.waitForEvent('download');await page.getByRole('button',{name:`Export ${slot} save`,exact:true}).click();
  const download=await pending,file=await download.path(),raw=readFileSync(file!,'utf8');
  expect(raw).toBe(texts[slot]);
 }
 await page.reload();await expect(page.locator('#main-menu')).toBeVisible();expect(await stored()).toEqual({...texts,unrelated:'retain'});
});
async function snapshot(page:Page):Promise<DungeonState>{return JSON.parse((await page.locator('#game').getAttribute('data-dungeon-snapshot'))!);}
test('dungeon victory recovery survives a refused save, Continue, and the next encounter', async ({page, isMobile}) => {
 const seed = 256; // v11: the Ranger finishes at 8 HP and the Mage falls.
 const fixture = dungeonVictoryBoundary(seed, 0, true, freshLocalDungeon('victory-recovery-browser', seed));
 if (!fixture) throw Error('Missing legal local victory fixture');
 const { snapshot: entry, command } = fixture;
 const activeBattle = entry.activeBattle!;
 expect(activeBattle.units.find(unit => unit.defId === 'ranger')?.hp).toBe(8);
 expect(activeBattle.units.find(unit => unit.defId === 'mage')?.hp).toBe(0);
 await openSavedDungeon(page, entry);
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 const activate = (control: Locator) => isMobile ? control.tap() : control.click();
 const persisted = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).payload as DungeonState, DUNGEON_KEYS.primary);
 await page.evaluate(({ primary, autoCollect }) => {
  localStorage.setItem(autoCollect, 'off');
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key: string, value: string) {
   if (key === primary && JSON.parse(value).payload.phase === 'ready') throw new DOMException('Fixture write refused', 'QuotaExceededError');
   original.call(this, key, value);
  };
  window.addEventListener('allow-victory-save', () => { Storage.prototype.setItem = original; }, { once: true });
 }, { primary: DUNGEON_KEYS.primary, autoCollect: AUTO_COLLECT_LOOT_KEY });
 await playCommand(page, command, activeBattle, activate);
 const notice = page.locator('#dungeon-screen .dungeon-status');
 await expect(notice).toContainText('Ranger recovered 1 HP.', { timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
 await expect(notice).toContainText('Mage revived at 1 HP.');
 const mageHealth = page.getByRole('region', { name: 'Party', exact: true }).getByRole('meter', { name: 'Mage health' });
 await expect(mageHealth).toHaveAttribute('aria-valuetext', '1 of 11 hit points, injured');
 await expect(notice).toContainText('Progress unsaved');
 const healed = (await snapshot(page)).party.find(hero => hero.heroId === 'ranger');
 expect(healed).toMatchObject({ hp: 9, maxHp: 12 });
 expect((await persisted()).phase).toBe('battle');
 await page.evaluate(() => window.dispatchEvent(new Event('allow-victory-save')));
 await activate(page.getByRole('button', { name: 'Save recovery', exact: true }));
 await activate(page.getByRole('button', { name: 'Retry saving current progress' }));
 await expect(notice).toContainText('Dungeon saved on this device');
 await expect(notice).toContainText('Ranger recovered 1 HP.');
 await expect(notice).toContainText('Mage revived at 1 HP.');
 expect((await persisted()).party.find(hero => hero.heroId === 'mage')).toMatchObject({ hp: 1, xp: 0 });
 expect((await persisted()).party.find(hero => hero.heroId === 'ranger')).toEqual(healed);

 await page.reload();
 await expectDungeonResumed(page);
 await expect(notice).not.toContainText('recovered');
 await expect(notice).not.toContainText('revived');
 await expect(mageHealth).toHaveAttribute('aria-valuetext', '1 of 11 hit points, injured');
 expect((await snapshot(page)).party.find(hero => hero.heroId === 'ranger')).toEqual(healed);
 await walkDungeon(page, undefined, isMobile ? 'touch' : 'keyboard');
 const next = await snapshot(page);
 expect(next.phase).toBe('battle');
 expect(next.activeBattle?.units.find(unit => unit.defId === 'ranger')?.hp).toBe(9);
 expect(next.activeBattle?.units.find(unit => unit.defId === 'mage')?.hp).toBe(1);
});

test('retrying a stale victory requires confirmation before replacing another tab’s save', async ({page, context, isMobile}) => {
 const seed = 64;
 const fixture = dungeonVictoryBoundary(seed, 0, true, freshLocalDungeon('stale-victory-browser', seed));
 if (!fixture) throw Error('Missing legal local victory fixture');
 await openSavedDungeon(page, fixture.snapshot);
 await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
 await page.evaluate(key => localStorage.setItem(key, 'off'), AUTO_COLLECT_LOOT_KEY);
 const activate = (control: Locator) => isMobile ? control.tap() : control.click();
 const other = await context.newPage();
 await other.goto('./');
 await activate(other.getByRole('button', {name:'New Game', exact:true}));
 await activate(other.getByRole('button', {name:'Start new dungeon', exact:true}));
 await expect(other.locator('#dungeon-map')).toBeVisible();
 expect((await snapshot(other)).id).not.toBe(fixture.snapshot.id);
 await other.close();
 await page.bringToFront();

 await playCommand(page, fixture.command, fixture.snapshot.activeBattle!, activate);
 const notice = page.locator('#dungeon-screen .dungeon-status');
 await expect(notice).toContainText('Progress unsaved: changed', {timeout:DUNGEON_OUTCOME_TIMEOUT_MS});
 const slots = () => page.evaluate(keys => [localStorage.getItem(keys.primary), localStorage.getItem(keys.backup)], DUNGEON_KEYS);
 const replacement = await slots();
 const recovery = page.getByRole('dialog', {name:'Dungeon save recovery'});
 const confirm = page.getByRole('dialog', {name:'Replace the saved dungeon?'});
 await activate(page.getByRole('button', {name:'Save recovery', exact:true}));
 await activate(recovery.getByRole('button', {name:'Retry saving current progress'}));
 await expect(confirm).toBeVisible();
 expect(await slots()).toEqual(replacement);
 await activate(confirm.getByRole('button', {name:'Cancel', exact:true}));
 await expect(recovery.getByRole('button', {name:'Continue primary dungeon'})).toBeVisible();
 expect(await slots()).toEqual(replacement);

 await activate(recovery.getByRole('button', {name:'Retry saving current progress'}));
 await activate(confirm.getByRole('button', {name:'Replace saved progress'}));
 await expect(notice).toContainText('Dungeon saved on this device');
 const [primary, backup] = await slots();
 expect(JSON.parse(primary!).payload).toMatchObject({id:fixture.snapshot.id, phase:'ready'});
 expect(backup).toBe(replacement[0]);
});

test('restart during accepted presentation discards old callbacks and history', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 const f=dungeonVictoryBoundary(1,0);if(!f)throw Error('legal victory fixture changed');await openSavedDungeon(page,f.snapshot);await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 const cmd=f.command,state=(await readSession(page)).state;if(cmd.type!=='useAbility')throw Error('expected finishing attack');
 await page.locator(`[data-action="${cmd.abilityId==='ability:basic_attack'?'basic':cmd.abilityId}"]`).click();const target=state.units.find(u=>u.id===('unitId'in cmd.target?cmd.target.unitId:'missileTargets'in cmd.target?cmd.target.missileTargets[0]:-1))!;
 await page.locator('#battle-target').selectOption(`${target.cell.x},${target.cell.y}`);
 await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+1000));await page.locator('#battle-review').click({force:true});
 expect((await snapshot(page)).phase).toBe('reward');
 const accepted=await snapshot(page);
 await page.locator('#fit-restart').click({force:true});await page.locator('#dungeon-confirm-new').click({force:true});await page.clock.resume();
 await expect(page.locator('#dungeon-screen')).toBeVisible();const fresh=await snapshot(page);expect(fresh.id).not.toBe(accepted.id);expect(fresh.phase).toBe('ready');
 // Reload checkpoints the new journey's real exploration time, not old callbacks.
 await page.getByRole('button',{name:'Save recovery',exact:true}).click();
 const checkpoint=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).payload,DUNGEON_KEYS.primary);
 expect(checkpoint.stats.activeMs).toBeGreaterThanOrEqual(fresh.stats!.activeMs);
 expect({...checkpoint,stats:{...checkpoint.stats,activeMs:fresh.stats!.activeMs}}).toEqual(fresh);
 await page.reload();await expectDungeonResumed(page);expectSameProgress(await snapshot(page),checkpoint);
});
test('legal enemy defeat waits for its save and returns to the menu during a pending history write', { tag: '@desktop-chromium-portrait-webkit' }, async({page,isMobile})=>{
 const made=startDungeonBattle(atEncounter(freshDungeon('dungeon-defeat-fixture',1)));if(!made.ok)throw Error(made.reason);const entry=made.state,built=dungeonBattle(entry)!;
 const session=new BattleSession(built.catalog,entry.activeBattle!,entry.activeBattle!.seed,undefined,true,built.battlefield);let before=entry.activeBattle!;
 for(let i=0;i<400&&session.state.outcome==='ongoing';i++){
  before=session.state;const p=session.phase==='enemy'?session.nextEnemy():(session.prepare({type:'endTurn',unitId:session.active.id}),session.confirm());if(!p)throw Error('fixture stalled');session.finishPresentation(p.token);
 }
 expect(session.state.outcome).toBe('playerLoss');
 await page.addInitScript(key=>{
  // Install on the prototype so the hold survives WebKit's LockManager wrapper lifecycle.
  const prototype=Object.getPrototypeOf(navigator.locks) as LockManager;
  prototype.request=new Proxy(prototype.request,{apply(target,locks,args){
   const state=document.querySelector<HTMLElement>('#game')?.dataset.dungeonSnapshot;
   if(args[0]===key&&state&&JSON.parse(state).phase==='defeat'){
    return new Promise(resolve=>{
     const release=()=>{
      window.removeEventListener('test-release-defeat-write',release);
      resolve(Reflect.apply(target,locks,args));
     };
     window.addEventListener('test-release-defeat-write',release);
    });
   }
   return Reflect.apply(target,locks,args);
  }});
 },DUNGEON_KEYS.primary);
 const lockOwner=await page.context().newPage();
 try {
  await lockOwner.goto('./');
  await lockOwner.evaluate(key=>new Promise<void>(acquired=>{
   void navigator.locks.request(key,()=>new Promise<void>(release=>{
    window.addEventListener('test-release-defeat-history',()=>release(),{once:true});
    acquired();
   }));
  }),RUN_RECORD_KEYS.primary);
  await page.bringToFront();
  await openSavedDungeon(page,{...entry,activeBattle:before});
  const defeat=page.locator('#dungeon-screen');
  const heading=defeat.getByRole('heading',{name:'Dungeon defeat',exact:true});
  const continueButton=defeat.getByRole('button',{name:'Continue',exact:true});
  const activate=(button: Locator)=>isMobile?button.tap():button.press('Enter');
  await expect(heading).toBeFocused({ timeout: DUNGEON_OUTCOME_TIMEOUT_MS });
  expect((await snapshot(page)).phase).toBe('defeat');
  await expect(page.locator('#main-menu')).toHaveCount(0);
  const log=await downloadCombatLog(page,activate);
  expect(log.groups.at(-1)?.entries.at(-1)).toMatchObject({
   type:'battleEnded',result:{outcome:'playerLoss'},text:'Defeat',
  });
  await expect(continueButton).toBeVisible();
  await expect(page.locator('#main-menu')).toHaveCount(0);
  expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).payload.phase,DUNGEON_KEYS.primary)).toBe('battle');
  await activate(continueButton);
  await expect(heading).toBeVisible();
  await expect(page.locator('#main-menu')).toHaveCount(0);
  await activate(defeat.getByRole('button',{name:'Save recovery',exact:true}));
  await expect(page.getByRole('dialog',{name:'Saving journey',exact:true})).toBeVisible();
  await page.evaluate(()=>window.dispatchEvent(new Event('test-release-defeat-write')));
  const inBattleRecovery=page.getByRole('dialog',{name:'Dungeon save recovery',exact:true});
  await expect(inBattleRecovery.getByRole('button',{name:'Export primary save',exact:true})).toBeVisible();
  expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).payload.phase,DUNGEON_KEYS.primary)).toBe('defeat');
  await inBattleRecovery.getByRole('button',{name:'Close',exact:true}).click();
  const summary=page.getByRole('dialog',{name:'Dungeon defeat',exact:true});
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('Deepest floor');
  await expect(summary).toContainText('Battles won');
  await expect(summary).toContainText('Active playtime');
  await expect(page.getByRole('button',{name:'Export combat log',exact:true})).toHaveCount(0);
  await summary.getByRole('button',{name:'Hall of Records',exact:true}).click();
  const records=page.getByRole('dialog',{name:'Hall of Records',exact:true});
  await expect(records).toContainText('No finished journeys recorded yet.');
  await lockOwner.evaluate(()=>window.dispatchEvent(new Event('test-release-defeat-history')));
  await expect(records).toContainText('Dungeon · Defeat');
  await records.getByRole('button',{name:'Close',exact:true}).click();
 }finally{await lockOwner.close();}
 const readRecords = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).records, RUN_RECORD_KEYS.primary);
 const readSlots = () => page.evaluate(keys => [localStorage.getItem(keys.primary), localStorage.getItem(keys.backup)], DUNGEON_KEYS);
 const recorded = await readRecords(), slots = await readSlots();
 expect(recorded).toMatchObject([{ id: entry.id, outcome: 'defeat' }]);
 await page.reload();
 await expect(page.locator('#main-menu')).toBeVisible();
 await expect(page.getByRole('dialog', { name: 'Dungeon defeat', exact: true })).toHaveCount(0);
 expect(await readRecords()).toEqual(recorded);
 expect(await readSlots()).toEqual(slots);
 await page.goto('./?game=dungeon');
 await expect(page.locator('#main-menu')).toBeVisible();
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Save recovery',exact:true}).click();
 await page.getByRole('link',{name:'Dungeon',exact:true}).click();
 const recovery=page.getByRole('dialog',{name:'Dungeon save recovery',exact:true});
 await expect(recovery.getByRole('button',{name:'Export primary save',exact:true})).toBeVisible();
 await expect(recovery.getByRole('button',{name:'Continue primary dungeon',exact:true})).toHaveCount(0);
 await expect(recovery.getByRole('button',{name:'Export backup save',exact:true})).toBeVisible();
 await expect(recovery.getByRole('button',{name:'Continue backup dungeon',exact:true})).toHaveCount(0);
 await expect(recovery.getByRole('button',{name:'Remove primary save',exact:true})).toHaveCount(0);
 await expect(recovery).toContainText('Remove the earlier checkpoint before removing the defeated save.');
 await recovery.getByRole('button',{name:'Remove backup save',exact:true}).click();
 await page.getByRole('button',{name:'Remove reviewed save',exact:true}).click();
 await expect(recovery.getByRole('button',{name:'Remove primary save',exact:true})).toBeVisible();
 await page.goto('./');
 await expect(page.getByRole('button',{name:'Continue',exact:true})).toBeDisabled();
 const newGame=page.getByRole('button',{name:'New Game',exact:true});
 if(isMobile)await newGame.tap();else{await newGame.focus();await page.keyboard.press('Enter');}
 await expect(page.locator('#dungeon-map')).toBeVisible();
 await expect(page.getByRole('dialog')).toHaveCount(0);
 expect((await snapshot(page)).id).not.toBe(entry.id);
 expect((await snapshot(page)).party.every(h=>h.hp>0)).toBe(true);expect((await snapshot(page)).floors).toHaveLength(1);
 expect(await readRecords()).toEqual(recorded);
});
test('visibility interruption finishes an accepted terminal presentation exactly once', { tag: '@desktop-chromium-portrait-webkit' }, async({page})=>{
 const f=dungeonVictoryBoundary(1,0);if(!f)throw Error('fixture changed');await openSavedDungeon(page,f.snapshot);await expect(page.locator('#game')).toHaveAttribute('data-phase','player');
 const cmd=f.command,state=(await readSession(page)).state;if(cmd.type!=='useAbility')throw Error('expected attack');
 await page.locator(`[data-action="${cmd.abilityId==='ability:basic_attack'?'basic':cmd.abilityId}"]`).click();const target=state.units.find(u=>u.id===('unitId'in cmd.target?cmd.target.unitId:'missileTargets'in cmd.target?cmd.target.missileTargets[0]:-1))!;
 await page.locator('#battle-target').selectOption(`${target.cell.x},${target.cell.y}`);
 await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+1000));await page.locator('#battle-review').click({force:true});const committed=await snapshot(page);expect(committed.phase).toBe('reward');
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});await page.clock.resume();
 await expect(page.locator('#dungeon-screen')).toBeVisible();expect(await snapshot(page)).toEqual(committed);
});

for (const departure of ['reload', 'close'] as const)
test(`${departure} recovers the last four seconds exactly once across a held dungeon lock`, { tag: '@desktop-chromium-portrait-webkit' }, async ({page: original, context}) => {
 const holder = await context.newPage();
 try {
  await holder.goto('./');
  await context.addInitScript(() => {
    let now = 0;
    Object.defineProperty(performance, 'now', { value: () => now });
    document.hasFocus = () => true;
    window.addEventListener('advance-playtime', () => { now = 4000; });
  });
  let page = original;
  if (departure === 'close') {
    const opened = holder.waitForEvent('popup');
    await holder.evaluate(() => { window.open('about:blank'); });
    page = await opened;
  }
  await openSavedDungeon(page, freshDungeon('reload-clock', 13, undefined, true));
  await holder.evaluate(key => new Promise<void>(acquired => {
    void navigator.locks.request(key, () => new Promise<void>(release => {
      window.addEventListener('release-clock', () => release(), { once: true }); acquired();
    }));
  }), DUNGEON_KEYS.primary);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('advance-playtime'));
    window.dispatchEvent(new Event('blur'));
  });
  await expect.poll(() => holder.evaluate(async key =>
    (await navigator.locks.query()).pending?.filter(lock => lock.name === key).length, DUNGEON_KEYS.primary)).toBe(1);
  if (departure === 'reload') {
    await page.reload();
  } else {
    const closed = page.waitForEvent('close');
    await page.evaluate(() => window.close());
    await closed;
    page = original;
    await page.goto('./?game=dungeon');
  }
  await holder.evaluate(() => window.dispatchEvent(new Event('release-clock')));
  const storedTime = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).payload.stats.activeMs, DUNGEON_KEYS.primary);
  await expect.poll(storedTime).toBe(4000);
  await page.reload(); await expectDungeonResumed(page);
  expect((await snapshot(page)).stats?.activeMs).toBe(4000);
  expect(await storedTime()).toBe(4000);
 } finally { await holder.close(); }
});

test('a committed battle opens while another tab owns the write lock', { tag: '@desktop-chromium-portrait-webkit' }, async ({page, context}) => {
 const ready = atEncounter(freshDungeon('resume-with-writer-held', 13));
 const entered = startDungeonBattle(ready);
 if (!entered.ok) throw Error(entered.reason);
 const battle = entered.state.activeBattle!;
 const activeIndex = battle.initiative.findIndex(id => battle.units.some(unit => unit.id === id && unit.side === 'player'));
 const saved = { ...entered.state, activeBattle: { ...battle, activeIndex } };
 const writer = DUNGEON_KEYS.primary + ':writer';
 // Freeze the unrelated active-time checkpoint so these checks isolate encounter publication.
 await page.addInitScript(() => { document.hasFocus = () => false; });
 const holder = await context.newPage();
 try {
  await holder.goto('./');
  await holder.evaluate(key => new Promise<void>(acquired => {
   void navigator.locks.request(key, () => new Promise<void>(() => acquired()));
  }), writer);

  await openSavedDungeon(page, ready);
  const savedText = () => page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary);
  const before = await savedText();
  await page.getByRole('button', { name: 'Enter encounter', exact: true }).click();
  await expect(page.locator('.dungeon-status')).toContainText('another tab is saving');
  expect(await savedText()).toBe(before);

  await openSavedDungeon(page, saved);
  await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player');
  expect((await readSession(page)).state).toEqual(saved.activeBattle);
  const encoded = encodeDungeon(saved);
  if (!encoded.ok) throw Error(encoded.reason);
  expect(await savedText()).toBe(encoded.text);
  expect(await page.evaluate(async key =>
   (await navigator.locks.query()).held?.some(lock => lock.name === key), writer)).toBe(true);
 } finally {
  await holder.close();
 }
});

test('dungeon tabs serialize spatial publication and refuse the stale owner', { tag: '@desktop-chromium-portrait-webkit' }, async ({page,context,isMobile}) => {
  // Freeze only playtime; the origin Web Lock and both tabs are real.
  await context.addInitScript(()=>Object.defineProperty(performance,'now',{value:()=>0}));
  const initial = freshDungeon('exclusive-spatial-tabs',13,undefined,true);
  await openSavedDungeon(page,initial);
  const other = await context.newPage();await other.goto('./?game=dungeon'); await expectDungeonResumed(other);
  const floor = initial.floors[0], map = floorMap(floor.descriptor);
  const destination = neighbors(floor.position,map.width,map.height).find(n => map.cells[n] && !floor.exploration.pois.some(p => poiCell(p,map.width) === n))!;
  const delta = destination-floor.position, direction = delta === -map.width ? 'north' : delta === map.width ? 'south' : delta === 1 ? 'east' : 'west';
  // Hold the actual origin Web Lock; both rendered owners must wait without publishing.
  await page.evaluate(key => {
    const state = window as unknown as {releaseDungeonLock: () => void; dungeonLockHeld: boolean};
    void navigator.locks.request(key,async () => {state.dungeonLockHeld=true;await new Promise<void>(resolve => {state.releaseDungeonLock=resolve;});});
  },DUNGEON_KEYS.primary);
  await expect.poll(() => page.evaluate(() => (window as unknown as {dungeonLockHeld:boolean}).dungeonLockHeld)).toBe(true);
  const step = async (tab: Page) => {
    const button = tab.locator('#dungeon-step-'+direction);
    if (isMobile) await button.tap(); else await button.click();
  };
  await step(page);
  await expect.poll(() => page.evaluate(async key =>
    (await navigator.locks.query()).pending?.filter(lock => lock.name === key).length, DUNGEON_KEYS.primary)).toBe(1);
  await step(other);
  await expect(other.locator('.dungeon-status')).toContainText('another tab is saving');
  expect(await snapshot(page)).toEqual(initial); expect(await snapshot(other)).toEqual(initial);
  await page.evaluate(() => (window as unknown as {releaseDungeonLock:()=>void}).releaseDungeonLock());
  await expect.poll(async () => (await snapshot(page)).stats?.movesTaken).toBe(1);
  // Another attempt after the write is visible must also refuse the stale owner via CAS.
  await expect.poll(() => other.evaluate(key => JSON.parse(localStorage.getItem(key)!).payload.stats.movesTaken, DUNGEON_KEYS.primary)).toBe(1);
  await step(other);
  await expect(other.locator('.dungeon-status')).toContainText('changed');
  expect(await snapshot(other)).toEqual(initial);
  const durable = await page.evaluate(keys => ({primary:localStorage.getItem(keys.primary),backup:localStorage.getItem(keys.backup)}),DUNGEON_KEYS);
  expect(JSON.parse(durable.primary!).payload).toEqual(await snapshot(page));
  expect(JSON.parse(durable.backup!).payload.stats.movesTaken).toBe(0);
  await other.close();
 });
