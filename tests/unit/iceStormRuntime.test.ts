import { assert, expect, it } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticIceStormBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewIceStorm } from '../../src/domain/combat';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { FIREBALL_CANDIDATE } from '../../src/domain/fireball';
import { previewMove, previewMovement } from '../../src/domain/grid';
import { activeIceStormCast, ICE_STORM, ICE_STORM_CANDIDATE, scopedIceStormProfile } from '../../src/domain/iceStorm';
import { MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { runContext } from '../helpers/runItemFixtures';

const scope={policy:CLASS_FEAT_PROGRESSION_VERSION,mode:'local-dungeon',runId:'ice-witness',revision:8} as const;
const mapId='map:forest_ruins';
const xy=(x:number,y:number)=>({x,y});
const center=xy(2,2);
const cast={type:'useAbility',unitId:3,abilityId:ICE_STORM.id,target:{cell:center}} as const;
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
    ...(picked?[{earnedTier:8 as const,candidateId:ICE_STORM_CANDIDATE}]:[]),
  ]:[]})),context);
  assert(save.ok);
  const admission={...scope,checkpoint:'synthetic-ice-storm-ready-8'};
  return {admission,source:{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:save.text,party} as const};
}

const activeId=(state:BattleState)=>state.initiative[state.activeIndex];

function fixture(mageHp=25, authored=base) {
  const {admission,source}=checkpoint(mageHp);
  const projection=projectSyntheticIceStormBattle(admission,source,authored);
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

it('requires the exact synthetic chosen local checkpoint and rejects copied catalogs',()=>{
  const {admission,source}=checkpoint(), pending=checkpoint(25,false);
  expect(projectClassFeatBattle(admission,source,base)).toBeNull();
  expect(admitClassFeatCombatOption(pending.admission,pending.source.context,base,'mage',ICE_STORM_CANDIDATE,pending.source.featText)).not.toBe('admitted');
  expect(projectSyntheticIceStormBattle(pending.admission,pending.source,base)).toBeNull();
  expect(projectSyntheticIceStormBattle({...admission,checkpoint:'other'},source,base)).toBeNull();
  expect(projectSyntheticIceStormBattle(admission,{...source,hasActiveBattle:true},base)).toBeNull();
  expect(projectSyntheticIceStormBattle({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},base)).toBeNull();
  const {catalog,ready}=fixture();
  expect(scopedIceStormProfile(catalog)).toBe(ICE_STORM);
  expect(scopedIceStormProfile(Object.freeze({...catalog}))).toBeNull();
  expect(readBattleState(ready,{...catalog})).toEqual({ok:false,reason:'invalidState'});
  const spent={...ready,units:ready.units.map(unit=>unit.id===3?{...unit,hasActed:true,
    iceStorm:{castRound:ready.round,center,casterId:5}}:unit)};
  expect(readBattleState({...spent,commandCount:1},catalog)).toEqual({ok:false,reason:'invalidState'});
});

it('casts without a save, retains the move, applies entry costs to preview and dispatch, and replays exactly',()=>{
  const {initial,ready,catalog,history,use,wait}=fixture();
  const planned=previewIceStorm(ready,cast,catalog);
  assert(planned.ok);
  expect(planned.targets.map(unit=>unit.unitId)).toEqual([1,3,4]);
  expect(previewMove(ready,move,catalog)).toMatchObject({ok:true,cost:1});
  const burst=use(ready,cast);
  expect(burst.events.slice(0,2).map(e=>e.type)).toEqual(['abilityUsed','iceStormBurst']);
  expect(burst.events.some(e=>e.type==='saveRolled')).toBe(false);
  expect(burst.state.rng.cursor-ready.rng.cursor).toBe(5);
  expect(burst.state.units.find(unit=>unit.id===3)).toMatchObject({hasActed:true,hasMoved:false});
  expect(previewMove(burst.state,move,catalog)).toMatchObject({ok:true,cost:2,path:[xy(1,2),center]});
  expect(previewMovement(burst.state,3,catalog)).toMatchObject({ok:true,cells:expect.arrayContaining([{cell:center,cost:2}])});
  const moved=use(burst.state,move);
  expect(moved.state.rng).toEqual(burst.state.rng);
  expect(moved.events.map(event=>event.type)).toEqual(['moved']);
  let current=moved.state, expiries=0;
  do {
    const next=wait(current);
    expiries+=next.events.filter(event=>event.type==='iceStormExpired').length;
    current=next.state;
  } while(activeId(current)!==3 && current.round<=ready.round+1);
  expect(expiries).toBe(1);
  expect(activeIceStormCast(current,catalog)).toBeUndefined();
  expect(dispatch(current,cast,catalog)).toEqual({ok:false,reason:'useExhausted'});
  expect(replayCommandSequence(initial,history,catalog)).toMatchObject({ok:true,state:current});
});

it('settles all victims before advancing past a defeated caster and expires through its skipped slot',()=>{
  const {ready,catalog,use,wait}=fixture(1);
  const burst=use(ready,cast);
  expect(burst.events).toContainEqual({type:'defeated',unitId:3});
  const lastDamage=burst.events.findIndex(e=>e.type==='damaged' && e.unitId===4);
  expect(lastDamage).toBeGreaterThan(burst.events.findIndex(e=>e.type==='defeated' && e.unitId===3));
  expect(lastDamage).toBeLessThan(burst.events.findIndex(e=>e.type==='turnEnded'));
  expect(activeIceStormCast(burst.state,catalog)).toBeDefined();
  let current=burst.state;
  for (let i=0;i<current.units.length;i++) {
    const step=wait(current);
    current=step.state;
    if (!step.events.some(e=>e.type==='iceStormExpired')) continue;
    expect(activeId(current)).not.toBe(3);
    expect(activeIceStormCast(current,catalog)).toBeUndefined();
    return;
  }
  throw Error('Never expired');
});

it('can cast after moving and clears terrain on an atomic win',()=>{
  const terminalBase={...base,maps:{...base.maps,[mapId]:{...base.maps[mapId],spawns:spawns.slice(0,4)}},
    enemies:{...base.enemies,goblin_grunt:{...base.enemies.goblin_grunt,stats:{...base.enemies.goblin_grunt.stats,maxHp:1}}}};
  const {ready,use}=fixture(25,terminalBase);
  const moved=use(ready,{type:'move',unitId:3,to:xy(1,1)});
  const result=use(moved.state,cast);
  expect(result.state.outcome).toBe('playerWin');
  expect(result.state.units.find(unit=>unit.id===3)).toMatchObject({hasMoved:true,hasActed:true});
  expect(result.state.units.every(unit=>!Object.hasOwn(unit,'iceStorm'))).toBe(true);
  expect(result.events.at(-1)).toEqual({type:'battleEnded',outcome:'playerWin'});
});
