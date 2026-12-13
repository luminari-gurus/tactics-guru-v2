import { assert, expect, it } from 'vitest';
import { recklessCharge } from '../../src/content/abilities';
import { REPLAY_FORMAT_VERSION, RNG_WARMUP_DRAWS, UINT32_RANGE } from '../../src/domain/constants';
import { battleCatalog } from '../../src/content/catalog';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { readBattleState } from '../../src/domain/battle';
import { previewAttack } from '../../src/domain/combat';
import { afterBerserkerStrike, combatStats } from '../../src/domain/effects';
import { rollDie } from '../../src/domain/rng';
import { decodeBattleSave, encodeBattleSave } from '../../src/domain/saveEnvelope';
import { createBattle, dispatch, replayBattle } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';

const attack = {type:'useAbility',unitId:2,abilityId:'ability:basic_attack',target:{unitId:1}} as const;
const charge = {...attack,abilityId:recklessCharge.id} as const;
function setup(natural = 15, distance = 1, terrain?: Partial<MapRecord['cells'][number]>, occupied = false) {
  const map: MapRecord = {
    id:'map:berserker',width:6,height:1,
    cells:Array.from({length:6},(_,x)=>({x,y:0,elevation:0,terrainId:'grass',...(x===terrain?.x?terrain:{})})),
    spawns:[{id:1,side:'heroes',unitId:'fighter',x:distance,y:0},{id:2,side:'enemies',unitId:'orc_berserker',x:0,y:0},
      ...(occupied?[{id:3,side:'enemies',unitId:'goblin_grunt',x:2,y:0} as const]:[])],
  };
  const basic=battleCatalog.abilities[attack.abilityId];
  const catalog: ContentCatalog = {...battleCatalog, maps:{[map.id]:map},
    enemies:{...battleCatalog.enemies,orc_berserker:{...battleCatalog.enemies.goblin_grunt,id:'orc_berserker'}},
    abilities:{...battleCatalog.abilities,[recklessCharge.id]:recklessCharge,[basic.id]:{...basic,owners:[...basic.owners,'orc_berserker']}}};
  for (let seed=0;seed<2000;seed++) {
    const created=createBattle(map.id,seed,catalog);
    assert(created.ok);
    const first=rollDie(created.state.rng,20);
    if (created.state.initiative[0]===2 && first.value===natural && rollDie(first.rng,20).value>=14)
      return {state:created.state,catalog};
  }
  throw Error('No fixture seed');
}
function act(state: BattleState, catalog: ContentCatalog, command: Command) {
  const result=dispatch(state,command,catalog);
  assert(result.ok,JSON.stringify(result));
  return result.state;
}
function wait(state: BattleState,catalog: ContentCatalog) {
  return act(state,catalog,{type:'endTurn',unitId:state.initiative[state.activeIndex]});
}
function reload(state: BattleState,catalog: ContentCatalog) {
  const save=encodeBattleSave(state,catalog);
  assert(save.ok);
  const decoded=decodeBattleSave(save.text,catalog);
  assert(decoded.ok);
  expect(decoded.state).toEqual(state);
  return decoded.state;
}

it('grants accuracy after damage, not before, and retains the effect through the next own action',()=>{
  const {state,catalog}=setup();
  const hit=act(state,catalog,attack);
  const orc=hit.units[1];
  expect(orc.frenzyStacks).toBe(1);
  const base=catalog.enemies.orc_berserker.stats;
  const exposed=afterBerserkerStrike({...orc,hasMoved:true},1,0,true);
  expect(combatStats(exposed,catalog)).toEqual({accuracy:base.accuracy+1,armorClass:base.armorClass-2});
  const saved=reload({...hit,units:[hit.units[0],exposed]},catalog);
  const next=wait(wait(saved,catalog),catalog);
  expect(previewAttack(next,attack,catalog)).toMatchObject({ok:true,bonus:base.accuracy+1,
    bonusBreakdown:{modifiers:[{kind:'bloodFrenzy',amount:1}]}});
  expect(next.units[1].recklessExposure).toBe(1);
  const expired=wait(next,catalog).units[1];
  expect(expired).not.toHaveProperty('frenzyStacks');
  expect(expired).not.toHaveProperty('frenzyRound');
  expect(expired).not.toHaveProperty('recklessExposure');
});
it('does not grant or refresh on a miss or zero HP loss, and refreshes even at cap',()=>{
  const {state,catalog}=setup(1);
  const miss=act(state,catalog,attack);
  let actor=miss.units[1];
  expect(actor.frenzyStacks).toBeUndefined();
  for (let round=1;round<=4;round++) {
    actor=afterBerserkerStrike(actor,round,1,false);
    expect(actor).toMatchObject({frenzyStacks:Math.min(round,3),frenzyRound:round});
  }
  expect(afterBerserkerStrike(actor,5,0,false)).toEqual(actor);
});
it('rejects forged owner, count, incomplete, stale and unspent effect saves',()=>{
  const {state,catalog}=setup();
  const hit=act(state,catalog,attack);
  for (const patch of [{frenzyStacks:4},{frenzyStacks:0},{frenzyRound:undefined},{frenzyRound:2},
    {hasActed:false},{recklessExposure:1},{recklessExposure:0},{hp:0}]) {
    expect(readBattleState({...hit,units:[hit.units[0],{...hit.units[1],...patch}]},catalog).ok).toBe(false);
  }
  expect(encodeBattleSave({...hit,units:[{...hit.units[0],recklessExposure:1},hit.units[1]]},catalog).ok).toBe(false);
});
it('clears effects on defeat and at the end of combat',()=>{
  const {state,catalog}=setup();
  const hit=act(state,catalog,attack);
  const heroTurn=wait(hit,catalog);
  const oneHp={...heroTurn,units:[heroTurn.units[0],{...heroTurn.units[1],hp:1}]};
  const kill=act(oneHp,catalog,{...attack,unitId:1,target:{unitId:2}});
  expect(kill.outcome).toBe('playerWin');
  expect(kill.units[1].frenzyStacks).toBeUndefined();
  const final=act({...state,units:[{...state.units[0],hp:1},state.units[1]]},catalog,attack);
  expect(final.outcome).toBe('playerLoss');
  expect(final.units[1].frenzyStacks).toBeUndefined();
});

it.each([1,15])('resolves the complete approach, one attack and one command on natural %i',natural=>{
  const {state,catalog}=setup(natural,4,{x:3,elevation:1});
  const actor=catalog.enemies.orc_berserker.stats;
  const preview=previewAttack(state,charge,catalog);
  expect(preview).toMatchObject({ok:true,bonus:actor.accuracy+2,damage:6+actor.power,criticalDamage:2*(6+actor.power)});
  const result=dispatch(state,charge,catalog);
  assert(result.ok);
  expect(result.events.slice(0,3)).toMatchObject([
    {type:'moved',path:[0,1,2,3].map(x=>({x,y:0}))},{type:'abilityUsed',abilityId:charge.abilityId},
    {type:'attackRolled',natural,result:natural===1?'miss':'hit',bonus:actor.accuracy+2},
  ]);
  const saved=reload(result.state,catalog);
  expect(saved.commandCount).toBe(1);
  expect(saved.rng.cursor).toBe(state.rng.cursor+1);
  expect(saved.units[1]).toMatchObject({cell:{x:3,y:0},hasMoved:true,hasActed:true,recklessExposure:1});
  expect(saved.units[1].frenzyStacks).toBe(natural===1?undefined:1);
  expect(saved.units[0].hp).toBe(state.units[0].hp-(natural===1?0:6+actor.power));
  expect(dispatch(saved,{type:'move',unitId:2,to:{x:2,y:0}},catalog)).toEqual({ok:false,reason:'alreadyMoved'});
  expect(dispatch(saved,attack,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  expect(replayBattle({format:REPLAY_FORMAT_VERSION,versions:state.versions,initial:state,commands:[charge]},catalog)).toEqual(result);
});
it('rejects short, costly, steep, impassable, occupied and partial approaches without consuming anything',()=>{
  for (const {state,catalog} of [setup(15,1),setup(15,3,{x:1,terrainId:'water'}),setup(15,4,{x:2,elevation:3}),
      setup(15,5,{x:1,terrainId:'water'}),setup(15,4,{x:2,terrainId:'forest'}),setup(15,4,undefined,true)]) {
    const before=structuredClone(state);
    expect(dispatch(state,charge,catalog)).toMatchObject({ok:false});
    expect(state).toEqual(before);
  }
  const {state,catalog}=setup(15,5);
  const exhausted=structuredClone(state), cursor=Number.MAX_SAFE_INTEGER;
  const [a,b,c]=state.rng.words;
  const noDraw={...state,rng:{cursor,words:[a,b,c,(cursor%UINT32_RANGE+RNG_WARMUP_DRAWS+1)%UINT32_RANGE] as const}};
  expect(previewAttack(noDraw,charge,catalog).ok).toBe(true);
  expect(dispatch(noDraw,charge,catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(noDraw.units).toEqual(exhausted.units);
  const moved=act(state,catalog,{type:'move',unitId:2,to:{x:1,y:0}});
  expect(dispatch(moved,charge,catalog)).toEqual({ok:false,reason:'alreadyMoved'});
});
