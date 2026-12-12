import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { CLEAVE_CANDIDATE, ownsCleaveCatalog } from '../../src/domain/cleave';
import { previewAbility, previewAttack } from '../../src/domain/combat';
import { DRIVING_BASH, DRIVING_BASH_CANDIDATE } from '../../src/domain/drivingBash';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { POWER_ATTACK } from '../../src/domain/powerAttack';
import { rollDie, seedRng } from '../../src/domain/rng';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { ownsWeaponSpecializationCatalog, WEAPON_SPECIALIZATION, weaponSpecializationDamage } from '../../src/domain/weaponSpecialization';
import { BattleSelection } from '../../src/ui/battleSelection';
import { previewText } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'fighter-sword-mechanics'} as const;
const grant={...scope,revision:5,checkpoint:'reviewed-fighter-sword'};
const mapId='map:forest_ruins', authored=runContext.catalog;
const basic={type:'useAbility',unitId:1,abilityId:'ability:basic_attack',target:{unitId:4}} as const;
const guard={...basic,abilityId:'ability:guarded_strike'} as const;
const power={...basic,abilityId:POWER_ATTACK.id} as const;
const unit=(state:BattleState,id:number)=>state.units.find(row=>row.id===id)!;

function base(typed=false): ContentCatalog {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:3,y:3},{id:2,side:'heroes',unitId:'ranger',x:5,y:3},
    {id:3,side:'heroes',unitId:'mage',x:4,y:4},{id:4,side:'enemies',unitId:'goblin_grunt',x:4,y:3},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:3,y:2},{id:6,side:'enemies',unitId:'goblin_grunt',x:3,y:4},
  ];
  const map=authored.maps[mapId], abilities={...authored.abilities};
  if (typed) {
    const strike=abilities[guard.abilityId];assert(strike?.kind==='guardedAttack');
    abilities[guard.abilityId]={...strike,damageType:'piercing'};
  }
  return {...authored,abilities,maps:{...authored.maps,[mapId]:{...map,spawns,cells:map.cells.map(cell=>({...cell,
    terrainId:'grass' as const,elevation:0,
  }))}},enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,
    stats:{...authored.enemies.goblin_grunt.stats,maxHp:50,armorClass:12},
    ...(typed?{damageTraits:{piercing:'resistant' as const}}:{})}}};
}

function staged({pick='weapon',cleave=true,revision=grant.revision}:
  {pick?:'weapon'|'trip'|'pending';cleave?:boolean;revision?:number}={}) {
  const fresh=freshLocalDungeonFeatSnapshot(scope.runId,34);
  const party=fresh.party.map(hero=>({...hero,xp:hero.heroId==='fighter'?CLASS_FEAT_XP_THRESHOLDS[7]:0}));
  const context={...scope,revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='fighter'?[
    {earnedTier:2,candidateId:'class-feat:fighter:taunt'},
    {earnedTier:4,candidateId:'class-feat:fighter:power-attack'},
    {earnedTier:6,candidateId:cleave?CLEAVE_CANDIDATE:DRIVING_BASH_CANDIDATE},
    ...(pick==='pending'?[]:[{earnedTier:8,candidateId:pick==='weapon'?WEAPON_SPECIALIZATION.id:'class-feat:fighter:tripping-strike'}]),
  ]:[]}));
  const feats=encodeClassFeatSave(ledgers,context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision},featText:feats.text},scope);
  assert(text);
  const loaded=decodeLocalDungeonFeatSnapshot(text,scope);assert(loaded);
  return {checkpoint:grant.checkpoint,context,phase:loaded.snapshot.world.phase,hasActiveBattle:false,
    featText:loaded.snapshot.featText,party:loaded.snapshot.party} as const;
}

function selected(cleave=true,battleBase=base()) {
  const result=projectClassFeatBattle(grant,staged({cleave}),battleBase);assert(result);
  return result;
}
function pending(cleave=true,battleBase=base()) {
  const result=projectClassFeatBattle(grant,staged({pick:'pending',cleave}),battleBase);assert(result);
  return result;
}
function use(state:BattleState,command:Command,catalog:ContentCatalog,log:Command[]=[]){
  const result=dispatch(state,command,catalog);assert(result.ok,JSON.stringify(result));
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  log.push(command);
  return result;
}
function until(state:BattleState,actor:number,catalog:ContentCatalog,log:Command[]=[]){
  for(let i=0;i<=state.units.length;i++) {
    const unitId=state.initiative[state.activeIndex];
    if(unitId===actor)return state;
    state=use(state,{type:'endTurn',unitId},catalog,log).state;
  }
  throw Error('Expected active unit');
}
function begin(catalog:ContentCatalog){
  const created=createBattle(mapId,19,catalog);assert(created.ok);
  const log:Command[]=[];
  return {initial:created.state,fighter:until(created.state,1,catalog,log),log};
}
function matchingRng(test:(first:number,second:number)=>boolean) {
  for(let seed=1;seed<1000;seed++) {
    const rng=seedRng(seed),first=rollDie(rng,20),second=rollDie(first.rng,20);
    if(test(first.value,second.value))return rng;
  }
  throw Error('Expected d20 result');
}

it('only issues the exact selected L8 passive, not a spell or button',()=>{
  const battleBase=base(), saved=staged(), unpicked=staged({pick:'pending'});
  const noPick=projectClassFeatBattle(grant,unpicked,battleBase), tripPick=projectClassFeatBattle(grant,staged({pick:'trip'}),battleBase);
  assert(noPick && tripPick);
  expect(ownsWeaponSpecializationCatalog(noPick.catalog)).toBe(false);
  expect(ownsWeaponSpecializationCatalog(tripPick.catalog)).toBe(false);
  expect(admitClassFeatCombatOption(grant,unpicked.context,battleBase,'fighter',WEAPON_SPECIALIZATION.id)).toBe('inactive');
  for (const admission of [null,{...grant,mode:'short-run' as const},{...grant,runId:'other'},{...grant,revision:4},{...grant,checkpoint:'other'}])
    expect(projectClassFeatBattle(admission,saved,battleBase)).toBeNull();
  for (const source of [{...saved,phase:'reward' as const},{...saved,hasActiveBattle:true}])
    expect(projectClassFeatBattle(grant,source,battleBase)).toBeNull();
  const collision={...battleBase,classFeatWeaponSpecialization:WEAPON_SPECIALIZATION};
  expect(projectClassFeatBattle(grant,saved,collision)).toBeNull();
  expect(createBattle(mapId,19,collision)).toEqual({ok:false,reason:'invalidState'});
  const missing={...battleBase,abilities:{...battleBase.abilities}};
  delete missing.abilities[guard.abilityId];
  expect(projectClassFeatBattle(grant,saved,missing)).toBeNull();

  const {catalog,party}=selected(true,battleBase), {initial,fighter,log}=begin(catalog);
  expect(ownsWeaponSpecializationCatalog(catalog)).toBe(true);
  expect(ownsCleaveCatalog(catalog)).toBe(true);
  expect(party[0].learned).toEqual(['ability:basic_attack','ability:guarded_strike','ability:power_attack','ability:taunt']);
  expect(catalog.abilities['ability:weapon_specialization']).toBeUndefined();
  expect(dispatch(fighter,{...basic,abilityId:'ability:weapon_specialization'},catalog)).toEqual({ok:false,reason:'unknownAbility'});
  expect(Object.isFrozen(catalog.maps[mapId].cells[0])).toBe(true);
  expect(Object.isFrozen(battleBase.maps[mapId].cells[0])).toBe(false);
  const copy=Object.freeze({...catalog});
  expect(contentVersion(copy)).toBe(contentVersion(catalog));
  expect(readBattleState(initial,copy).ok).toBe(false);
  const other={...grant,checkpoint:'other-valid-checkpoint'};
  const changed=projectClassFeatBattle(other,{...saved,checkpoint:other.checkpoint},battleBase);assert(changed);
  expect(readBattleState(initial,changed.catalog).ok).toBe(false);
  const accepted=use(fighter,power,catalog,log);
  const replay=replayCommandSequence(initial,log,catalog);assert(replay.ok);
  expect(replay.state).toEqual(accepted.state);
  expect(replay.events.slice(-accepted.events.length)).toEqual(accepted.events);
  expect(replayCommandSequence(initial,log,copy).ok).toBe(false);
});

it.each([basic,guard,power] as const)('adds +2 damage, not accuracy or a draw, to $abilityId',command=>{
  const scoped=selected().catalog, normal=pending().catalog;
  expect(scoped.heroes.fighter.stats).toEqual(normal.heroes.fighter.stats);
  const learned=begin(scoped).fighter, unpicked=begin(normal).fighter;
  const p=previewAttack(learned,command,scoped), ref=previewAttack(unpicked,command,normal);assert(p.ok&&ref.ok);
  expect({bonus:p.bonus,armorClass:p.armorClass,bonusBreakdown:p.bonusBreakdown}).toEqual({bonus:ref.bonus,armorClass:ref.armorClass,bonusBreakdown:ref.bonusBreakdown});
  expect([p.damage,p.criticalDamage]).toEqual([ref.damage+2,ref.criticalDamage+4]);
  expect(p.weaponSpecializationBonus).toBe(2);
  expect(previewText(p)).toContain('Includes Weapon Specialization: +2 damage on hit before critical and physical modifiers');
  expect(ref).not.toHaveProperty('weaponSpecializationBonus');
  expect(previewText(ref)).not.toContain('Weapon Specialization');
  for (const [face,expected] of [[1,0],[18,p.damage],[20,p.criticalDamage]]) {
    const rng=matchingRng(first=>first===face), before={...learned,rng};
    const result=use(before,command,scoped);
    expect(result.state.rng).toEqual(rollDie(rng,20).rng);
    expect(result.events.filter(event=>event.type==='damaged')).toEqual(expected?[{type:'damaged',unitId:4,damage:expected,hp:50-expected}]:[]);
    expect(unit(result.state,1)).toMatchObject({hasActed:true,hasMoved:false});
    if (command.abilityId===guard.abilityId) expect(unit(result.state,1).guarded).toBe(true);
  }
});

it('shows the qualified on-hit bonus through both targeting paths without an extra action',()=>{
  const scoped=selected().catalog, unpicked=pending().catalog;
  for (const catalog of [scoped,unpicked]) {
    const {fighter}=begin(catalog);
    const session=new BattleSession(catalog,fighter,fighter.seed);
    const selection=new BattleSelection(session), target=unit(fighter,4).cell;
    const bonus='Includes Weapon Specialization: +2 damage on hit';
    const radial=selection.slices(target).find(slice=>slice.id==='attack'); assert(radial && !radial.disabled);
    selection.setAction('basic');
    selection.selectCell(target);
    expect(session.pending).toEqual(basic);
    for (const text of [radial.detail,selection.message]) {
      if(catalog===scoped) expect(text).toContain(bonus);
      else expect(text).not.toContain('Weapon Specialization');
    }
    expect(session.events).toEqual([]);
    expect(session.state).toEqual(fighter);
  }
});

it('uses typed physical responses where present without reclassifying existing sword damage',()=>{
  const battleBase=base(true), buffed=selected(false,battleBase).catalog, regular=pending(false,battleBase).catalog;
  const before=begin(buffed).fighter, legacy=begin(regular).fighter;
  const p=previewAttack(before,guard,buffed), ref=previewAttack(legacy,guard,regular);assert(p.ok&&ref.ok);
  expect([p.damage,p.criticalDamage,p.physical]).toEqual([ref.damage+1,ref.criticalDamage+2,{type:'piercing',response:'resistant'}]);
  expect(previewText(p)).toContain('Includes Weapon Specialization: +2 damage on hit before critical and physical modifiers');
  const result=use({...before,rng:matchingRng(natural=>natural===20)},guard,buffed);
  expect(result.events).toContainEqual({type:'damaged',unitId:4,damage:p.criticalDamage,hp:50-p.criticalDamage,physical:p.physical});
  expect(previewAttack(before,power,buffed)).not.toHaveProperty('physical');
});

it('adds the same weapon bonus to an already selected Cleave follow-up without another roll or action',()=>{
  const buffed=selected().catalog, regular=pending().catalog;
  const rng=matchingRng((a,b)=>a>=18&&b>=18);
  const ready=(catalog:ContentCatalog)=>{
    const before=begin(catalog).fighter;
    return {...before,rng,units:before.units.map(u=>u.id===4?{...u,hp:1}:u)};
  };
  const result=use(ready(buffed),power,buffed), baseline=use(ready(regular),power,regular);
  const attacks=result.events.filter(event=>event.type==='attackRolled');
  expect(attacks.map(event=>event.targetId)).toEqual([4,5]);
  expect(attacks).toEqual(baseline.events.filter(event=>event.type==='attackRolled'));
  expect(result.events.filter(event=>event.type==='abilityUsed')).toHaveLength(1);
  expect(result.state.rng).toEqual(baseline.state.rng);
  expect(unit(result.state,5).hp).toBe(unit(baseline.state,5).hp-(attacks[1].natural===20?4:2));
  expect(unit(result.state,6)).toEqual(unit(baseline.state,6));
  const noCleave=selected(false).catalog;
  expect(use(ready(noCleave),power,noCleave).events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
});

it('does not boost the identical basic action from other units or a similarly named strike',()=>{
  const scoped=selected(false).catalog, regular=pending(false).catalog;
  for (const [unitId,target] of [[2,4],[3,4],[4,2]] as const) {
    const command={...basic,unitId,target:{unitId:target}};
    const a=previewAttack(until(begin(scoped).initial,unitId,scoped),command,scoped);
    const b=previewAttack(until(begin(regular).initial,unitId,regular),command,regular);
    expect(a.ok).toBe(true);expect(a).toEqual(b);
  }
  const state=begin(scoped).fighter, alias='ability:iron_sword';
  expect(weaponSpecializationDamage(scoped,unit(state,1),alias,{...authored.abilities[basic.abilityId],id:alias})).toBe(0);
  expect(weaponSpecializationDamage(scoped,unit(state,1),basic.abilityId,{...scoped.abilities[basic.abilityId]})).toBe(0);
  expect(use(state,{...basic,abilityId:'ability:taunt'},scoped).events.some(event=>event.type==='damaged')).toBe(false);
  const bash={...basic,abilityId:DRIVING_BASH.id,target:{unitId:6}};
  expect(previewText(previewAbility(state,bash,scoped))).not.toContain('Weapon Specialization');
  const rng=matchingRng((a,b)=>a>=18&&b<=8);
  const result=use({...state,rng},bash,scoped);
  expect(result.events.some(event=>event.type==='damaged')).toBe(false);
});
