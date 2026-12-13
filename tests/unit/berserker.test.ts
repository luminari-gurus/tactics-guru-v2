import { assert, expect, it } from 'vitest';
import { battleCatalog } from '../../src/content/catalog';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { readBattleState } from '../../src/domain/battle';
import { previewAttack } from '../../src/domain/combat';
import { afterBerserkerStrike, combatStats } from '../../src/domain/effects';
import { rollDie } from '../../src/domain/rng';
import { decodeBattleSave, encodeBattleSave } from '../../src/domain/saveEnvelope';
import { createBattle, dispatch } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';

const attack = {type:'useAbility',unitId:2,abilityId:'ability:basic_attack',target:{unitId:1}} as const;
function setup(natural = 15) {
  const map: MapRecord = {
    id:'map:berserker',width:6,height:1,
    cells:Array.from({length:6},(_,x)=>({x,y:0,elevation:0,terrainId:'grass'})),
    spawns:[{id:1,side:'heroes',unitId:'fighter',x:1,y:0},{id:2,side:'enemies',unitId:'orc_berserker',x:0,y:0}],
  };
  const basic=battleCatalog.abilities[attack.abilityId];
  const catalog: ContentCatalog = {...battleCatalog, maps:{[map.id]:map},
    enemies:{...battleCatalog.enemies,orc_berserker:{...battleCatalog.enemies.goblin_grunt,id:'orc_berserker'}},
    abilities:{...battleCatalog.abilities,[basic.id]:{...basic,owners:[...basic.owners,'orc_berserker']}}};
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
