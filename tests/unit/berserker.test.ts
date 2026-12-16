import { assert, expect, it } from 'vitest';
import { readDungeonEncounterCatalog } from '../../src/content/dungeonEncounters';
import { berserkerEncounterCatalog, fullBiomeDungeonBattleCatalog } from '../../src/content/expandedDungeonEncounters';
import { skeletonArcherBattleContent } from '../../src/content/graveyardFamily';
import { acceptDungeonBattle, dungeonBattle, freshDungeon, freshLocalDungeon, startDungeonBattle } from '../../src/domain/dungeon';
import { BERSERKER_ENCOUNTER_POLICY, SKELETON_ARCHER_ENCOUNTER_POLICY, encounterBattleCatalog, readDungeonEncounterSelection } from '../../src/domain/dungeonEncounters';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { rankedDungeonV1, rankedDungeonV2 } from '../../src/domain/rankedDungeonVersions';
import { atEncounter, checkedDungeon } from '../helpers/dungeonFixtures';
import { playerDecision } from '../helpers/playerPolicy';
import { BattleSession } from '../../src/app/BattleSession';
import { berserkerBattleContent } from '../../src/content/quarryFamily';
import { validateContent } from '../../src/content/validate';
import { planEnemyTurn, runEnemyTurn } from '../../src/domain/ai';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { BattleLog, filterBattleLog } from '../../src/ui/battleLog';
import { eventText, previewText, unitFeedback } from '../../src/ui/hud';
import { recklessCharge } from '../../src/content/abilities';
import { REPLAY_FORMAT_VERSION, RNG_WARMUP_DRAWS, UINT32_RANGE } from '../../src/domain/constants';
import { battleCatalog } from '../../src/content/catalog';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { readBattleState } from '../../src/domain/battle';
import { previewAttack } from '../../src/domain/combat';
import { afterBerserkerStrike, combatStats } from '../../src/domain/effects';
import { rollDie } from '../../src/domain/rng';
import { decodeBattleSave, encodeBattleSave } from '../../src/domain/saveEnvelope';
import { createBattle, dispatch, replayBattle, replayCommandSequence } from '../../src/domain/turns';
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
  const catalog=berserkerBattleContent({...battleCatalog,maps:{[map.id]:map}});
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

it('validates the optional enemy, its fallback and exclusive charge profile',()=>{
  const catalog=berserkerBattleContent(battleCatalog);
  const checked=validateContent(catalog);
  assert(checked.ok,JSON.stringify(checked.ok?[]:checked.errors));
  expect(catalog.enemies.orc_berserker).toMatchObject({spriteAssetId:'asset:pit_ogre_sprite',
    portraitAssetId:'asset:pit_ogre_portrait',stats:{maxHp:18,move:5,jump:1,accuracy:4,armorClass:11,power:5,dexterity:-1,will:-1}});
  for (const patch of [{owners:['goblin_grunt']},{minSteps:2},{baseDamage:7},{rangeMax:2}]) {
    expect(validateContent({...catalog,abilities:{...catalog.abilities,
      [charge.abilityId]:{...recklessCharge,...patch}}}).ok).toBe(false);
  }
});

it('risks exposure for extra damage, not overkill, independent of the next roll and input order',()=>{
  const {state,catalog}=setup(15,4);
  const expected={ok:true,commands:[charge,{type:'endTurn',unitId:2}]};
  expect(planEnemyTurn(state,2,catalog)).toEqual(expected);
  const miss=setup(1,4);
  expect(planEnemyTurn({...miss.state,units:[...miss.state.units].reverse()},2,miss.catalog)).toEqual(expected);
  const weak={...state,units:[{...state.units[0],hp:5},state.units[1]]};
  expect(planEnemyTurn(weak,2,catalog)).toEqual({ok:true,commands:[
    {type:'move',unitId:2,to:{x:3,y:0}},attack,{type:'endTurn',unitId:2}]});
});

it('projects and logs the same effects, without replaying the strike from presentation',()=>{
  const {state,catalog}=setup(15,4);
  const session=new BattleSession(catalog,state,state.seed,undefined,true);
  const log=new BattleLog(state,false,id=>id,eventText);
  expect(previewText(previewAttack(state,charge,catalog))).toContain('Reckless Exposure');
  const step=session.nextEnemy(); assert(step);
  log.append(step.before,step.events);
  const rows=log.snapshot().entries.slice(1);
  expect(rows.every(e=>e.context.action.type==='ability')).toBe(true);
  expect(filterBattleLog(rows,'statusSaves').map(e=>e.type)).toEqual(['recklessExposure','bloodFrenzy']);
  expect(rows.map(e=>e.text).join(' ')).toContain('Blood Frenzy 1/3');
  expect(rows.map(e=>e.text).join(' ')).toContain('Reckless Exposure');
  expect(unitFeedback(session,session.active)).toMatchObject({accuracy:5,armorClass:9,
    status:expect.stringContaining('Blood Frenzy 1/3'),support:expect.stringContaining('Reckless Charge')});
  expect(abilityPresentation(step.events,catalog).feedback).toContainEqual(expect.objectContaining({unitId:1,text:expect.stringContaining('11')}));
  expect(session.nextEnemy()).toBeNull();
  session.finishPresentation(step.token);
  session.finishPresentation(step.token);
  const end=session.nextEnemy();assert(end);
  expect(end.after.units[0].hp).toBe(state.units[0].hp-11);
  expect(session.replay?.commands).toHaveLength(2);
  const reply=previewAttack(end.after,{...attack,unitId:1,target:{unitId:2}},catalog);
  expect(previewText(reply)).toContain('AC 9 (Reckless Exposure −2 AC)');
});

it('enables the variant only in the new local Quarry pack and preserves older battle identities',()=>{
  const content=berserkerBattleContent(skeletonArcherBattleContent(fullBiomeDungeonBattleCatalog));
  const checked=readDungeonEncounterCatalog(berserkerEncounterCatalog,content);
  assert(checked.ok,JSON.stringify(checked.ok ? [] : checked));
  const local=dungeonBattle(freshDungeon('orc',919,BERSERKER_ENCOUNTER_POLICY,true))!;
  expect(dungeonBattle(freshLocalDungeon('orc',919))!.selection).toMatchObject({biome:'quarry',compositionId:'quarry_berserker'});
  expect(local.selection).toMatchObject({policy:BERSERKER_ENCOUNTER_POLICY,biome:'quarry',compositionId:'quarry_berserker'});
  const authored=validateContent(encounterBattleCatalog(local.selection));
  assert(authored.ok,JSON.stringify(authored.ok?[]:authored.errors));
  for(const policy of [rankedDungeonV1.encounterPolicy,rankedDungeonV2.encounterPolicy,SKELETON_ARCHER_ENCOUNTER_POLICY] as const) {
    const prior=checkedDungeon(startDungeonBattle(atEncounter(freshDungeon('orc',919,policy,true))));
    const encoded=encodeDungeon(prior); assert(encoded.ok);
    const restored=checkedDungeon(decodeDungeon(encoded.text));
    const previous=dungeonBattle(restored)!;
    expect(restored.activeBattle).toEqual(prior.activeBattle);
    expect(previous.selection).toMatchObject({policy,compositionId:'quarry_patrol_3'});
    expect(previous.state.versions.content).toBe('sha256:01fdfff2802f4c2902ff56f1922d46e41a753f3e643bda9ecd6d8d8c29a2f186');
    expect(previous.catalog.enemies.orc_berserker).toBeUndefined();
    expect(previous.catalog.abilities[recklessCharge.id]).toBeUndefined();
    expect(readDungeonEncounterSelection({...local.selection,policy},1,0,'quarry',policy)).toBeNull();
  }
}, 30_000); // Includes validating the full authored Dungeon encounter catalogue.

it('continues a saved Quarry charge at the pending Wait, with replay-identical HP, effects and RNG',()=>{
  let dungeon=checkedDungeon(startDungeonBattle(atEncounter(freshLocalDungeon('witness',919))));
  const {state:initial,catalog}=dungeonBattle(dungeon)!;
  let state=initial;
  const history:Command[]=[];
  for (let i=0;i<3;i++) {
    const command=playerDecision(state,catalog);
    history.push(command);
    state=act(state,catalog,command);
    dungeon=checkedDungeon(acceptDungeonBattle(dungeon,state));
  }
  const actor=state.initiative[state.activeIndex];
  const plan=planEnemyTurn(state,actor,catalog);assert(plan.ok);
  const command=plan.commands[0];
  expect(command).toMatchObject({type:'useAbility',abilityId:recklessCharge.id});
  const uninterrupted=runEnemyTurn(state,actor,catalog);assert(uninterrupted.ok);
  const charged=act(state,catalog,command);
  expect(charged.units.find(u=>u.id===actor)).toMatchObject({frenzyStacks:1,recklessExposure:1});
  const save=encodeDungeon(checkedDungeon(acceptDungeonBattle(dungeon,charged)));assert(save.ok);
  const loaded=checkedDungeon(decodeDungeon(save.text));
  expect(loaded.activeBattle).toEqual(charged);
  const resumed=runEnemyTurn(loaded.activeBattle,actor,dungeonBattle(loaded)!.catalog);assert(resumed.ok);
  expect(resumed.commands).toEqual([{type:'endTurn',unitId:actor}]);
  expect(resumed.state).toEqual(uninterrupted.state);
  const replay=replayCommandSequence(initial,[...history,command,...resumed.commands],catalog);
  assert(replay.ok);
  expect(replay.state).toEqual(resumed.state);
  expect(replay.events.filter(e=>e.type==='recklessExposure')).toHaveLength(1);
});
