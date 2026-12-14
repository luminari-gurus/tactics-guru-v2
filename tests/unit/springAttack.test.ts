import { assert, expect, it } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAttack } from '../../src/domain/combat';
import { RULE_BOUNDS } from '../../src/domain/constants';
import { planSpringAttack } from '../../src/domain/springAttack';
import { SPIKE_GROWTH, SPIKE_GROWTH_CANDIDATE } from '../../src/domain/spikeGrowth';
import { createBattle, dispatch } from '../../src/domain/turns';
import type { BattleState } from '../../src/domain/types';
import { runContext } from '../helpers/runItemFixtures';

const mapId='map:forest_ruins';
const cell=(x:number,y:number)=>({x,y});
const intent={unitId:1,approach:cell(2,1),targetId:4,retreat:cell(1,2)} as const;
const spawns:MapRecord['spawns']=[
  {id:1,side:'heroes',unitId:'fighter',x:1,y:1},{id:2,side:'heroes',unitId:'ranger',x:0,y:2},
  {id:3,side:'heroes',unitId:'mage',x:7,y:6},{id:4,side:'enemies',unitId:'goblin_grunt',x:3,y:1},
  {id:5,side:'enemies',unitId:'goblin_grunt',x:7,y:5},
];
function base(uphill=false):ContentCatalog {
  const content=runContext.catalog, map=content.maps[mapId];
  return {...content,maps:{...content.maps,[mapId]:{...map,spawns,cells:map.cells.map(tile=>({...tile,
    elevation:uphill && tile.x===2 && tile.y===1?1:0,terrainId:'grass' as const,
  }))}}};
}
function until(state:BattleState,id:number,catalog:ContentCatalog):BattleState {
  for(let i=0;i<state.units.length;i++){
    const unitId=state.initiative[state.activeIndex];
    if(unitId===id)return state;
    const next=dispatch(state,{type:'endTurn',unitId},catalog);assert(next.ok);
    state=next.state;
  }
  throw Error('No legal turn');
}
function initial(catalog:ContentCatalog) {
  const result=createBattle(mapId,19,catalog);assert(result.ok);
  return result.state;
}
function fixture(uphill=false) {
  const catalog=base(uphill), state=until(initial(catalog),1,catalog);
  return {catalog,state};
}

it('plans approach, exact cardinal Basic Attack and retreat without drawing RNG or changing budgets',()=>{
  const {catalog,state}=fixture();
  const before=structuredClone(state);
  const plan=planSpringAttack(state,intent,catalog,false);assert(plan.ok);
  expect(plan.approach.path).toEqual([cell(1,1),cell(2,1)]);
  expect(plan.strike.command).toEqual({type:'useAbility',unitId:1,abilityId:'ability:basic_attack',target:{unitId:4}});
  expect(plan.retreat.path).toEqual([cell(2,1),cell(1,1),cell(1,2)]);
  expect(plan).toMatchObject({cost:3,moveBudget:4});
  expect(state).toEqual(before);
  expect(planSpringAttack(state,{...intent,retreat:cell(1,1)},catalog,false)).toMatchObject({ok:true,cost:2});
  const oneSlot={...state,commandCount:RULE_BOUNDS.commandCount.max-1};
  expect(planSpringAttack(oneSlot,intent,catalog,false)).toEqual(plan);
  expect(dispatch(state,{...intent,type:'springAttack'},catalog)).toEqual({ok:false,reason:'malformedCommand'});
});

it('combines both weighted costs, including uphill, and cannot reuse the full budget for retreat',()=>{
  const {catalog,state}=fixture(true);
  const plan=planSpringAttack(state,intent,catalog,false);assert(plan.ok);
  expect([plan.approach.cost,plan.retreat.cost,plan.cost,plan.moveBudget]).toEqual([2,2,4,4]);
  expect(planSpringAttack(state,{...intent,retreat:cell(0,2)},catalog,false)).toEqual({ok:false,reason:'occupied'});
  expect(planSpringAttack(state,{...intent,retreat:cell(2,4)},catalog,false)).toEqual(
    {ok:false,reason:'springAttackBudget',cost:5,moveBudget:4});
});

it('refuses no-op legs, unsafe occupancy, illegal strike, spent resources and other actors',()=>{
  const {catalog,state}=fixture();
  expect(planSpringAttack(state,{...intent,approach:cell(1,1)},catalog,false)).toEqual({ok:false,reason:'sameCell'});
  expect(planSpringAttack(state,{...intent,retreat:intent.approach},catalog,false)).toEqual({ok:false,reason:'sameCell'});
  expect(planSpringAttack(state,{...intent,retreat:cell(3,1)},catalog,false)).toEqual({ok:false,reason:'occupied'});
  expect(planSpringAttack(state,{...intent,targetId:5},catalog,false)).toEqual({ok:false,reason:'outOfRange'});
  expect(planSpringAttack(state,{...intent,targetId:2},catalog,false)).toEqual({ok:false,reason:'sameSide'});
  expect(planSpringAttack(state,intent,catalog,true)).toEqual({ok:false,reason:'useExhausted'});
  expect(planSpringAttack(state,{...intent,unitId:2},catalog,false)).toEqual({ok:false,reason:'abilityNotOwned'});
  const spent=(key:'hasActed'|'hasMoved')=>({...state,units:state.units.map(unit=>unit.id===1?{...unit,[key]:true}:unit)});
  expect(planSpringAttack(spent('hasActed'),intent,catalog,false)).toEqual({ok:false,reason:'alreadyActed'});
  expect(planSpringAttack(spent('hasMoved'),intent,catalog,false)).toEqual({ok:false,reason:'alreadyMoved'});
  const walked=dispatch(state,{type:'move',unitId:1,to:intent.approach},catalog);assert(walked.ok);
  expect(previewAttack(walked.state,{type:'useAbility',unitId:1,abilityId:'ability:basic_attack',target:{unitId:4}},catalog).ok).toBe(true);
});

function spikes(center:ReturnType<typeof cell>) {
  const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'spring-spike-plan',revision:1} as const;
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='ranger'?1320:0,hp:8}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const feats=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='ranger'?[
    {earnedTier:2,candidateId:'class-feat:ranger:mark-target'},{earnedTier:4,candidateId:'class-feat:ranger:point-blank-shot'},
    {earnedTier:6,candidateId:'class-feat:ranger:manyshot'},{earnedTier:8,candidateId:SPIKE_GROWTH_CANDIDATE},
  ]:[]})),context);assert(feats.ok);
  const admission={...scope,checkpoint:'spring-spike-resting'};
  const projected=projectClassFeatBattle(admission,{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,party,featText:feats.text},base());assert(projected);
  const {catalog}=projected;
  const cast=dispatch(until(initial(catalog),2,catalog),{type:'useAbility',unitId:2,abilityId:SPIKE_GROWTH.id,target:{cell:center}},catalog);
  assert(cast.ok);
  return {catalog,state:until(cast.state,1,catalog)};
}

it('declines either deterministic route when it enters damaging Spike Growth, without resolving damage',()=>{
  for(const [center,leg] of [[cell(2,1),'approach'],[cell(1,3),'retreat']] as const){
    const {state,catalog}=spikes(center), before=structuredClone(state);
    expect(planSpringAttack(state,intent,catalog,false)).toEqual({ok:false,reason:'springAttackHazard',leg});
    expect(state).toEqual(before);
  }
});
