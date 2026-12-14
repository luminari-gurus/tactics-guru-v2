import { assert, expect, it, vi } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { planEnemyTurn, runEnemyTurn } from '../../src/domain/ai';
import { battleEntryCost, battleLineOfSightBlocked } from '../../src/domain/battleTerrain';
import { routeDistances } from '../../src/domain/routes';
import { enemyThreats } from '../../src/domain/threat';
import { hoverPreview } from '../../src/ui/targetPreview';
import { readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticIceStormBattle, projectSyntheticSolidFogBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility } from '../../src/domain/combat';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { FIREBALL, FIREBALL_CANDIDATE } from '../../src/domain/fireball';
import { previewMove } from '../../src/domain/grid';
import { MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { activeSolidFogCast, activeSolidFogCells, solidFogSlotsRemaining, SOLID_FOG, SOLID_FOG_CANDIDATE, scopedSolidFogProfile } from '../../src/domain/solidFog';
import { previewTacticalPlan } from '../../src/domain/tacticalPlan';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { actionCommand, friendlyFire, groundSpellCenters, ownedAbilities } from '../../src/ui/battleActions';
import { BattleSelection, selectableSpecials } from '../../src/ui/battleSelection';
import { battleGroundTargetOptions, eventText } from '../../src/ui/hud';
import { drawSolidFogMarker } from '../../src/phaser/solidFogMarker';
import { hudTargetInfo } from '../helpers/hudTargetInfo';
import { runContext } from '../helpers/runItemFixtures';

const scope={policy:CLASS_FEAT_PROGRESSION_VERSION,mode:'local-dungeon',runId:'fog-witness',revision:8} as const;
const mapId='map:forest_ruins';
const xy=(x:number,y:number)=>({x,y});
const center=xy(2,2);
const cast={type:'useAbility',unitId:3,abilityId:SOLID_FOG.id,target:{cell:center}} as const;
const move={type:'move',unitId:3,to:center} as const;
const spawns:MapRecord['spawns']=[
  {id:1,side:'heroes',unitId:'fighter',x:2,y:3},
  {id:2,side:'heroes',unitId:'ranger',x:1,y:5},
  {id:3,side:'heroes',unitId:'mage',x:1,y:2},
  {id:4,side:'enemies',unitId:'goblin_grunt',x:2,y:1},
  {id:5,side:'enemies',unitId:'goblin_grunt',x:6,y:5},
];
const content=runContext.catalog, map=content.maps[mapId];
const base:ContentCatalog={...content,maps:{...content.maps,[mapId]:{...map,spawns,cells:map.cells.map(tile=>
  ({...tile,elevation:0,terrainId:'grass'}))}}};

function checkpoint(mageHp=25,picked=true) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='mage'?1320:0,hp:heroId==='mage'?mageHp:12}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const save=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='mage'?[
    {earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE},
    {earnedTier:6,candidateId:FIREBALL_CANDIDATE},
    ...(picked?[{earnedTier:8 as const,candidateId:SOLID_FOG_CANDIDATE}]:[]),
  ]:[]})),context);
  assert(save.ok);
  const admission={...scope,checkpoint:'synthetic-solid-fog-ready-8'};
  return {admission,source:{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:save.text,party} as const};
}

const activeId=(state:BattleState)=>state.initiative[state.activeIndex];

function fixture(mageHp=25, authored=base) {
  const {admission,source}=checkpoint(mageHp);
  const projection=projectSyntheticSolidFogBattle(admission,source,authored);
  assert(projection);
  const {catalog,party}=projection;
  const initial=initializeDungeonBattle(mapId,19,catalog,party,{consumables:[],equipment:[],assignments:[]},false);
  assert(initial);
  const history:Command[]=[];
  function use(state:BattleState,cmd:Command) {
    const result=dispatch(state,cmd,catalog);
    assert(result.ok,JSON.stringify(result));
    expect(readBattleState(result.state,catalog).ok).toBe(true);
    history.push(cmd);
    return result;
  }
  function wait(state:BattleState) {return use(state,{type:'endTurn',unitId:activeId(state)});}
  let ready=initial;
  for (let i=0;i<ready.units.length && activeId(ready)!==3;i++) ready=wait(ready).state;
  expect(activeId(ready)).toBe(3);
  return {initial,ready,catalog,history,use,wait};
}

it('admits only a selected synthetic Mage ledger, rejecting ordinary, copied and foreign scope',()=>{
  const {admission,source}=checkpoint(), pending=checkpoint(25,false);
  expect(projectSyntheticSolidFogBattle(pending.admission,pending.source,base)).toBeNull();
  expect(projectClassFeatBattle(admission,source,base)).toBeNull();
  expect(projectSyntheticIceStormBattle(admission,source,base)).toBeNull();
  expect(admitClassFeatCombatOption(admission,source.context,base,'mage',SOLID_FOG_CANDIDATE,pending.source.featText)).not.toBe('admitted');
  expect(projectSyntheticSolidFogBattle({...admission,checkpoint:'other'},source,base)).toBeNull();
  expect(projectSyntheticSolidFogBattle({...admission,revision:7},source,base)).toBeNull();
  expect(projectSyntheticSolidFogBattle(admission,{...source,hasActiveBattle:true},base)).toBeNull();
  expect(projectSyntheticSolidFogBattle({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},base)).toBeNull();
  const {catalog,ready}=fixture();
  expect(scopedSolidFogProfile(catalog)).toBe(SOLID_FOG);
  expect(readBattleState(ready,{...catalog})).toEqual({ok:false,reason:'invalidState'});
  const fakeMarker={...ready,commandCount:1,units:ready.units.map(unit=>unit.id===3?{...unit,hasActed:true,
    solidFog:{casterId:4,castRound:ready.round,center}}:unit)};
  expect(readBattleState(fakeMarker,catalog)).toEqual({ok:false,reason:'invalidState'});
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true);
  expect(ownedAbilities(session)).toContain(SOLID_FOG);
  expect(actionCommand(session,SOLID_FOG.id,center)).toEqual(cast);
  const unissued:BattleSession=Object.create(session,{catalog:{value:{...catalog}}});
  expect(ownedAbilities(unissued)).not.toContain(SOLID_FOG);
  expect(actionCommand(unissued,SOLID_FOG.id,center)).toBeNull();
  expect(groundSpellCenters(unissued,SOLID_FOG.id)).toBeNull();
  const ordinary=projectClassFeatBattle(pending.admission,pending.source,base);
  assert(ordinary);
  expect(ordinary.catalog.abilities[SOLID_FOG.id]).toBeUndefined();
});

it('casts without HP or RNG changes, retains movement, expires once at two circuits and replays exactly',()=>{
  const {initial,ready,catalog,use,wait,history}=fixture();
  const expected=previewAbility(ready,cast,catalog);
  assert(expected.ok && 'kind' in expected && expected.kind==='solidFog');
  const result=use(ready,cast);
  expect(result.events).toEqual([{type:'abilityUsed',unitId:3,abilityId:SOLID_FOG.id,target:cast.target},
    {type:'solidFogCast',unitId:3,cells:expected.cells}]);
  expect(result.state.rng).toEqual(ready.rng);
  expect(result.state.units.map(unit=>unit.hp)).toEqual(ready.units.map(unit=>unit.hp));
  expect(result.state.units.find(unit=>unit.id===3)).toMatchObject({hasMoved:false,hasActed:true});
  expect(previewMove(result.state,move,catalog)).toMatchObject({ok:true});
  let current=use(result.state,move).state, expiries=0;
  for (let i=0;i<current.units.length*2;i++) {
    const step=wait(current);
    current=step.state;
    expiries+=step.events.filter(event=>event.type==='solidFogExpired').length;
    if (current.round===ready.round+1 && activeId(current)===3) {
      expect(activeSolidFogCast(current,catalog)).toBeDefined();
      expect(dispatch(current,cast,catalog)).toEqual({ok:false,reason:'useExhausted'});
    }
  }
  expect(current.round).toBe(ready.round+2);
  expect(expiries).toBe(1);
  expect(activeSolidFogCast(current,catalog)).toBeUndefined();
  expect(current.units.find(unit=>unit.id===3)?.solidFog).toBeDefined();
  expect(replayCommandSequence(initial,history,catalog)).toMatchObject({ok:true,state:current});
});

it('uses the moved caster for planned targeting; the spent move is not refunded',()=>{
  const {ready,catalog,use}=fixture();
  const distant={...cast,target:{cell:xy(7,2)}};
  expect(previewAbility(ready,distant,catalog)).toEqual({ok:false,reason:'outOfRange'});
  const planned=previewTacticalPlan(ready,move,distant,catalog);
  assert(planned.ok);
  const moved=use(ready,move).state;
  expect(previewAbility(moved,distant,catalog)).toEqual(planned.preview);
  expect(use(moved,distant).state.units.find(unit=>unit.id===3)).toMatchObject({hasMoved:true,hasActed:true});
});

it('survives a caster defeated after the first circuit and expires through the skipped slot',()=>{
  const {ready,catalog,use,wait}=fixture(1);
  let current=use(ready,cast).state;
  do {current=wait(current).state;} while(activeId(current)!==3);
  const blast={...cast,abilityId:FIREBALL.id};
  const fatal=use(current,blast);
  expect(fatal.events).toContainEqual({type:'defeated',unitId:3});
  current=fatal.state;
  expect(activeSolidFogCast(current,catalog)).toBeDefined();
  for (let i=0;i<current.units.length;i++) {
    const step=wait(current);
    current=step.state;
    if (step.events.some(event=>event.type==='solidFogExpired')) {
      expect(activeId(current)).not.toBe(3);
      expect(activeSolidFogCast(current,catalog)).toBeUndefined();
      return;
    }
  }
  throw Error('Fog never expired');
});

it('clears the marker when combat ends before expiry',()=>{
  const terminalBase={...base,maps:{...base.maps,[mapId]:{...base.maps[mapId],spawns:spawns.slice(0,4)}},
    enemies:{...base.enemies,goblin_grunt:{...base.enemies.goblin_grunt,stats:{...base.enemies.goblin_grunt.stats,maxHp:1}}}};
  const {ready,use,wait}=fixture(25,terminalBase);
  let current=use(ready,cast).state;
  do {current=wait(current).state;} while(activeId(current)!==3);
  const result=use(current,{...cast,abilityId:FIREBALL.id});
  expect(result.state.outcome).toBe('playerWin');
  expect(result.state.units.every(unit=>!Object.hasOwn(unit,'solidFog'))).toBe(true);
  expect(result.events.at(-1)).toEqual({type:'battleEnded',outcome:'playerWin'});
});

it('charges full uphill entry once but not a direct exit, for both preview and recorded movement',()=>{
  const uphill={...base,maps:{...base.maps,[mapId]:{...base.maps[mapId],cells:base.maps[mapId].cells.map(tile=>
    tile.x===center.x && tile.y===center.y ? {...tile,elevation:1} : tile)}}};
  const {ready,catalog,use}=fixture(25,uphill);
  expect(previewMove(ready,move,catalog)).toMatchObject({ok:true,cost:2});
  const fogged=use(ready,cast).state;
  expect(previewMove(fogged,move,catalog)).toMatchObject({ok:true,cost:4});
  const exit={...move,to:xy(1,1)};
  expect(previewMove(fogged,exit,catalog)).toMatchObject({ok:true,cost:1});
  const moved=use(fogged,exit);
  expect(moved.events.map(event=>event.type)).toEqual(['moved']);
  expect(moved.state.rng).toEqual(ready.rng);
  expect(moved.state.units.map(unit=>unit.hp)).toEqual(ready.units.map(unit=>unit.hp));
  // Reverse pursuit still charges the forward destination for uphill entry.
  const stats={move:5,jump:1}, cost=battleEntryCost(fogged,catalog);
  const map=catalog.maps[mapId], origin=xy(1,2);
  expect(routeDistances(map,catalog,stats,origin,new Set(),false,cost).get('2,2')).toBe(4);
  expect(routeDistances(map,catalog,stats,center,new Set(),true,cost).get('1,2')).toBe(4);
  expect(routeDistances(map,catalog,stats,origin,new Set(),true,cost).get('2,2')).toBe(2);
});

it('blocks crossing shots in combat, planned actions, AI and hover until exact expiry',()=>{
  const corridor:MapRecord={...base.maps[mapId],width:16,height:1,
    cells:Array.from({length:16},(_,x)=>({x,y:0,elevation:0,terrainId:'grass'})),
    spawns:[{id:1,side:'heroes',unitId:'fighter',x:0,y:0},{id:2,side:'heroes',unitId:'ranger',x:15,y:0},
      {id:3,side:'heroes',unitId:'mage',x:1,y:0},{id:4,side:'enemies',unitId:'goblin_archer',x:5,y:0}]};
  const archer=base.enemies.goblin_archer;
  const content={...base,maps:{...base.maps,[mapId]:corridor},
    enemies:{...base.enemies,goblin_archer:{...archer,stats:{...archer.stats,move:2}}}};
  const {ready,catalog,use,wait}=fixture(25,content);
  const burst={...cast,target:{cell:xy(3,0)}};
  const mageCell=xy(1,0), archerCell=xy(5,0);
  const missile={type:'useAbility',unitId:3,abilityId:'ability:magic_missile',target:{unitId:4}} as const;
  const bow={type:'useAbility',unitId:4,abilityId:'ability:shortbow_shot',target:{unitId:3}} as const;
  expect(previewAbility(ready,missile,catalog).ok).toBe(true);
  expect(enemyThreats(ready,catalog)).toMatchObject({ok:true,targets:expect.arrayContaining([3])});
  const castState=use(ready,burst).state;
  expect(battleLineOfSightBlocked(catalog,castState,mageCell,archerCell)).toBe(true);
  expect(battleLineOfSightBlocked(catalog,castState,archerCell,mageCell)).toBe(true);
  expect(battleLineOfSightBlocked(catalog,castState,mageCell,xy(2,0))).toBe(false);
  expect(battleLineOfSightBlocked(catalog,castState,xy(2,0),archerCell)).toBe(true);
  const forecasts=enemyThreats(castState,catalog); assert(forecasts.ok);
  expect(forecasts.targets).not.toContain(3);
  let current=castState;
  do {current=wait(current).state;} while(activeId(current)!==4);
  const blocked={ok:false,reason:'blockedLos'};
  expect(previewAbility(current,bow,catalog)).toEqual(blocked);
  expect(dispatch(current,bow,catalog)).toEqual(blocked);
  const plan=planEnemyTurn(current,4,catalog);assert(plan.ok);
  expect(plan.commands.some(command=>command.type==='useAbility')).toBe(false);
  expect(runEnemyTurn(current,4,catalog)).toMatchObject({ok:true,commands:plan.commands});
  do {current=wait(current).state;} while(activeId(current)!==3);
  const session=new BattleSession(catalog,current,current.seed,undefined,true);
  expect(hoverPreview(session,mageCell)?.cells).not.toContainEqual(archerCell);
  expect(previewAbility(current,missile,catalog)).toEqual(blocked);
  expect(previewTacticalPlan(current,{...move,to:xy(2,0)},missile,catalog)).toEqual(blocked);
  do {current=wait(current).state;} while(activeId(current)!==3);
  expect(activeSolidFogCast(current,catalog)).toBeUndefined();
  expect(previewAbility(current,missile,catalog).ok).toBe(true);
  expect(enemyThreats(current,catalog)).toMatchObject({ok:true,targets:expect.arrayContaining([3])});
});

it('shares clipped target preview and cancel between direct rail and radial ground controls',()=>{
  const clipped={...base,maps:{...base.maps,[mapId]:{...base.maps[mapId],cells:base.maps[mapId].cells.map(tile=>
    tile.x===3 && tile.y===2 ? {...tile,terrainId:'forest' as const} : tile)}}};
  const {ready,catalog}=fixture(25,clipped);
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true), controls=new BattleSelection(session);
  const centers=groundSpellCenters(session,SOLID_FOG.id);
  assert(centers);
  vi.stubGlobal('Option',class {constructor(readonly label:string,readonly value:string){}});
  try {
    const options=battleGroundTargetOptions(session,SOLID_FOG.id,null,centers);
    expect(options.find(option=>option.value==='2,2')?.label).toContain('Solid Fog');
    expect(options.some(option=>option.value==='3,2' || option.value==='4,2')).toBe(false);
  } finally {vi.unstubAllGlobals();}
  controls.setAction(SOLID_FOG.id);
  controls.selectCell(center);
  expect(session.pending).toEqual(cast);
  expect(controls.overlays().map(tile=>tile.cell)).toEqual([xy(2,1),xy(1,2),center,xy(2,3)]);
  expect(controls.message).toMatch(/both sides: double movement cost.*blocks sight.*no damage or save/);
  expect(friendlyFire(session,cast)).toBe('');
  controls.clear();
  const empty=xy(1,1);
  expect(selectableSpecials(session,empty)).toContain(SOLID_FOG);
  expect(controls.commitSpecial(empty,SOLID_FOG.id)).toMatchObject({ok:true,commit:true});
  expect(session.pending).toMatchObject({target:{cell:empty}});
  controls.clear();
  expect(session.confirm()).toBeNull();
  expect(session.state).toEqual(ready);
});

it('prepares the exact moved-origin cloud and cancels the compound choice without spending either budget',()=>{
  const {ready,catalog}=fixture();
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true), controls=new BattleSelection(session);
  const distant=xy(7,2), follow={...cast,target:{cell:distant}};
  expect(previewAbility(ready,follow,catalog)).toEqual({ok:false,reason:'outOfRange'});
  controls.startPlan();
  expect(controls.choosePlanDestination(center)).toBe(true);
  expect(controls.commitSpecial(center,SOLID_FOG.id)).toMatchObject({ok:true,commit:false});
  controls.selectCell(distant);
  const preview=previewTacticalPlan(ready,move,follow,catalog);
  assert(preview.ok && 'kind' in preview.preview && preview.preview.kind==='solidFog');
  expect(controls.overlays().map(tile=>tile.cell)).toEqual(preview.preview.cells);
  expect(session.pendingPlan).toEqual({move,ability:follow});
  expect(controls.message).toContain('Solid Fog');
  controls.clear();
  expect(session.confirmPlan()).toBeNull();
  expect(session.state).toEqual(ready);
});

it('renders stationary bands and shows duration and one truthful expiry from the active state',()=>{
  const {ready,catalog,use,wait}=fixture();
  const castResult=use(ready,cast);
  const fog=activeSolidFogCast(castResult.state,catalog);
  assert(fog);
  const recorded=castResult.events.find(event=>event.type==='solidFogCast');
  assert(recorded?.type==='solidFogCast');
  expect(activeSolidFogCells(castResult.state,catalog)).toEqual(recorded.cells);
  expect(solidFogSlotsRemaining(castResult.state,fog)).toBe(2);
  const marker={lineStyle:vi.fn(),lineBetween:vi.fn()};
  for(const method of Object.values(marker))method.mockReturnValue(marker);
  drawSolidFogMarker(marker as unknown as Parameters<typeof drawSolidFogMarker>[0]);
  expect(marker.lineBetween.mock.calls.every(([,fromY,,toY])=>fromY===toY)).toBe(true);
  expect(marker.lineBetween).toHaveBeenCalledTimes(6);
  let current=castResult.state, expiries=0;
  for(let i=0;i<current.units.length*2;i++){
    const next=wait(current); current=next.state;
    if(current.round===ready.round+1 && activeId(current)===3)expect(solidFogSlotsRemaining(current,fog)).toBe(1);
    for(const event of next.events)if(event.type==='solidFogExpired'){
      expect(eventText(event,id=>String(id))).toBe('Solid Fog expires'); expiries++;
    }
  }
  expect(expiries).toBe(1);
  expect(solidFogSlotsRemaining(current,fog)).toBe(0);
  expect(activeSolidFogCells(current,catalog)).toEqual([]);
});

it('keeps the Solid Fog warning on a defeated-only Move destination',()=>{
  const {ready,catalog,use}=fixture();
  const {state}=use(ready,cast);
  const units=state.units.map(u=>u.id===4?{...u,hp:0,cell:center}:u);
  const session=new BattleSession(catalog,{...state,units},state.seed);
  const {info,inspect,render}=hudTargetInfo(session,center);
  render('move');
  expect(info.textContent.startsWith('Solid Fog: double entry cost and blocked sight')).toBe(true);
  expect(inspect.hidden).toBe(true);
  expect(inspect.dataset.unitId).toBe('');
});
