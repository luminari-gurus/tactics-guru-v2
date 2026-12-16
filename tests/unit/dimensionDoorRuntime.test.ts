import { assert, expect, it, vi } from 'vitest';
import { issueDimensionDoorDevWitness } from '../../src/app/dimensionDoorDevWitness';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import { qbertCatalog } from '../../src/content/qbertPyramid';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility } from '../../src/domain/combat';
import { DIMENSION_DOOR, DIMENSION_DOOR_CANDIDATE, scopedDimensionDoorProfile } from '../../src/domain/dimensionDoor';
import { REPLAY_FORMAT_VERSION, RULE_BOUNDS } from '../../src/domain/constants';
import { FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { FIREBALL_CANDIDATE } from '../../src/domain/fireball';
import { MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { SOLID_FOG_CANDIDATE } from '../../src/domain/solidFog';
import { createBattle, dispatch, replayBattle } from '../../src/domain/turns';
import type { BattleEvent, BattleState, Command } from '../../src/domain/types';
import { BattleLog, serializeBattleLog } from '../../src/ui/battleLog';
import { battleGroundTargetOptions, displayName, eventText } from '../../src/ui/hud';
import { actionCommand, groundSpellCenters, ownedAbilities } from '../../src/ui/battleActions';
import { BattleSelection, selectableSpecials } from '../../src/ui/battleSelection';
import { targetOverlays } from '../../src/ui/targetPreview';
import { dimensionDoorMarks } from '../../src/phaser/dimensionDoorImpact';
import { runContext } from '../helpers/runItemFixtures';

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'door-dev',revision:10} as const;
const mage=3, mapId='map:forest_ruins', sourceCatalog=runContext.catalog, map=sourceCatalog.maps[mapId];
const destination={x:5,y:2}, origin={x:1,y:2};
const cast={type:'useAbility',unitId:mage,abilityId:DIMENSION_DOOR.id,target:{cell:destination}} as const;
const roster:MapRecord['spawns']=[
  {id:1,side:'heroes',unitId:'fighter',x:1,y:1},{id:2,side:'heroes',unitId:'ranger',x:1,y:4},
  {id:3,side:'heroes',unitId:'mage',...origin},{id:4,side:'enemies',unitId:'goblin_grunt',x:3,y:2},
  {id:5,side:'enemies',unitId:'goblin_grunt',x:4,y:4},
];
function base(wall=false,lava=false):ContentCatalog {
  return {...sourceCatalog,terrains:{...sourceCatalog.terrains,void:qbertCatalog.terrains.void,...(lava?{lava_flow:{id:'lava_flow',surfaceAssetId:'asset:terrain_grass',moveCost:2,walkable:true,blocksLineOfSight:false,hazard:{triggers:['crossing','entry','endOfTurn'],damage:3}} as const}:{})},
    maps:{...sourceCatalog.maps,[mapId]:{...map,spawns:roster,cells:map.cells.map(tile=>({...tile,elevation:0,
      terrainId:lava&&tile.x===destination.x&&tile.y===destination.y?'lava_flow':tile.x===2&&tile.y===2?(wall?'forest':'void'):'grass'}))}}};
}
function checkpoint(selected=true) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='mage'?1800:0,hp:12}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const saved=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='mage'?[
    {earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE},
    {earnedTier:6,candidateId:FIREBALL_CANDIDATE},{earnedTier:8,candidateId:SOLID_FOG_CANDIDATE},
    ...(selected?[{earnedTier:10 as const,candidateId:DIMENSION_DOOR_CANDIDATE}]:[]),
  ]:[]})),context);assert(saved.ok);
  const admission={...scope,checkpoint:'selected-door-fixture'};
  return {admission,source:{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:saved.text,party} as const};
}
const active=(state:BattleState)=>state.initiative[state.activeIndex];
function fixture(wall=false,lava=false) {
  const {admission,source}=checkpoint(), projected=issueDimensionDoorDevWitness(admission,source,base(wall,lava));assert(projected);
  const {catalog}=projected, created=createBattle(mapId,19,catalog);assert(created.ok);
  const initial=created.state, commands:Command[]=[], events:BattleEvent[]=[];
  const step=(state:BattleState,command:Command)=>{
    const next=dispatch(state,command,catalog);assert(next.ok,JSON.stringify(next));
    expect(readBattleState(next.state,catalog).ok).toBe(true);
    commands.push(command);events.push(...next.events);
    return next.state;
  };
  const wait=(state:BattleState)=>step(state,{type:'endTurn',unitId:active(state)});
  let ready=initial;
  while(active(ready)!==mage)ready=wait(ready);
  return {catalog,initial,ready,commands,events,step,wait};
}

it('admits only the issued selected dev Mage and gives ordinary or copied profiles no targeting controls',()=>{
  const {admission,source}=checkpoint(), pending=checkpoint(false), authored=base();
  expect(projectClassFeatBattle(admission,source,authored)).toBeNull();
  expect(admitClassFeatCombatOption(pending.admission,pending.source.context,authored,'mage',DIMENSION_DOOR_CANDIDATE,pending.source.featText)).not.toBe('admitted');
  expect(issueDimensionDoorDevWitness(pending.admission,pending.source,authored)).toBeNull();
  expect(issueDimensionDoorDevWitness({...admission,checkpoint:'stale'},source,authored)).toBeNull();
  expect(issueDimensionDoorDevWitness(admission,{...source,hasActiveBattle:true},authored)).toBeNull();
  expect(issueDimensionDoorDevWitness({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},authored)).toBeNull();
  vi.stubEnv('DEV',false);
  try {expect(issueDimensionDoorDevWitness(admission,source,authored)).toBeNull();}
  finally {vi.unstubAllEnvs();}
  const {ready,catalog}=fixture();
  expect(scopedDimensionDoorProfile(catalog)).toBe(DIMENSION_DOOR);
  expect(dispatch(ready,cast,{...catalog})).toEqual({ok:false,reason:'malformedCommand'});
  const unissued={...authored,abilities:{...authored.abilities,[DIMENSION_DOOR.id]:structuredClone(DIMENSION_DOOR)}};
  expect(createBattle(mapId,19,unissued)).toEqual({ok:false,reason:'invalidState'});
  const ordinary=createBattle(mapId,19,authored);assert(ordinary.ok);
  expect(dispatch(ordinary.state,cast,authored)).toEqual({ok:false,reason:'malformedCommand'});
  const session=new BattleSession(authored,ordinary.state,19,undefined,true);
  expect(ownedAbilities(session,'mage')).not.toContain(DIMENSION_DOOR);
  expect(actionCommand(session,DIMENSION_DOOR.id,destination)).toBeNull();
  expect(groundSpellCenters(session,DIMENSION_DOOR.id)).toBeNull();
  const issuedSession=new BattleSession(catalog,ready,19,undefined,true);
  const copied={catalog:{...catalog},state:ready,active:issuedSession.active,phase:issuedSession.phase} as unknown as BattleSession;
  expect(ownedAbilities(copied,'mage')).not.toContain(DIMENSION_DOOR);
  expect(actionCommand(copied,DIMENSION_DOOR.id,destination)).toBeNull();
  expect(targetOverlays(copied,DIMENSION_DOOR.id,destination)).toEqual([]);
});

it('lands across a visible gap and enemy, then ends the turn as one deterministic command without RNG or damage',()=>{
  const {ready,catalog,initial,commands,events,step,wait}=fixture(), before=structuredClone(ready);
  expect(previewAbility(ready,cast,catalog)).toMatchObject({ok:true,to:destination,from:origin,endTurn:true});
  expect(ready).toEqual(before);
  const start=events.length, landed=step(ready,cast);
  expect(landed.commandCount).toBe(ready.commandCount+1);
  expect(landed.rng).toEqual(ready.rng);
  expect(landed.units.map(unit=>unit.hp)).toEqual(ready.units.map(unit=>unit.hp));
  expect(landed.units.find(unit=>unit.id===mage)).toMatchObject({cell:destination,hasActed:true,dimensionDoorCastRound:ready.round});
  expect(landed.units.filter(unit=>unit.id!==mage).map(unit=>unit.cell)).toEqual(ready.units.filter(unit=>unit.id!==mage).map(unit=>unit.cell));
  const trace=events.slice(start);
  expect(trace.map(e=>e.type)).toEqual(['abilityUsed','dimensionDoorLanded','turnEnded','turnStarted']);
  expect(trace[1]).toEqual({type:'dimensionDoorLanded',unitId:mage,from:origin,to:destination});
  expect(active(landed)).not.toBe(mage);
  expect(dispatch(landed,{type:'move',unitId:mage,to:{x:5,y:3}},catalog)).toEqual({ok:false,reason:'notActiveUnit'});
  expect(dispatch(landed,{...cast,abilityId:'ability:magic_missile',target:{missileTargets:[4]}},catalog)).toEqual({ok:false,reason:'notActiveUnit'});
  let next=landed;
  while(active(next)!==mage)next=wait(next);
  expect(dispatch(next,{...cast,target:{cell:{x:5,y:3}}},catalog)).toEqual({ok:false,reason:'useExhausted'});
  expect(replayBattle({format:REPLAY_FORMAT_VERSION,versions:initial.versions,initial,commands},catalog)).toEqual({ok:true,state:next,events});
});

it('leaves the snapshot unchanged on a stale landing, blocked sight or a failed initiative wrap',()=>{
  const {catalog,ready}=fixture(), prepared=previewAbility(ready,cast,catalog);assert(prepared.ok);
  const forged={...ready,units:ready.units.map(unit=>unit.id===mage?
    {...unit,hasActed:true,dimensionDoorCastRound:ready.round}:unit)};
  expect(readBattleState(forged,catalog)).toEqual({ok:false,reason:'invalidState'});
  const occupied={...ready,units:ready.units.map(unit=>unit.id===4?{...unit,cell:destination}:unit)};
  const stale=structuredClone(occupied);
  expect(dispatch(occupied,cast,catalog)).toEqual({ok:false,reason:'occupied'});
  expect(occupied).toEqual(stale);
  const opaque=fixture(true), opaqueBefore=structuredClone(opaque.ready);
  expect(dispatch(opaque.ready,cast,opaque.catalog)).toEqual({ok:false,reason:'blockedLos'});
  expect(opaque.ready).toEqual(opaqueBefore);
  const wrap={...ready,round:RULE_BOUNDS.round.max,initiative:[...ready.initiative.filter(id=>id!==mage),mage],
    activeIndex:ready.initiative.length-1};
  const finalRound=structuredClone(wrap);
  expect(dispatch(wrap,cast,catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(wrap).toEqual(finalRound);
});

it('warns of immediate lava burn on Dimension Door landing, with temporary HP accounted for',()=>{
  const {ready,catalog,wait}=fixture(false,true);
  let next=wait(ready); while(active(next)!==mage)next=wait(next);
  for (const [hp,temp,lethal] of [[3,0,true],[1,3,false],[1,2,true]] as const) {
    const state={...next,units:next.units.map(u=>u.id===mage?{...u,hp,...(temp?{falseLifeHp:temp}:{})}:u)};
    assert(readBattleState(state,catalog).ok);
    const session=new BattleSession(catalog,state,19,undefined,true);
    const selection=new BattleSelection(session);
    selection.setAction(DIMENSION_DOOR.id); selection.selectCell(destination);
    expect(selection.message).toContain('Landing ends the turn and will trigger 3 terrain hazard damage');
    expect(selection.message.includes('would defeat the unit')).toBe(lethal);
    expect(session.preview(cast)).toMatchObject({ok:true,turnEndHazard:{damage:3,lethal}});
    const step=session.confirm();assert(step);
    expect(step.events.filter(e=>e.type==='terrainHazardTriggered')).toEqual([
      {type:'terrainHazardTriggered',unitId:mage,cell:destination,trigger:'endOfTurn',damage:3},
    ]);
    expect(step.after.units.find(u=>u.id===mage)?.hp===0).toBe(lethal);
  }
});

it('allows a prior normal move, logs one distinct landing, and never exposes a walk to undo',()=>{
  const {ready,step,events}=fixture();
  const moved=step(ready,{type:'move',unitId:mage,to:{x:1,y:3}});
  const finalAim={x:4,y:3}, nextCast={...cast,target:{cell:finalAim}}, first=events.length;
  const landed=step(moved,nextCast), trace=events.slice(first);
  expect(landed.units.find(unit=>unit.id===mage)).toMatchObject({cell:finalAim,hasMoved:true,hasActed:true});
  expect(trace.map(event=>event.type)).not.toContain('moved');
  expect(trace.map(event=>event.type)).not.toContain('moveUndone');
  const log=new BattleLog(moved,false,displayName,eventText);
  log.append(moved,trace);
  const {groups}=JSON.parse(serializeBattleLog(log.snapshot(),{commit:'test',dirty:false},ready.versions));
  const {entries}=groups.find((group:{commandNumber:number})=>group.commandNumber===moved.commandCount+1);
  expect(entries.filter((entry:{type:string})=>entry.type==='dimensionDoorLanded')).toEqual([{
    type:'dimensionDoorLanded',text:'Mage #3 teleports to (4, 3)',
    unit:{id:3,name:'Mage #3'},result:{from:{x:1,y:3},to:finalAim},
  }]);
});

it('offers only legal landing targets and previews turn end without committing on cancel',()=>{
  const {ready,catalog}=fixture(), session=new BattleSession(catalog,ready,19,undefined,true);
  const selection=new BattleSelection(session);
  const occupied={x:3,y:2}, gap={x:2,y:2};
  const centers=groundSpellCenters(session,DIMENSION_DOOR.id);assert(centers);
  vi.stubGlobal('Option',class {constructor(readonly label:string,readonly value:string){}});
  try {
    const options=battleGroundTargetOptions(session,DIMENSION_DOOR.id,null,centers).map(option=>option.value);
    expect(options).toContain('5,2');
    expect(options).not.toContain('2,2');
    expect(options).not.toContain('3,2');
    const wall=fixture(true), blocked=new BattleSession(wall.catalog,wall.ready,19,undefined,true);
    const hidden=groundSpellCenters(blocked,DIMENSION_DOOR.id);assert(hidden);
    expect(battleGroundTargetOptions(blocked,DIMENSION_DOOR.id,null,hidden).map(option=>option.value)).not.toContain('5,2');
  } finally {vi.unstubAllGlobals();}
  expect(ownedAbilities(session)).toContain(DIMENSION_DOOR);
  expect(selectableSpecials(session,destination)).toContain(DIMENSION_DOOR);
  const overlays=targetOverlays(session,DIMENSION_DOOR.id,null);
  expect(overlays.every(tile=>tile.valid)).toBe(true);
  expect(overlays.map(tile=>tile.cell)).toContainEqual(destination);
  expect(overlays.map(tile=>tile.cell)).not.toContainEqual(gap);
  expect(overlays.map(tile=>tile.cell)).not.toContainEqual(occupied);
  selection.setAction(DIMENSION_DOOR.id);
  selection.selectCell(occupied);
  expect(selection.message).toContain('Occupied');
  expect(session.pending).toBeNull();
  selection.selectCell(destination);
  expect(selection.message).toMatch(/land at \(5, 2\).*Ends the Mage’s turn/);
  expect(session.pending).toEqual(cast);
  selection.selectCell(null); // Keyboard/dialog cancellation only clears preparation.
  expect(session.confirm()).toBeNull();
  expect(session.state).toEqual(ready);
});

it('uses the planned origin, then displays only the accepted departure and arrival',()=>{
  const {ready,catalog}=fixture(), session=new BattleSession(catalog,ready,19,undefined,true);
  const selection=new BattleSelection(session), approach={x:1,y:3}, aim={x:5,y:3};
  expect(targetOverlays(session,DIMENSION_DOOR.id,null).map(tile=>tile.cell)).not.toContainEqual(aim);
  selection.startPlan();
  expect(selection.choosePlanDestination(approach)).toBe(true);
  expect(selection.commitSpecial(approach,DIMENSION_DOOR.id)).toMatchObject({ok:true,commit:false});
  selection.selectCell(aim);
  expect(selection.message).toMatch(/Move to \(1, 3\).*land at \(5, 3\).*Ends the Mage’s turn/);
  expect(session.pendingPlan).not.toBeNull();
  selection.selectCell(null);
  expect(session.confirmPlan()).toBeNull();
  expect(session.state).toEqual(ready);
  selection.selectCell(aim);
  const first=session.confirmPlan();assert(first);
  expect(dimensionDoorMarks(first.events)).toEqual([]);
  session.finishPresentation(first.token);
  const second=session.confirmPlannedAbility();assert(second);
  expect(dimensionDoorMarks(second.events)).toEqual([{cell:approach,role:'departure'},{cell:aim,role:'arrival'}]);
  expect(second.events.some(event=>event.type==='moved')).toBe(false);
  expect(active(second.after)).not.toBe(mage);
  expect(second.after.rng).toEqual(first.after.rng);
});
