import { assert, expect, it, vi } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog } from '../../src/content/types';
import type { ItemOwnership } from '../../src/content/itemTypes';
import { BARKSKIN, BARKSKIN_CANDIDATE, scopedBarkskinProfile } from '../../src/domain/barkskin';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticBarkskinBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility, previewAttack, previewMagicMissile } from '../../src/domain/combat';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { combatStats } from '../../src/domain/effects';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { MANYSHOT_CANDIDATE } from '../../src/domain/manyshot';
import { POINT_BLANK_SHOT } from '../../src/domain/pointBlankShot';
import { rollDie } from '../../src/domain/rng';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { actionCommand, actionTargets, friendlyFire, ownedAbilities } from '../../src/ui/battleActions';
import { BattleSelection, legalSpecials, selectableSpecials } from '../../src/ui/battleSelection';
import { battleUnitTargetOptions, eventText, previewText, unitFeedback } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';

const scope = { policy:CLASS_FEAT_PROGRESSION_VERSION, mode:'local-dungeon', runId:'synthetic-barkskin', revision:7 } as const;
const mapId='map:forest_ruins', original=runContext.catalog, map=original.maps[mapId];
const trusted={...original, enemies:{...original.enemies,goblin_grunt:{...original.enemies.goblin_grunt,
  stats:{...original.enemies.goblin_grunt.stats,maxHp:1,accuracy:2}}},
  maps:{...original.maps,[mapId]:{...map,cells:map.cells.map(tile=>({...tile,terrainId:'grass',elevation:0})),
    spawns:[
      {id:1,side:'heroes',unitId:'fighter',x:1,y:2},
      {id:2,side:'heroes',unitId:'ranger',x:2,y:2},
      {id:3,side:'heroes',unitId:'mage',x:2,y:4},
      {id:4,side:'enemies',unitId:'goblin_grunt',x:3,y:2},
      {id:5,side:'enemies',unitId:'goblin_grunt',x:3,y:4},
    ]},
  },
} as const satisfies ContentCatalog;
const ownership={consumables:[],equipment:[{instanceId:'synthetic-barkskin:floor:1:reward:0:loot',itemId:'item:warding_charm'}],
  assignments:[{instanceId:'synthetic-barkskin:floor:1:reward:0:loot',slot:'charm',heroId:'mage'}],
} as const satisfies ItemOwnership;

function witness({picked=true,fighterHp=18,rangerHp=12}: {picked?:boolean;fighterHp?:number;rangerHp?:number} = {}) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='ranger'?1320:heroId==='mage'?60:0,
    hp:heroId==='ranger'?rangerHp:heroId==='fighter'?fighterHp:11}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const encoded=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,
    picks:heroId==='ranger'?[{earnedTier:2,candidateId:'class-feat:ranger:mark-target'},
      {earnedTier:4,candidateId:POINT_BLANK_SHOT.id},{earnedTier:6,candidateId:MANYSHOT_CANDIDATE},
      ...(picked?[{earnedTier:8,candidateId:BARKSKIN_CANDIDATE} as const]:[])] :
      heroId==='mage'?[{earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE}]:[],
  })),context);
  assert(encoded.ok);
  const source={checkpoint:'verified-isolated-barkskin-revision-7',context,phase:'ready',hasActiveBattle:false,featText:encoded.text,party} as const;
  return {source,admission:{...scope,checkpoint:source.checkpoint}};
}

function prepare(seed=19, options?:Parameters<typeof witness>[0]) {
  const {admission,source}=witness(options);
  const projected=projectSyntheticBarkskinBattle(admission,source,trusted,{ownership,items:runContext.items});
  assert(projected);
  const {catalog}=projected;
  const initial=initializeDungeonBattle(mapId,seed,catalog,projected.party,ownership,true);
  assert(initial);
  return {catalog,initial};
}

const turn=(unitId:number)=>({type:'endTurn',unitId} as const);
const bark=(targetId:number,unitId=2)=>({type:'useAbility',unitId,abilityId:BARKSKIN.id,target:{unitId:targetId}} as const);
const missile=(target:number)=>({type:'useAbility',unitId:3,abilityId:'ability:magic_missile',target:{missileTargets:[target]}} as const);
const shield={type:'useAbility',unitId:3,abilityId:MAGE_SHIELD.id,target:{unitId:3}} as const;
const melee=(unitId:number,targetId:number)=>({type:'useAbility',unitId,abilityId:'ability:basic_attack',target:{unitId:targetId}} as const);
const unit=(state:BattleState,id:number)=>state.units.find(value=>value.id===id)!;

function accept(state:BattleState,command:Command,catalog:ContentCatalog,history:Command[] = []) {
  const result=dispatch(state,command,catalog);
  assert(result.ok,JSON.stringify(result));
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  history.push(command);
  return result;
}
function until(state:BattleState,next:number,catalog:ContentCatalog,history:Command[] = [], advance=false) {
  for(let i=0;i<=state.units.length;i++) {
    const active=state.initiative[state.activeIndex];
    if(active===next && !advance)return state;
    advance=false;
    state=accept(state,turn(active),catalog,history).state;
  }
  throw Error('Actor did not get another turn');
}

it('issues only the exact synthetic Ranger L8 choice, never an ordinary half-tier or unscoped replay',()=>{
  const {source,admission}=witness(), saved=witness({picked:false});
  expect(admitClassFeatCombatOption(admission,source.context,trusted,'ranger',BARKSKIN_CANDIDATE,saved.source.featText)).toBe('inactive');
  expect(projectClassFeatBattle(admission,source,trusted)).toBeNull();
  expect(projectSyntheticBarkskinBattle(saved.admission,saved.source,trusted)).toBeNull();
  for(const rejected of [null,{...admission,revision:6},{...admission,runId:'other'},{...admission,checkpoint:'other'}])
    expect(projectSyntheticBarkskinBattle(rejected,source,trusted)).toBeNull();
  expect(projectSyntheticBarkskinBattle(admission,{...source,phase:'reward'},trusted)).toBeNull();
  expect(projectSyntheticBarkskinBattle(admission,{...source,hasActiveBattle:true},trusted)).toBeNull();
  expect(projectSyntheticBarkskinBattle({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},trusted)).toBeNull();
  expect(projectSyntheticBarkskinBattle(admission,source,{...trusted,abilities:{...trusted.abilities,[BARKSKIN.id]:BARKSKIN}})).toBeNull();
  const {catalog,initial}=prepare();
  expect(scopedBarkskinProfile(catalog)).toBe(BARKSKIN);
  expect(catalog.abilities['ability:spike_growth']).toBeUndefined();
  const different=projectSyntheticBarkskinBattle({...admission,checkpoint:'other-approved-checkpoint'},
    {...source,checkpoint:'other-approved-checkpoint'},trusted,{ownership,items:runContext.items});
  assert(different);
  expect(readBattleState(initial,different.catalog).ok).toBe(false);
  expect(Object.isFrozen(catalog.maps[mapId].cells[0])).toBe(true);
  for(const copy of [{...catalog},structuredClone(catalog)]) {
    expect(contentVersion(copy)).toBe(contentVersion(catalog));
    expect(scopedBarkskinProfile(copy)).toBeNull();
    expect(readBattleState(initial,copy).ok).toBe(false);
  }
  const unpicked=projectClassFeatBattle(saved.admission,saved.source,trusted); assert(unpicked);
  const battle=createBattle(mapId,19,unpicked.catalog); assert(battle.ok);
  expect(dispatch(until(battle.state,2,unpicked.catalog),bark(2),unpicked.catalog)).toEqual({ok:false,reason:'unknownAbility'});
});

it('spends one action and no RNG, shifts an actual rolled attack from hit to miss, and cannot refresh',()=>{
  let selected: ReturnType<typeof prepare> | undefined;
  for(let seed=0;seed<30;seed++){
    const fixture=prepare(seed), enemy=until(fixture.initial,4,fixture.catalog);
    const attack=previewAttack(enemy,melee(4,2),fixture.catalog); assert(attack.ok);
    const die=rollDie(enemy.rng,20).value;
    if(die>1 && die<20 && [0,1].includes(die+attack.bonus-attack.armorClass)){selected=fixture;break;}
  }
  assert(selected);
  const {initial,catalog}=selected, history:Command[]=[];
  const before=until(initial,2,catalog,history), bare=until(before,4,catalog);
  const cast=accept(before,bark(2),catalog,history);
  expect(cast.state.rng).toEqual(before.rng);
  expect(unit(cast.state,2)).toMatchObject({hp:unit(before,2).hp,hasActed:true,hasMoved:false,barkskinFrom:2,barkskinCastRound:before.round});
  expect(cast.state.commandCount).toBe(before.commandCount+1);
  const moved=dispatch(cast.state,{type:'move',unitId:2,to:{x:2,y:3}},catalog); assert(moved.ok);
  expect(unit(moved.state,2)).toMatchObject({hasMoved:true,hasActed:true,barkskinFrom:2});
  expect(cast.events.map(e=>e.type)).toEqual(['abilityUsed','barkskinApplied']);
  const covered=until(cast.state,4,catalog,history);
  const plain=accept(bare,melee(4,2),catalog), adjusted=accept(covered,melee(4,2),catalog,history);
  expect(plain.events.find(e=>e.type==='attackRolled')).toMatchObject({result:'hit',armorClass:catalog.heroes.ranger.stats.armorClass});
  expect(adjusted.events.find(e=>e.type==='attackRolled')).toMatchObject({result:'miss',armorClass:catalog.heroes.ranger.stats.armorClass+2});
  expect(plain.state.rng).toEqual(adjusted.state.rng);
  const later=until(adjusted.state,2,catalog,history);
  expect(combatStats(unit(later,2),catalog).armorClass).toBe(catalog.heroes.ranger.stats.armorClass+2);
  expect(dispatch(later,bark(1),catalog)).toEqual({ok:false,reason:'useExhausted'});
  const replay=replayCommandSequence(initial,history,catalog);assert(replay.ok);
  expect(replay.state).toEqual(later);
  const oneLeft=accept(until(later,3,catalog),missile(4),catalog).state;
  expect(unit(oneLeft,2).barkskinFrom).toBe(2);
  const terminal=accept(until(oneLeft,3,catalog,[],true),missile(5),catalog).state;
  expect(terminal.outcome).toBe('playerWin');
  expect(unit(terminal,2)).not.toHaveProperty('barkskinFrom');
  expect(unit(terminal,2)).not.toHaveProperty('barkskinCastRound');
  const fresh=createBattle(mapId,initial.seed,catalog); assert(fresh.ok);
  expect(previewAbility(until(fresh.state,2,catalog),bark(2),catalog).ok).toBe(true);
});

it('keeps Barkskin on another hero after caster defeat, then clears the target and terminal flags',()=>{
  const {initial,catalog}=prepare(19,{rangerHp:1,fighterHp:1}), history:Command[]=[];
  const start=until(initial,2,catalog,history);
  expect(dispatch(start,bark(4),catalog)).toEqual({ok:false,reason:'ineligibleAlly'});
  expect(dispatch(start,bark(3),catalog)).toEqual({ok:false,reason:'outOfRange'});
  expect(dispatch(start,{...bark(3),target:{cell:{x:2,y:2}}},catalog)).toEqual({ok:false,reason:'wrongTargetKind'});
  expect(dispatch(until(start,1,catalog),bark(1,1),catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  const cast=accept(start,bark(1),catalog,history);
  const validate=(updates:(u:BattleState['units'][number])=>BattleState['units'][number])=>
    expect(readBattleState({...cast.state,units:cast.state.units.map(updates)},catalog).ok).toBe(false);
  validate(u=>u.id===1?{...u,barkskinFrom:3}:u);
  validate(u=>u.id===3?{...u,barkskinFrom:2}:u);
  validate(u=>u.id===2?{...u,hasActed:false}:u);
  const mage=until(cast.state,3,catalog,history);
  const noCaster=accept(mage,missile(2),catalog,history).state;
  expect(unit(noCaster,2)).toMatchObject({hp:0,barkskinCastRound:start.round});
  expect(unit(noCaster,1).barkskinFrom).toBe(2);
  expect(combatStats(unit(noCaster,1),catalog).armorClass).toBe(catalog.heroes.fighter.stats.armorClass+2);
  const again=until(noCaster,3,catalog,history,true);
  const unarmored=previewMagicMissile(again,missile(1),catalog);assert(unarmored.ok);
  expect(unarmored.blockedMissiles).toBeUndefined();
  const dead=accept(again,missile(1),catalog,history).state;
  expect(unit(dead,1).hp).toBe(0);
  expect(unit(dead,1)).not.toHaveProperty('barkskinFrom');
  const defeated=accept(until(dead,3,catalog,history,true),missile(4),catalog,history).state;
  const end=accept(until(defeated,3,catalog,history,true),missile(5),catalog,history).state;
  expect(end.outcome).toBe('playerWin');
  expect(end.units.every(u=>u.barkskinCastRound===undefined && u.barkskinFrom===undefined)).toBe(true);
  const replay=replayCommandSequence(initial,history,catalog); assert(replay.ok);
  expect(replay.state).toEqual(end);
  const deadBefore=prepare(19,{fighterHp:0});
  // Tested directly on an accepted ongoing snapshot; there is no UI target for the dead.
  const deadTarget={...start,units:start.units.map(u=>u.id===1?{...u,hp:0}:u)};
  expect(dispatch(deadTarget,bark(1),catalog)).toEqual({ok:false,reason:'targetDefeated'});
  expect(unit(deadBefore.initial,1).hp).toBe(0);
});

it('uses allied rail/radial targeting after a planned move and stacks with shield and equipped AC',()=>{
  const {initial,catalog}=prepare();
  const ready=until(initial,2,catalog), session=new BattleSession(catalog,ready,ready.seed);
  const controls=new BattleSelection(session), ally=unit(ready,3), enemy=unit(ready,4);
  expect(ownedAbilities(session).some(a=>a.id===BARKSKIN.id)).toBe(true);
  expect(actionTargets(session,BARKSKIN.id).map(u=>u.id)).toEqual([1,2,3]);
  expect(legalSpecials(session,session.active.cell).some(a=>a.id===BARKSKIN.id)).toBe(true);
  expect(legalSpecials(session,enemy.cell).some(a=>a.id===BARKSKIN.id)).toBe(false);
  expect(legalSpecials(session,ally.cell).some(a=>a.id===BARKSKIN.id)).toBe(false);
  expect(actionCommand(session,BARKSKIN.id,ally.cell)).toEqual(bark(3));
  const move={type:'move',unitId:2,to:{x:2,y:3}} as const;
  expect(selectableSpecials(session,move.to,move).some(a=>a.id===BARKSKIN.id)).toBe(true);
  // Render the same option elements inserted by BattleHud's real target rail.
  const {document,ElementNode}=syntheticPartyDom();
  vi.stubGlobal('Option',class extends ElementNode {
    constructor(label:string,value:string) { super('option'); this.textContent=label; this.value=value; }
  });
  try {
    const select=document.createElement('select');
    const before=battleUnitTargetOptions(session,BARKSKIN.id,null) as unknown as InstanceType<typeof ElementNode>[];
    expect(before.find(option=>option.value==='2,4')?.textContent.toLowerCase()).toContain('out of range');
    const after=battleUnitTargetOptions(session,BARKSKIN.id,move) as unknown as InstanceType<typeof ElementNode>[];
    select.replaceChildren(...after);
    expect(select.options.map(option=>option.value)).toEqual(['1,2','2,3','2,4']);
    expect(select.options.find(option=>option.value==='1,2')?.textContent.toLowerCase()).toContain('out of range');
    expect(select.options.find(option=>option.value==='2,4')?.textContent).toBe('Mage #3 · HP 11/15 · Ally');
  } finally { vi.unstubAllGlobals(); }
  controls.startPlan();
  expect(controls.choosePlanDestination(ally.cell)).toBe(false);
  expect(controls.choosePlanDestination(move.to)).toBe(true);
  expect(controls.commitSpecial(move.to,BARKSKIN.id)).toMatchObject({ok:true,commit:false});
  controls.selectCell(move.to);
  expect(session.pendingPlan).toEqual({move,ability:bark(2)});
  expect(controls.overlays().find(o=>o.cell.x===2 && o.cell.y===3)).toMatchObject({valid:true,selected:true});
  controls.selectCell({x:2,y:2});
  expect(session.pendingPlan).toBeNull();
  controls.selectCell(ally.cell);
  expect(controls.overlays().find(o=>o.cell.x===ally.cell.x && o.cell.y===ally.cell.y)).toMatchObject({valid:true,selected:true});
  expect(controls.message).toContain('+2 natural armor AC');
  expect(controls.message).not.toContain('Friendly fire');
  expect(friendlyFire(session,bark(3))).toBe('');
  expect(session.pendingPlan).toEqual({move,ability:bark(3)});
  controls.clear();
  expect(session.pendingPlan).toBeNull();
  expect(session.state).toEqual(ready);
  expect(session.preparePlan(move,bark(3)).ok).toBe(true);
  const approach=session.confirmPlan();assert(approach);
  session.finishPresentation(approach.token);
  const ward=session.confirmPlannedAbility();assert(ward);
  expect(ward.after.rng).toEqual(ready.rng);
  expect(unit(ward.after,2)).toMatchObject({hasMoved:true,hasActed:true,barkskinCastRound:ready.round});
  expect(unit(ward.after,3).barkskinFrom).toBe(2);
  session.finishPresentation(ward.token);
  const preview=ward.events.find(e=>e.type==='barkskinApplied');assert(preview);
  expect(eventText(preview,id=>String(id))).toContain('3 gains Barkskin');
  const mage=until(ward.after,3,catalog), protectedState=accept(mage,shield,catalog).state;
  const info=unitFeedback(new BattleSession(catalog,protectedState,ready.seed),unit(protectedState,3));
  expect(info.armorClass).toBe(original.heroes.mage.stats.armorClass+1+2+4);
  expect(info.status).toContain('Barkskin');
  const incoming=until(protectedState,5,catalog);
  expect(previewAttack(incoming,melee(5,3),catalog)).toMatchObject({armorClass:info.armorClass});
  const readyMage=new BattleSession(catalog,mage,ready.seed);
  expect(friendlyFire(readyMage,missile(2))).toContain('Friendly fire');
  const preflight=previewMagicMissile(mage,missile(2),catalog);assert(preflight.ok);
  expect(previewText(preflight)).toContain('Automatic hit');
});
