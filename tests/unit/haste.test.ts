import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord, TerrainId } from '../../src/content/types';
import { contentVersion, readBattleState, readReplay } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticHasteBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility, previewHaste, previewAttack } from '../../src/domain/combat';
import { REPLAY_FORMAT_VERSION } from '../../src/domain/constants';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { combatStats } from '../../src/domain/effects';
import { previewMovement } from '../../src/domain/grid';
import { FALSE_LIFE, FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { HASTE, HASTE_CANDIDATE, scopedHasteProfile } from '../../src/domain/haste';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { enemyThreats } from '../../src/domain/threat';
import { actionCommand, actionTargets, ownedAbilities } from '../../src/ui/battleActions';
import { previewText } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const scope={policy:CLASS_FEAT_PROGRESSION_VERSION,mode:'local-dungeon',runId:'haste-scope',revision:9} as const;
const mapId='map:forest_ruins', before=runContext.catalog, map=before.maps[mapId];
const xy=(x:number,y:number)=>({x,y});
const cast=(unitId=1)=>({type:'useAbility',unitId:3,abilityId:HASTE.id,target:{unitId}} as const);
const basic=(unitId=1,target=4)=>({type:'useAbility',unitId,abilityId:'ability:basic_attack',target:{unitId:target}} as const);
const strike=(unitId=1,target=5)=>({...basic(unitId,target),hasteStrike:true} as const);
const shield={type:'useAbility',unitId:3,abilityId:MAGE_SHIELD.id,target:{unitId:3}} as const;
const life={type:'useAbility',unitId:3,abilityId:FALSE_LIFE.id,target:{unitId:3}} as const;
const move=(unitId:number,x:number,y:number)=>({type:'move',unitId,to:xy(x,y)} as const);
const wait=(unitId:number)=>({type:'endTurn',unitId} as const);
const active=(state:BattleState)=>state.initiative[state.activeIndex];
const unit=(state:BattleState,id:number)=>state.units.find(u=>u.id===id)!;
const ownership={consumables:[],equipment:[],assignments:[]};

type Health={fighter?:number;ranger?:number;mage?:number};
function authored({terrain,foe=25,farFoe=true}:{
  terrain?:(x:number,y:number)=>TerrainId;foe?:number;farFoe?:boolean}={}):ContentCatalog {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:2,y:2},
    {id:2,side:'heroes',unitId:'ranger',x:1,y:5},
    {id:3,side:'heroes',unitId:'mage',x:1,y:3},
    {id:4,side:'enemies',unitId:'goblin_grunt',x:3,y:2},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:2,y:3},
    ...(farFoe?[{id:6,side:'enemies',unitId:'goblin_grunt',x:7,y:6} as const]:[]),
  ];
  return {...before,
    maps:{...before.maps,[mapId]:{...map,spawns,cells:map.cells.map(tile=>({...tile,elevation:0,terrainId:terrain?.(tile.x,tile.y)??'grass'}))}},
    enemies:{...before.enemies,goblin_grunt:{...before.enemies.goblin_grunt,damageTraits:{piercing:'resistant',bludgeoning:'vulnerable'},
      stats:{...before.enemies.goblin_grunt.stats,maxHp:foe,dexterity:2}}},
  };
}
function witness(pick:typeof HASTE_CANDIDATE|'class-feat:mage:fireball'|null=HASTE_CANDIDATE,hp:Health={},cleave=false) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='mage'||(heroId==='fighter' && cleave)?840:0,hp:hp[heroId]??12}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const save=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='mage'?[
    {earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE},
    ...(pick?[{earnedTier:6 as const,candidateId:pick}]:[]),
  ]:heroId==='fighter' && cleave ? [
    {earnedTier:2,candidateId:'class-feat:fighter:second-wind'},
    {earnedTier:4,candidateId:'class-feat:fighter:power-attack'},
    {earnedTier:6,candidateId:'class-feat:fighter:cleave'},
  ]:[]})),context);
  assert(save.ok);
  const admission={...scope,checkpoint:'exact-isolated-haste-ready-9'};
  return {admission,source:{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:save.text,party} as const};
}
function fixture(seed=19,base=authored(),hp?:Health,cleave=false) {
  const {admission,source}=witness(HASTE_CANDIDATE,hp,cleave);
  const projected=projectSyntheticHasteBattle(admission,source,base);assert(projected);
  const {catalog}=projected;
  const initial=initializeDungeonBattle(mapId,seed,catalog,projected.party,ownership,false);assert(initial);
  return {catalog,initial};
}
function use(state:BattleState,command:Command,catalog:ContentCatalog,history:Command[]=[]){
  const result=dispatch(state,command,catalog);assert(result.ok,JSON.stringify({command,result}));
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  history.push(command);return result;
}
function until(state:BattleState,id:number,catalog:ContentCatalog,history:Command[]=[]){
  for(let i=0;i<=state.units.length;i++){
    if(active(state)===id)return state;
    state=use(state,wait(active(state)),catalog,history).state;
  }
  throw Error('No living actor');
}

it('issues only the exact synthetic Mage L6 choice and keeps the ordinary incomplete slot, peer and foreign scopes closed',()=>{
  const base=authored(), {admission,source}=witness(), pending=witness(null), other=witness('class-feat:mage:fireball');
  expect(admitClassFeatCombatOption(admission,source.context,base,'mage',HASTE_CANDIDATE,pending.source.featText)).toBe('unimplemented');
  expect(admitClassFeatCombatOption(admission,source.context,base,'mage','class-feat:mage:fireball',pending.source.featText)).toBe('unimplemented');
  expect(projectClassFeatBattle(admission,source,base)).toBeNull();
  expect(projectSyntheticHasteBattle(pending.admission,pending.source,base)).toBeNull();
  expect(projectSyntheticHasteBattle(other.admission,other.source,base)).toBeNull();
  for(const rejected of [null,{...admission,runId:'other'},{...admission,revision:8},{...admission,checkpoint:'other'}])
    expect(projectSyntheticHasteBattle(rejected,source,base)).toBeNull();
  expect(projectSyntheticHasteBattle(admission,{...source,phase:'reward'},base)).toBeNull();
  expect(projectSyntheticHasteBattle(admission,{...source,hasActiveBattle:true},base)).toBeNull();
  expect(projectSyntheticHasteBattle({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},base)).toBeNull();
  expect(projectSyntheticHasteBattle(admission,source,{...base,abilities:{...base.abilities,[HASTE.id]:HASTE}})).toBeNull();
  const altered={...base.abilities['ability:basic_attack'],rangeMax:4};
  expect(projectSyntheticHasteBattle(admission,source,{...base,abilities:{...base.abilities,[altered.id]:altered}})).toBeNull();
  const checkpoint='another-issued-checkpoint';
  const reissued=projectSyntheticHasteBattle({...admission,checkpoint},{...source,checkpoint},base);assert(reissued);
  const {catalog,initial}=fixture();
  expect(scopedHasteProfile(catalog)).toBe(HASTE);
  expect(catalog.abilities[MAGE_SHIELD.id]).toBe(MAGE_SHIELD);
  expect(catalog.abilities[FALSE_LIFE.id]).toBe(FALSE_LIFE);
  expect(catalog.abilities['ability:magic_missile'].kind).toBe('magicMissile');
  expect(catalog.abilities['ability:fireball']).toBeUndefined();
  expect(readBattleState(initial,reissued.catalog).ok).toBe(false);
  expect(contentVersion({...catalog})).toBe(contentVersion(catalog));
  expect(readBattleState(initial,{...catalog}).ok).toBe(false);
  expect(dispatch(until(initial,1,catalog),{...cast(),unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  const legacy=createBattle(mapId,19,base);assert(legacy.ok);
  const ordinary=legacy.state;
  const replay={format:REPLAY_FORMAT_VERSION,versions:ordinary.versions,initial:ordinary,commands:[basic()]};
  expect(readReplay(replay,base).ok).toBe(true);
  expect(readReplay({...replay,commands:[strike()]},base).ok).toBe(false);
  expect(dispatch(ordinary,strike(),base)).toEqual({ok:false,reason:'malformedCommand'});
  const ready=until(initial,3,catalog),session=new BattleSession(catalog,ready,ready.seed,undefined,true);
  expect(ownedAbilities(session)).not.toContain(HASTE);
  expect(actionTargets(session,HASTE.id)).toEqual([]);
  expect(actionCommand(session,HASTE.id,unit(ready,1).cell)).toBeNull();
});

function nextTurn(state:BattleState,id:number,catalog:ContentCatalog,log:Command[]=[]){
  return until(use(state,wait(active(state)),catalog,log).state,id,catalog,log);
}
function speed(state:BattleState,catalog:ContentCatalog){
  const reach=previewMovement(state,active(state),catalog);assert(reach.ok);
  return Math.max(...reach.cells.map(c=>c.cost));
}

it('spends a single action, no roll or movement; enforces living, visible self/ally within four',()=>{
  const {catalog,initial}=fixture(), ready=until(initial,3,catalog);
  const at=(x:number,y:number)=>({...ready,units:ready.units.map(u=>u.id===2?{...u,cell:xy(x,y)}:u)});
  expect(previewHaste(at(5,3),cast(2),catalog)).toMatchObject({ok:true,targetId:2});
  expect(previewHaste(at(6,3),cast(2),catalog)).toEqual({ok:false,reason:'outOfRange'});
  expect(previewHaste(ready,cast(4),catalog)).toEqual({ok:false,reason:'ineligibleAlly'});
  const dead={...ready,units:ready.units.map(u=>u.id===2?{...u,hp:0}:u)};
  expect(dispatch(dead,cast(2),catalog)).toEqual({ok:false,reason:'targetDefeated'});
  const blocked=fixture(19,authored({terrain:(x,y)=>x===1 && y===4?'forest':'grass'}));
  expect(dispatch(until(blocked.initial,3,blocked.catalog),cast(2),blocked.catalog)).toEqual({ok:false,reason:'blockedLos'});
  const preview=previewAbility(ready,cast(),catalog);
  expect(preview).toMatchObject({ok:true,kind:'haste',targetId:1});
  expect(previewText(preview)).toContain('trade unused movement');
  const after=use(ready,cast(),catalog).state;
  expect(after.rng).toEqual(ready.rng);
  expect(unit(after,3)).toMatchObject({hasActed:true,hasMoved:false,hasteCast:{castRound:ready.round,targetId:1}});
  expect(dispatch(after,shield,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  const moved=use(after,move(3,0,3),catalog).state;
  expect(dispatch(nextTurn(moved,3,catalog),cast(3),catalog)).toEqual({ok:false,reason:'useExhausted'});
  expect(dispatch(use(ready,life,catalog).state,cast(),catalog)).toEqual({ok:false,reason:'alreadyActed'});
});

it.each([[1,0],[19,1]])('applies exactly two recipient turns across initiative order, seed %i',(seed,offset)=>{
  const {initial,catalog}=fixture(seed), mage=until(initial,3,catalog);
  const pending=use(mage,cast(),catalog).state;
  const base=combatStats(unit(pending,1),catalog), boosted={accuracy:base.accuracy+1,armorClass:base.armorClass+1};
  expect(unit(pending,1).haste).toBeUndefined();
  const first=nextTurn(pending,1,catalog);
  expect(first.round).toBe(mage.round+offset);
  const second=nextTurn(first,1,catalog),third=nextTurn(second,1,catalog);
  for (const turn of [first,second]){
    expect(speed(turn,catalog)).toBe(catalog.heroes.fighter.stats.move+2);
    expect(combatStats(unit(turn,1),catalog)).toEqual(boosted);
    expect(previewAttack(turn,basic(),catalog)).toMatchObject({ok:true,bonus:boosted.accuracy,
      bonusBreakdown:{modifiers:[{kind:'haste',amount:1}]}});
    const foe=until(turn,4,catalog);
    expect(previewAttack(foe,basic(4,1),catalog)).toMatchObject({ok:true,armorClass:boosted.armorClass});
  }
  expect(unit(third,1).haste).toBeUndefined();
  expect(combatStats(unit(third,1),catalog)).toEqual(base);
  expect(speed(third,catalog)).toBe(catalog.heroes.fighter.stats.move);
  expect(dispatch(until(third,3,catalog),cast(),catalog)).toEqual({ok:false,reason:'useExhausted'});
  const ordinary=use(third,basic(),catalog).state;
  expect(dispatch(ordinary,strike(),catalog).ok).toBe(false);
  expect(use(ordinary,move(1,2,1),catalog).state.outcome).toBe('ongoing');
});

it('only an explicit basic strike can consume unused movement, even on a miss; replays exactly',()=>{
  const {initial,catalog}=fixture(1),log:Command[]=[];
  const pending=use(until(initial,3,catalog,log),cast(),catalog,log).state;
  const first=nextTurn(pending,1,catalog,log);
  expect(dispatch(first,strike(),catalog).ok).toBe(false);
  const attack=use(first,basic(),catalog,log);
  expect(attack.events.filter(e=>e.type==='attackRolled')).toMatchObject([{result:'miss'}]);
  const ready=attack.state;
  expect(unit(ready,1)).toMatchObject({haste:'strikeReady',hasActed:true,hasMoved:false});
  expect(dispatch(ready,basic(),catalog)).toEqual({ok:false,reason:'alreadyActed'});
  expect(dispatch(ready,{...strike(),abilityId:'ability:guarded_strike'},catalog)).toEqual({ok:false,reason:'malformedCommand'});
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true);
  expect(session.prepare(strike()).ok).toBe(true);
  session.cancel();
  expect(session.confirm()).toBeNull();
  expect(session.state).toEqual(ready);
  expect(dispatch(ready,strike(1,6),catalog)).toEqual({ok:false,reason:'outOfRange'});
  expect(previewText(previewAttack(ready,strike(),catalog))).toContain('Haste strike uses movement');
  expect(enemyThreats(ready,catalog)).toMatchObject({ok:true,targets:expect.arrayContaining([1])});
  const extra=use(ready,strike(),catalog,log);
  expect(extra.events.filter(e=>e.type==='attackRolled')).toMatchObject([{targetId:5}]);
  expect(unit(extra.state,1)).toMatchObject({haste:'active',hasActed:true,hasMoved:true});
  for(const command of [move(1,2,1),basic(),strike()])
    expect(dispatch(extra.state,command,catalog).ok).toBe(false);
  const second=nextTurn(extra.state,1,catalog,log);
  const again=use(use(second,basic(),catalog,log).state,strike(),catalog,log).state;
  expect(readReplay({format:REPLAY_FORMAT_VERSION,versions:initial.versions,initial,commands:log},catalog).ok).toBe(true);
  expect(replayCommandSequence(initial,log,catalog)).toMatchObject({ok:true,state:again});
  expect(replayCommandSequence(initial,[...log,strike()],catalog).ok).toBe(false);
});

it('uses the increased budget even on a single costly edge without raising jump',()=>{
  const base=authored({terrain:(x,y)=>x===2&&y===1?'water':'grass'});
  const {catalog,initial}=fixture(19,{...base,terrains:{...base.terrains,water:{...base.terrains.water,moveCost:5}}});
  const original=until(initial,1,catalog);
  expect(dispatch(original,move(1,2,1),catalog)).toEqual({ok:false,reason:'unreachable'});
  const first=nextTurn(use(until(initial,3,catalog),cast(),catalog).state,1,catalog);
  expect(use(first,move(1,2,1),catalog).state.units[0].cell).toEqual(xy(2,1));
});

it('closes the choice on a move or wait; move-first and Guarded Strike cannot open it',()=>{
  const {initial,catalog}=fixture();
  const first=nextTurn(use(until(initial,3,catalog),cast(),catalog).state,1,catalog);
  const ready=use(first,basic(),catalog).state;
  const walked=use(ready,move(1,2,1),catalog).state;
  expect(unit(walked,1)).toMatchObject({haste:'active',hasMoved:true,hasActed:true});
  expect(dispatch(walked,strike(),catalog).ok).toBe(false);
  const waited=use(ready,wait(1),catalog).state;
  expect(unit(waited,1).haste).toBe('active');
  expect(dispatch(until(waited,1,catalog),strike(),catalog).ok).toBe(false);
  const movedFirst=use(first,move(1,3,3),catalog).state;
  const ordinary=use(movedFirst,basic(),catalog).state;
  expect(dispatch(ordinary,strike(),catalog).ok).toBe(false);
  const guarded=use(first,{...basic(),abilityId:'ability:guarded_strike'},catalog).state;
  expect(unit(guarded,1)).toMatchObject({haste:'active',guarded:true});
  expect(dispatch(guarded,strike(),catalog).ok).toBe(false);
});

it('self starts next turn, never grants another action after a spell, and stacks with Shield',()=>{
  const {initial,catalog}=fixture(), mage=until(initial,3,catalog);
  const pending=use(mage,cast(3),catalog).state;
  expect(speed(pending,catalog)).toBe(speed(mage,catalog));
  expect(dispatch(pending,strike(3),catalog).ok).toBe(false);
  const self=nextTurn(pending,3,catalog);
  expect(self.round).toBe(mage.round+1);
  expect(unit(self,3).haste).toBe('active');
  for(const command of [shield,life,{type:'useAbility',unitId:3,abilityId:'ability:magic_missile',target:{missileTargets:[4,4,4]}}] as const){
    const cast=use(self,command,catalog).state;
    expect(dispatch(cast,strike(3),catalog).ok).toBe(false);
    expect(dispatch(cast,basic(3,5),catalog).ok).toBe(false);
  }
  const guarded=use(self,shield,catalog).state;
  const forged={...guarded,units:guarded.units.map(u=>u.id===3?{...u,haste:'strikeReady'}:u)};
  expect(readBattleState(forged,catalog).ok).toBe(false);
  expect(combatStats(unit(guarded,3),catalog).armorClass).toBe(catalog.heroes.mage.stats.armorClass+5);
  const second=nextTurn(guarded,3,catalog);
  const attacked=use(second,basic(3,5),catalog).state;
  expect(dispatch(attacked,life,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  const spent=use(attacked,strike(3),catalog).state;
  expect(unit(nextTurn(spent,3,catalog),3).haste).toBeUndefined();
});

it('survives caster defeat, clears on target defeat, and retains the spent cast',()=>{
  const {initial,catalog}=fixture(19,authored(),{mage:1,fighter:1});
  const first=nextTurn(use(until(initial,3,catalog),cast(),catalog).state,1,catalog);
  const enemy=until(use(use(first,basic(),catalog).state,strike(),catalog).state,5,catalog);
  const killedCaster=use(enemy,basic(5,3),catalog).state;
  expect(unit(killedCaster,3).hp).toBe(0);
  const next=until(killedCaster,1,catalog);
  expect(unit(next,1).haste).toBe('active');
  expect(unit(nextTurn(next,1,catalog),1).haste).toBeUndefined();
  const killedTarget=use(enemy,basic(5,1),catalog).state;
  expect(unit(killedTarget,1).hp).toBe(0);
  expect(unit(killedTarget,1).haste).toBeUndefined();
  expect(dispatch(until(killedTarget,3,catalog),cast(3),catalog)).toEqual({ok:false,reason:'useExhausted'});
});

it('does not chain Cleave from the bonus attack; a terminal strike clears all Haste fields',()=>{
  const {initial,catalog}=fixture(1,authored({foe:1}),{},true);
  const first=nextTurn(use(until(initial,3,catalog),cast(),catalog).state,1,catalog);
  const extra=use(use(first,basic(),catalog).state,strike(),catalog);
  expect(unit(extra.state,5).hp).toBe(0);
  expect(unit(extra.state,4).hp).toBe(1);
  expect(extra.events.filter(e=>e.type==='attackRolled')).toHaveLength(1);

  const final=fixture(3,authored({foe:1,farFoe:false}));
  const ready=nextTurn(use(until(final.initial,3,final.catalog),cast(),final.catalog).state,1,final.catalog);
  const won=use(use(ready,basic(),final.catalog).state,strike(),final.catalog).state;
  expect(won.outcome).toBe('playerWin');
  expect(won.units.some(u=>u.haste || u.hasteCast)).toBe(false);
});

it('rejects malformed casts, off-turn or spent trades and early, missing or duplicate bonuses',()=>{
  const {initial,catalog}=fixture(), pending=use(until(initial,3,catalog),cast(),catalog).state;
  const first=nextTurn(pending,1,catalog);
  const ready=use(first,basic(),catalog).state;
  function reject(state:BattleState,id:number,patch:object){
    const forged={...state,units:state.units.map(u=>u.id===id?{...u,...patch}:u)};
    expect(readBattleState(forged,catalog).ok).toBe(false);
  }
  reject(pending,3,{hasteCast:{targetId:4,castRound:1}});
  reject(pending,3,{hasteCast:{targetId:1,castRound:2}});
  reject(pending,1,{haste:'active'});
  reject(first,2,{haste:'active'});
  reject(first,1,{haste:'strikeReady'});
  reject(ready,1,{hasMoved:true});
  reject(ready,1,{guarded:true});
  reject(use(ready,wait(1),catalog).state,1,{haste:'strikeReady'});
  const missing={...first,units:first.units.map(({haste,...rest})=>rest)};
  expect(readBattleState(missing,catalog).ok).toBe(false);
});
