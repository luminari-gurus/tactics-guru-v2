import { assert, expect, it } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import { qbertCatalog } from '../../src/content/qbertPyramid';
import { projectSyntheticSolidFogBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { FIREBALL_CANDIDATE } from '../../src/domain/fireball';
import { MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { SOLID_FOG, SOLID_FOG_CANDIDATE } from '../../src/domain/solidFog';
import type { CellPosition, ContentCatalog, MapRecord, TerrainId } from '../../src/content/types';
import { planDimensionDoor } from '../../src/domain/dimensionDoor';
import { previewMove } from '../../src/domain/grid';
import { createBattle, dispatch } from '../../src/domain/turns';
import { runContext } from '../helpers/runItemFixtures';

const mapId='map:forest_ruins', base=runContext.catalog, map=base.maps[mapId];
const xy=(x:number,y:number)=>({x,y});
const origin=xy(1,2), mageId=3;
const spawns:MapRecord['spawns']=[
  {id:1,side:'heroes',unitId:'fighter',x:1,y:1},
  {id:2,side:'heroes',unitId:'ranger',x:1,y:4},
  {id:3,side:'heroes',unitId:'mage',...origin},
  {id:4,side:'enemies',unitId:'goblin_grunt',x:3,y:2},
  {id:5,side:'enemies',unitId:'goblin_grunt',x:5,y:4},
];
function scene(overrides:Record<string,TerrainId>={}) {
  const catalog:ContentCatalog={...base,terrains:{...base.terrains,void:qbertCatalog.terrains.void},maps:{...base.maps,[mapId]:{...map,width:8,height:7,spawns,
    cells:Array.from({length:56},(_,i)=>{
      const x=i%8,y=Math.floor(i/8);
      return {x,y,elevation:0,terrainId:overrides[`${x},${y}`]??'grass'};
    }),
  }}};
  const fresh=createBattle(mapId,19,catalog);assert(fresh.ok);
  let state=fresh.state;
  while(state.initiative[state.activeIndex]!==mageId){
    const wait=dispatch(state,{type:'endTurn',unitId:state.initiative[state.activeIndex]},catalog);assert(wait.ok);
    state=wait.state;
  }
  return {catalog,state,plan:(to:CellPosition)=>planDimensionDoor(state,catalog,mageId,to,false)};
}

it('plans a standard action and a turn end for the caster alone, with Manhattan reach 1–4',()=>{
  const {plan,state}=scene(), before=structuredClone(state);
  expect(plan(xy(2,2))).toEqual({ok:true,casterId:mageId,from:origin,to:xy(2,2),action:{hasActed:true,hasMoved:false},
    endTurn:true,spent:true});
  expect(plan(xy(5,2)).ok).toBe(true);
  expect(plan(xy(4,3)).ok).toBe(true);
  expect(plan(xy(6,2))).toEqual({ok:false,reason:'outOfRange'});
  expect(plan(origin)).toEqual({ok:false,reason:'sameCell'});
  for(const to of [xy(-1,2),xy(8,2),xy(2.5,2),xy(2,Number.NaN)])
    expect(plan(to)).toEqual({ok:false,reason:'outOfBounds'});
  expect(state).toEqual(before);
});

it('jumps across a visible gap and an enemy without changing the walking rules or walking state',()=>{
  const trench=Object.fromEntries(Array.from({length:7},(_,y)=>[`2,${y}`,'void' as const]));
  const {plan,state,catalog}=scene(trench), to=xy(5,2), command={type:'move',unitId:mageId,to} as const;
  const normal=previewMove(state,command,catalog);
  expect(normal).toEqual({ok:false,reason:'unreachable'});
  expect(plan(to)).toMatchObject({ok:true,to,endTurn:true});
  expect(previewMove(state,command,catalog)).toEqual(normal);
  expect(plan(xy(2,2))).toEqual({ok:false,reason:'notWalkable'});
});

it('rejects landing on an ally or enemy, outside walkable terrain, or through a sight blocker',()=>{
  const {plan}=scene({'2,2':'forest','2,3':'forest'});
  expect(plan(xy(1,1))).toEqual({ok:false,reason:'occupied'});
  expect(plan(xy(3,2))).toEqual({ok:false,reason:'occupied'});
  expect(plan(xy(2,2))).toEqual({ok:false,reason:'notWalkable'});
  expect(plan(xy(5,2))).toEqual({ok:false,reason:'blockedLos'});
  expect(plan(xy(4,3))).toEqual({ok:false,reason:'blockedLos'});
});

it('allows an earlier move but never a spent action, a second use, or someone else’s turn',()=>{
  const {catalog,state}=scene();
  const moved=dispatch(state,{type:'move',unitId:mageId,to:xy(1,3)},catalog);assert(moved.ok);
  const to=xy(3,3);
  expect(planDimensionDoor(moved.state,catalog,mageId,to,false)).toMatchObject({ok:true,to,
    action:{hasActed:true,hasMoved:true},endTurn:true});
  expect(planDimensionDoor(moved.state,catalog,mageId,to,true)).toEqual({ok:false,reason:'useExhausted'});
  const acted={...moved.state,units:moved.state.units.map(unit=>unit.id===mageId?{...unit,hasActed:true}:unit)};
  expect(planDimensionDoor(acted,catalog,mageId,to,false)).toEqual({ok:false,reason:'alreadyActed'});
  expect(planDimensionDoor(state,catalog,2,to,false)).toEqual({ok:false,reason:'notActiveUnit'});
  expect(planDimensionDoor({...state,activeIndex:state.initiative.indexOf(2)},catalog,2,to,false)).toEqual({ok:false,reason:'abilityNotOwned'});
});

it('preserves existing fog sight, including adjacency, on the next real caster turn',()=>{
  const authored=scene().catalog, scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'door-rules',revision:1} as const;
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='mage'?1320:0,hp:12}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const save=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='mage'?[
    {earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE},
    {earnedTier:6,candidateId:FIREBALL_CANDIDATE},{earnedTier:8,candidateId:SOLID_FOG_CANDIDATE},
  ]:[]})),context);
  assert(save.ok);
  const admission={...scope,checkpoint:'existing-solid-fog'};
  const scoped=projectSyntheticSolidFogBattle(admission,{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,
    featText:save.text,party},authored);assert(scoped);
  const {catalog}=scoped, created=createBattle(mapId,19,catalog);assert(created.ok);
  let state=created.state;
  const wait=()=>{
    const passed=dispatch(state,{type:'endTurn',unitId:state.initiative[state.activeIndex]},catalog);assert(passed.ok);
    state=passed.state;
  };
  while(state.initiative[state.activeIndex]!==mageId)wait();
  const cast=dispatch(state,{type:'useAbility',unitId:mageId,abilityId:SOLID_FOG.id,target:{cell:xy(2,2)}},catalog);assert(cast.ok);
  state=cast.state;
  do { wait(); } while(state.initiative[state.activeIndex]!==mageId);
  expect(planDimensionDoor(state,catalog,mageId,xy(4,2),false)).toEqual({ok:false,reason:'blockedLos'});
  expect(planDimensionDoor(state,catalog,mageId,xy(2,2),false)).toMatchObject({ok:true,endTurn:true});
});
