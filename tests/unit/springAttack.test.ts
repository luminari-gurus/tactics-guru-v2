import { playSpringAttack, springAttackFrames } from '../../src/phaser/springAttackPlayback';
import { BattleSession } from '../../src/app/BattleSession';
import { BattleDialogs } from '../../src/ui/dialogs';
import { showSpringAttackReview, springAttackAvailability, springAttackReviewOptions } from '../../src/ui/springAttackReview';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';
import { assert, expect, it, vi } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord, TerrainHazardTrigger } from '../../src/content/types';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticSpringAttackBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { readBattleState, readReplay } from '../../src/domain/battle';
import { HASTE, HASTE_CANDIDATE } from '../../src/domain/haste';
import { rollDie } from '../../src/domain/rng';
import { previewAttack } from '../../src/domain/combat';
import { REPLAY_FORMAT_VERSION, RULE_BOUNDS } from '../../src/domain/constants';
import { planSpringAttack } from '../../src/domain/springAttack';
import { SPIKE_GROWTH, SPIKE_GROWTH_CANDIDATE } from '../../src/domain/spikeGrowth';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState } from '../../src/domain/types';
import { ownsSpringAttackCatalog, SPRING_ATTACK_CANDIDATE } from '../../src/domain/springAttackScope';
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

const execute={type:'springAttack',...intent} as const;
function witness({choice=SPRING_ATTACK_CANDIDATE,haste=false,spikes=false}:
  {choice?:string|null;haste?:boolean;spikes?:boolean}={}) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='fighter'?1800:heroId==='mage'&&haste?840:heroId==='ranger'&&spikes?1320:0,hp:8}));
  const context={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'spring-attack-fixture',revision:1,
    party:party.map(({heroId,xp})=>({heroId,xp}))} as const;
  const feats=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='fighter'?[
    {earnedTier:2,candidateId:'class-feat:fighter:second-wind'},{earnedTier:4,candidateId:'class-feat:fighter:power-attack'},
    {earnedTier:6,candidateId:'class-feat:fighter:cleave'},{earnedTier:8,candidateId:'class-feat:fighter:weapon-specialization'},
    ...(choice?[{earnedTier:10 as const,candidateId:choice}]:[]),
  ]:heroId==='mage'&&haste?[
    {earnedTier:2,candidateId:'class-feat:mage:shield'},{earnedTier:4,candidateId:'class-feat:mage:false-life'},
    {earnedTier:6,candidateId:HASTE_CANDIDATE},
  ]:heroId==='ranger'&&spikes?[
    {earnedTier:2,candidateId:'class-feat:ranger:mark-target'},{earnedTier:4,candidateId:'class-feat:ranger:point-blank-shot'},
    {earnedTier:6,candidateId:'class-feat:ranger:manyshot'},{earnedTier:8,candidateId:SPIKE_GROWTH_CANDIDATE},
  ]:[]})),context);
  assert(feats.ok);
  const checkpoint='exact-spring-attack-choice';
  return {admission:{...context,checkpoint},source:{context,checkpoint,phase:'ready',hasActiveBattle:false,party,featText:feats.text} as const};
}
function issued(opts:Parameters<typeof witness>[0]={}, content=base()) {
  const {admission,source}=witness(opts);
  const view=projectSyntheticSpringAttackBattle(admission,source,content);
  assert(view);
  return view.catalog;
}
function withFace(catalog:ContentCatalog,face:number) {
  for(let seed=1;seed<2000;seed++){
    const first=createBattle(mapId,seed,catalog);assert(first.ok);
    if(rollDie(first.state.rng,20).value===face)return until(first.state,1,catalog);
  }
  throw Error('No seeded attack face');
}

it('issues the compound command only from an exact synthetic learned L10 ledger',()=>{
  const {admission,source}=witness(), {source:pending}=witness({choice:null});
  expect(projectClassFeatBattle(admission,source,base())).toBeNull();
  expect(projectSyntheticSpringAttackBattle(admission,pending,base())).toBeNull();
  expect(projectSyntheticSpringAttackBattle(admission,witness({choice:'class-feat:fighter:improved-critical'}).source,base())).toBeNull();
  expect(projectSyntheticSpringAttackBattle({...admission,checkpoint:'wrong'},source,base())).toBeNull();
  expect(projectSyntheticSpringAttackBattle({...admission,mode:'short-run'},
    {...source,context:{...source.context,mode:'short-run'}},base())).toBeNull();
  expect(admitClassFeatCombatOption(admission,pending.context,base(),'fighter',SPRING_ATTACK_CANDIDATE,pending.featText)).not.toBe('admitted');
  const catalog=issued();
  expect(ownsSpringAttackCatalog(catalog)).toBe(true);
  expect(ownsSpringAttackCatalog({...catalog})).toBe(false);
  const clean=initial(catalog);
  expect(readBattleState(clean,{...catalog})).toEqual({ok:false,reason:'invalidState'});
  expect(readReplay({format:REPLAY_FORMAT_VERSION,versions:clean.versions,initial:clean,commands:[execute]},catalog).ok).toBe(true);
  const ordinary=initial(base());
  expect(readReplay({format:REPLAY_FORMAT_VERSION,versions:ordinary.versions,initial:ordinary,commands:[execute]},base()).ok).toBe(false);
});

it('miss still retreats and spends both budgets once, even with one command slot remaining',()=>{
  const catalog=issued(), ready=withFace(catalog,1);
  const boundary={...ready,commandCount:RULE_BOUNDS.commandCount.max-1};
  const accepted=dispatch(boundary,execute,catalog);assert(accepted.ok);
  expect(accepted.state.commandCount).toBe(RULE_BOUNDS.commandCount.max);
  expect(accepted.state.rng).toEqual(rollDie(boundary.rng,20).rng);
  expect(accepted.state.units.find(unit=>unit.id===1)).toMatchObject({cell:intent.retreat,hasMoved:true,hasActed:true,springAttackUsed:true});
  expect(accepted.events).toMatchObject([
    {type:'moved',unitId:1,path:[cell(1,1),intent.approach]},
    {type:'abilityUsed',abilityId:'ability:basic_attack'},
    {type:'attackRolled',natural:1,result:'miss'},
    {type:'moved',unitId:1,path:[intent.approach,cell(1,1),intent.retreat]},
  ]);
  expect(readBattleState(accepted.state,catalog).ok).toBe(true);
  expect(replayCommandSequence(boundary,[execute],catalog)).toMatchObject({ok:true,state:accepted.state,events:accepted.events});
  const ordinary=dispatch(ready,execute,catalog);assert(ordinary.ok);
  const end=dispatch(ordinary.state,{type:'endTurn',unitId:1},catalog);assert(end.ok);
  const refreshed=until(end.state,1,catalog);
  expect(dispatch(refreshed,execute,catalog)).toEqual({ok:false,reason:'useExhausted'});
});

it('invalid or hazardous retreat accepts no prefix, damage, debit or roll',()=>{
  const catalog=issued(), ready=withFace(catalog,20), before=structuredClone(ready);
  expect(dispatch(ready,{...execute,retreat:cell(3,1)},catalog)).toEqual({ok:false,reason:'occupied'});
  expect(ready).toEqual(before);
  const thorny=issued({spikes:true}), ranger=until(initial(thorny),2,thorny);
  const cast=dispatch(ranger,{type:'useAbility',unitId:2,abilityId:SPIKE_GROWTH.id,target:{cell:cell(1,3)}},thorny);assert(cast.ok);
  const fighter=until(cast.state,1,thorny), saved=structuredClone(fighter);
  expect(dispatch(fighter,execute,thorny)).toMatchObject({ok:false,reason:'springAttackHazard',leg:'retreat'});
  expect(fighter).toEqual(saved);
});

function hazardBase(at:ReturnType<typeof cell>,triggers:readonly TerrainHazardTrigger[]):ContentCatalog {
  const content=base(), map=content.maps[mapId];
  return {...content,terrains:{...content.terrains,spikes:{...content.terrains.grass,id:'spikes',hazard:{triggers,damage:2}}},
    maps:{...content.maps,[mapId]:{...map,cells:map.cells.map(tile=>tile.x===at.x && tile.y===at.y?{...tile,terrainId:'spikes'}:tile)}}};
}

it('rejects terrain hazards on either Spring Attack leg, including crossings, without accepting a prefix',()=>{
  for (const [at,triggers,leg] of [
    [intent.approach,['entry'],'approach'],
    [intent.retreat,['entry'],'retreat'],
    [cell(1,1),['crossing'],'retreat'],
  ] as const) {
    const catalog=issued({},hazardBase(at,triggers)), ready=withFace(catalog,1), before=structuredClone(ready);
    const rejection={ok:false,reason:'springAttackHazard',leg};
    expect(planSpringAttack(ready,intent,catalog,false)).toEqual(rejection);
    expect(dispatch(ready,execute,catalog)).toEqual(rejection);
    expect(ready).toEqual(before);
    const session=new BattleSession(catalog,ready,ready.seed,undefined,true);
    const options=springAttackReviewOptions(session,intent.approach,intent.targetId);assert(options);
    if(leg==='approach') {
      expect(options.approaches.some(option=>option.cell.x===intent.approach.x && option.cell.y===intent.approach.y)).toBe(false);
      expect(options.targets).toEqual([]);
    } else {
      expect(options.retreats.some(option=>option.cell.x===intent.retreat.x && option.cell.y===intent.retreat.y)).toBe(false);
    }
  }
});

it('allows Spring Attack when the terrain hazard has no applicable movement trigger',()=>{
  // Crossing-only on the approach destination never fires and the retreat
  // starts on that cell (origin does not trigger). End-turn-only terrain is
  // also safe for a compound move which does not end the unit's turn.
  for (const [at,triggers] of [[intent.approach,['crossing']],[intent.retreat,['endOfTurn']]] as const) {
    const catalog=issued({},hazardBase(at,triggers)), ready=withFace(catalog,1);
    expect(planSpringAttack(ready,intent,catalog,false).ok).toBe(true);
    const accepted=dispatch(ready,execute,catalog);assert(accepted.ok);
    expect(accepted.events.some(event=>event.type==='terrainHazardTriggered')).toBe(false);
    expect(accepted.state.commandCount).toBe(ready.commandCount+1);
  }
});

it('a lethal sword roll retires safely without creating a Cleave or Haste strike',()=>{
  const catalog=issued({haste:true}), turn=until(initial(catalog),3,catalog);
  const mage={...turn,units:turn.units.map(u=>u.id===3?{...u,cell:cell(1,3)}:u)};
  const hasted=dispatch(mage,{type:'useAbility',unitId:3,abilityId:HASTE.id,target:{unitId:1}},catalog);assert(hasted.ok);
  const ready=until(hasted.state,1,catalog);
  // Keep a second enemy adjacent to the approach, so a normal sword kill
  // could legitimately Cleave. Spring Attack must not use that route.
  const prepared={...ready,rng:withFace(catalog,20).rng,units:ready.units.map(u=>u.id===4?{...u,hp:1}:u.id===5?{...u,cell:cell(2,2)}:u)};
  expect(prepared.units.find(u=>u.id===1)?.haste).toBe('active');
  const win=dispatch(prepared,execute,catalog);assert(win.ok);
  expect(win.events.filter(e=>e.type==='attackRolled')).toMatchObject([{targetId:4,natural:20,result:'critical'}]);
  expect(win.state.rng).toEqual(rollDie(prepared.rng,20).rng);
  expect(win.state.units.find(u=>u.id===1)).toMatchObject({haste:'active',hasMoved:true,hasActed:true,cell:intent.retreat});
  expect(win.state.units.find(u=>u.id===5)?.hp).toBe(prepared.units.find(u=>u.id===5)?.hp);
  expect(readBattleState(win.state,catalog).ok).toBe(true);

  const final={...prepared,units:prepared.units.map(u=>u.id===5?{...u,hp:0}:u)};
  const ending=dispatch(final,execute,catalog);assert(ending.ok);
  expect(ending.events.slice(-2)).toEqual([
    {type:'moved',unitId:1,path:[intent.approach,cell(1,1),intent.retreat]},
    {type:'battleEnded',outcome:'playerWin'},
  ]);
  expect(ending.state.units.find(u=>u.id===1)).not.toHaveProperty('springAttackUsed');
  expect(readBattleState(ending.state,catalog).ok).toBe(true);
});

it('shows three synthetic-only review controls, refuses an incomplete plan, restores focus on cancel, then presents one exact command',()=>{
  const dom=syntheticPartyDom();
  vi.stubGlobal('document',dom.document);
  vi.stubGlobal('Element',dom.ElementNode);
  const dialogs=new BattleDialogs(()=>{},()=>{});
  try {
    const trigger=dom.document.createElement('button');dom.body.append(trigger);trigger.focus();
    const catalog=issued(), ready=withFace(catalog,1), session=new BattleSession(catalog,ready,ready.seed,undefined,true);
    const ordinary=fixture(), normal=new BattleSession(ordinary.catalog,ordinary.state,ordinary.state.seed,undefined,true);
    expect(springAttackAvailability(normal)).toBeNull();
    expect(springAttackReviewOptions(normal)).toBeNull();
    const onConfirm=vi.fn((command:Extract<import('../../src/domain/types').Command,{type:'springAttack'}>)=>{
      expect(session.prepare(command).ok).toBe(true);
      expect(session.confirm()).not.toBeNull();
    });
    const open=()=>showSpringAttackReview(session,dialogs,trigger as unknown as HTMLElement,id=>`Goblin #${id}`,onConfirm);
    const field=(id:string)=>{const node=dom.document.querySelector('#spring-attack-'+id);assert(node);return node;};
    const choose=(id:string,value:string)=>{const select=field(id);expect(select.disabled).toBe(false);select.value=value;select.dispatchEvent(new Event('change'));};
    const tab=()=>{
      const event=new Event('keydown',{cancelable:true});
      Object.defineProperty(event,'key',{value:'Tab'});
      dialogs.element.dispatchEvent(event);
    };
    open();
    expect(dom.active()).toBe(field('approach'));
    expect(field('confirm').disabled).toBe(true);
    choose('approach','2,1');tab();
    expect(dom.active()).toBe(field('target'));
    choose('target','4');tab();
    expect(dom.active()).toBe(field('retreat'));
    expect(field('retreat').options.some(option=>option.value==='3,1')).toBe(false);
    choose('retreat','1,2');
    expect(dialogs.element.textContent).toContain('Approach: (1, 1) → (2, 1). Strike: Goblin #4. Retreat: (2, 1) → (1, 1) → (1, 2). Ends at (1, 2). Movement cost 3 of 4.');
    expect(field('confirm').disabled).toBe(false);
    dialogs.dismiss();
    expect(dom.active()).toBe(trigger);
    expect(session.state).toEqual(ready);
    expect(onConfirm).not.toHaveBeenCalled();
    open();choose('approach','2,1');choose('target','4');choose('retreat','1,2');
    field('confirm').click();
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(execute);
    expect(session.state.units.find(unit=>unit.id===1)).toMatchObject({cell:intent.retreat,springAttackUsed:true});
    expect(springAttackAvailability(session)).toBe('Used this encounter');
  } finally {
    dialogs.dispose();
    vi.unstubAllGlobals();
  }
});


it('projects a lethal Spring Attack into approach, one sword result, then retreat before battle end',()=>{
  const catalog=issued(), ready=withFace(catalog,20);
  const before={...ready,units:ready.units.map(u=>u.id===4?{...u,hp:1}:u.id===5?{...u,hp:0}:u)};
  const result=dispatch(before,execute,catalog);assert(result.ok);
  const packet={before,after:result.state,events:result.events};
  const original=structuredClone(packet);
  const [inbound,strike,outbound]=springAttackFrames(packet);
  expect(inbound.events.map(e=>e.type)).toEqual(['moved']);
  expect(inbound.after.units.find(u=>u.id===1)!.cell).toEqual(intent.approach);
  expect(inbound.after.units.find(u=>u.id===4)!.hp).toBe(1);
  expect(inbound.after).toBe(strike.before);
  expect(strike.events.filter(e=>e.type==='attackRolled')).toMatchObject([{result:'critical',targetId:4}]);
  expect(strike.after.units.find(u=>u.id===1)!.cell).toEqual(intent.approach);
  expect(strike.after.units.find(u=>u.id===4)!.hp).toBe(0);
  expect(strike.after.outcome).toBe('ongoing');
  expect(strike.after).toBe(outbound.before);
  expect(outbound.events.map(e=>e.type)).toEqual(['moved','battleEnded']);
  expect(outbound.after).toBe(result.state);
  expect(packet).toEqual(original);
  expect(springAttackFrames({...packet,events:strike.events})).toEqual([]);
});

it('plays three ordered frames on a miss, and cancellation never starts extra frames',async()=>{
  const catalog=issued(), before=withFace(catalog,1);
  const result=dispatch(before,execute,catalog);assert(result.ok);
  const frames=springAttackFrames({before,after:result.state,events:result.events});
  expect(frames[1].events).toMatchObject([{type:'abilityUsed'},{type:'attackRolled',result:'miss'}]);
  expect(frames[2].after.units.find(u=>u.id===1)!.cell).toEqual(intent.retreat);
  const complete=vi.fn(()=>({done:Promise.resolve(),cancel:vi.fn()}));
  await playSpringAttack(frames,complete,()=>true).done;
  expect(complete.mock.calls).toEqual(frames.map((frame,index)=>[frame,index]));
  for (const stopAt of [0,1,2]) {
    let finish!:()=>void;
    const stop=vi.fn(()=>finish());
    const animate=vi.fn((_:unknown,index:number)=>index===stopAt
      ? {done:new Promise<void>(resolve=>{finish=resolve;}),cancel:stop}
      : {done:Promise.resolve(),cancel:vi.fn()});
    const playback=playSpringAttack(frames,animate,()=>true);
    for(let index=0;index<stopAt;index++)await Promise.resolve();
    playback.cancel();playback.cancel();await playback.done;
    expect(stop).toHaveBeenCalledOnce();
    expect(animate).toHaveBeenCalledTimes(stopAt+1);
  }
  const cannotStart=vi.fn(()=>({done:Promise.resolve(),cancel:vi.fn()}));
  await playSpringAttack(frames,cannotStart,()=>false).done;
  expect(cannotStart).not.toHaveBeenCalled();
  let visible=true, release!:()=>void;
  const hiddenBetween=vi.fn(()=>({done:new Promise<void>(resolve=>{release=resolve;}),cancel:vi.fn()}));
  const pending=playSpringAttack(frames,hiddenBetween,()=>visible);
  visible=false;release();await pending.done;
  expect(hiddenBetween).toHaveBeenCalledOnce();
});
