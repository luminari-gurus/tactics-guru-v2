import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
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
import { activeSolidFogCast, SOLID_FOG, SOLID_FOG_CANDIDATE, scopedSolidFogProfile } from '../../src/domain/solidFog';
import { previewTacticalPlan } from '../../src/domain/tacticalPlan';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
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
  expect(ownedAbilities(session)).not.toContain(SOLID_FOG);
  expect(actionCommand(session,SOLID_FOG.id,center)).toBeNull();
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
