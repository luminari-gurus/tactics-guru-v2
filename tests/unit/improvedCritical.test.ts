import { assert, expect, it } from 'vitest';
import { shieldBash } from '../../src/content/abilities';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticImprovedCriticalBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { CLEAVE_CANDIDATE } from '../../src/domain/cleave';
import { previewAttack, previewMagicMissile } from '../../src/domain/combat';
import { DRIVING_BASH, DRIVING_BASH_CANDIDATE } from '../../src/domain/drivingBash';
import { HASTE, HASTE_CANDIDATE } from '../../src/domain/haste';
import { IMPROVED_CRITICAL, improvedCriticalThreatMin, ownsImprovedCriticalCatalog } from '../../src/domain/improvedCritical';
import { POWER_ATTACK } from '../../src/domain/powerAttack';
import { rollDie, seedRng } from '../../src/domain/rng';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { WEAPON_SPECIALIZATION } from '../../src/domain/weaponSpecialization';
import { previewText } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'fighter-crit-witness',revision:1} as const;
const admission={...scope,checkpoint:'fighter-crit-resting'};
const mapId='map:forest_ruins';
const basic={type:'useAbility',unitId:1,abilityId:'ability:basic_attack',target:{unitId:4}} as const;
const guard={...basic,abilityId:'ability:guarded_strike'} as const;
const power={...basic,abilityId:POWER_ATTACK.id} as const;
const unit=(state:BattleState,id:number)=>state.units.find(row=>row.id===id)!;
const spawns:MapRecord['spawns']=[
  {id:1,side:'heroes',unitId:'fighter',x:3,y:3},{id:2,side:'heroes',unitId:'ranger',x:6,y:3},
  {id:3,side:'heroes',unitId:'mage',x:2,y:3},{id:4,side:'enemies',unitId:'goblin_grunt',x:4,y:3},
  {id:5,side:'enemies',unitId:'goblin_grunt',x:3,y:2},
];
const authored=runContext.catalog, map=authored.maps[mapId];
function base(armorClass=12):ContentCatalog {
  return {...authored,maps:{...authored.maps,[mapId]:{...map,spawns,cells:map.cells.map(tile=>({...tile,
    terrainId:'grass' as const,elevation:0}))}},enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,
    stats:{...authored.enemies.goblin_grunt.stats,maxHp:100,armorClass}}}};
}
type Picks={choice?:'critical'|'spring'|'pending';cleave?:boolean;haste?:boolean;specialized?:boolean};
function saved({choice='critical',cleave=true,haste=false,specialized=true}:Picks={}) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='fighter'?1800:heroId==='mage' && haste?840:0,hp:8}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const feats=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='fighter'?[
    {earnedTier:2,candidateId:'class-feat:fighter:taunt'},
    {earnedTier:4,candidateId:'class-feat:fighter:power-attack'},
    {earnedTier:6,candidateId:cleave?CLEAVE_CANDIDATE:DRIVING_BASH_CANDIDATE},
    {earnedTier:8,candidateId:specialized?WEAPON_SPECIALIZATION.id:'class-feat:fighter:tripping-strike'},
    ...(choice==='pending'?[]:[{earnedTier:10 as const,candidateId:choice==='critical'?IMPROVED_CRITICAL.id:'class-feat:fighter:spring-attack'}]),
  ]:heroId==='mage' && haste?[
    {earnedTier:2,candidateId:'class-feat:mage:shield'},{earnedTier:4,candidateId:'class-feat:mage:false-life'},
    {earnedTier:6,candidateId:HASTE_CANDIDATE},
  ]:[]})),context);assert(feats.ok);
  return {context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:feats.text,party} as const;
}
function use(state:BattleState,cmd:Command,catalog:ContentCatalog) {
  const result=dispatch(state,cmd,catalog);assert(result.ok);
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  return result;
}
function nextTo(state:BattleState,actor:number,catalog:ContentCatalog,log:Command[] = []) {
  for(let i=0;i<state.units.length;i++){
    const unitId=state.initiative[state.activeIndex];
    if(unitId===actor)return state;
    const wait={type:'endTurn',unitId} as const;
    state=use(state,wait,catalog).state; log.push(wait);
  }
  throw Error('No actor');
}
function rngFor(first:number,second?:number) {
  for(let i=1;i<2000;i++){
    const rng=seedRng(i), roll=rollDie(rng,20);
    if(roll.value===first && (second===undefined || rollDie(roll.rng,20).value===second))return rng;
  }
  throw Error('Could not match seeded raw dice');
}
function fixture(picks:Picks={},ac=12) {
  const projection=projectSyntheticImprovedCriticalBattle(admission,saved(picks),base(ac));assert(projection);
  const {catalog}=projection;
  const initial=createBattle(mapId,19,catalog);assert(initial.ok);
  return {catalog,projection,initial:initial.state};
}

it('issues a passive for only the exact selected Fighter L10 witness, never the ordinary pair',()=>{
  const source=saved(), pending=saved({choice:'pending'}), unscoped=base();
  expect(projectClassFeatBattle(admission,source,unscoped)).toBeNull();
  expect(admitClassFeatCombatOption(admission,pending.context,unscoped,'fighter',IMPROVED_CRITICAL.id,pending.featText)).not.toBe('admitted');
  expect(projectSyntheticImprovedCriticalBattle(admission,pending,unscoped)).toBeNull();
  expect(projectSyntheticImprovedCriticalBattle(admission,saved({choice:'spring'}),unscoped)).toBeNull();
  expect(projectSyntheticImprovedCriticalBattle({...admission,checkpoint:'wrong'},source,unscoped)).toBeNull();
  expect(projectSyntheticImprovedCriticalBattle({...admission,revision:0},source,unscoped)).toBeNull();
  expect(projectSyntheticImprovedCriticalBattle(admission,{...source,hasActiveBattle:true},unscoped)).toBeNull();
  expect(projectSyntheticImprovedCriticalBattle({...admission,mode:'short-run'},
    {...source,context:{...source.context,mode:'short-run'}},unscoped)).toBeNull();
  const baseline=projectClassFeatBattle(admission,pending,unscoped);assert(baseline);
  expect(ownsImprovedCriticalCatalog(baseline.catalog)).toBe(false);
  const ordinary=createBattle(mapId,19,baseline.catalog);assert(ordinary.ok);
  const ready={...nextTo(ordinary.state,1,baseline.catalog),rng:rngFor(19)};
  const unlearned=previewAttack(ready,basic,baseline.catalog);assert(unlearned.ok);
  expect(unlearned).not.toHaveProperty('criticalThreatMin');
  expect(previewText(unlearned)).not.toContain('Improved Critical');
  expect(use(ready,basic,baseline.catalog).events.find(event=>event.type==='attackRolled'))
    .toMatchObject({natural:19,result:'hit'});
  const {catalog,projection,initial}=fixture();
  expect(ownsImprovedCriticalCatalog(catalog)).toBe(true);
  expect(Object.keys(catalog.abilities)).not.toContain('ability:improved_critical');
  expect(projection.party[0].learned).not.toContain(IMPROVED_CRITICAL.id);
  expect(readBattleState(initial,{...catalog})).toEqual({ok:false,reason:'invalidState'});
  const duplicate={...unscoped,maps:{...unscoped.maps,[mapId]:{...unscoped.maps[mapId],spawns:[
    ...spawns,{id:6,side:'heroes',unitId:'fighter',x:1,y:1} as const,
  ]}}};
  const duplicateView=projectSyntheticImprovedCriticalBattle(admission,source,duplicate);assert(duplicateView);
  expect(createBattle(mapId,19,duplicateView.catalog)).toEqual({ok:false,reason:'invalidState'});
});

it('uses a single die and the same critical packet, with equality hitting and high AC still rejecting 19',()=>{
  const {initial,catalog}=fixture();
  const sample=previewAttack(nextTo(initial,1,catalog),basic,catalog);assert(sample.ok);
  for(const [natural,offset,expected] of [[19,0,'critical'],[19,1,'miss'],[20,100,'critical'],[18,-1,'hit'],[1,-22,'miss']] as const){
    const {initial,catalog}=fixture({},Math.max(1,natural+sample.bonus+offset));
    const ready={...nextTo(initial,1,catalog),rng:rngFor(natural)};
    const preview=previewAttack(ready,basic,catalog);assert(preview.ok);
    expect(preview).toMatchObject({criticalThreatMin:19,weaponSpecializationBonus:2});
    if(natural===19)expect(preview.armorClass).toBe(natural+preview.bonus+offset);
    const result=use(ready,basic,catalog);
    expect(result.events.find(event=>event.type==='attackRolled')).toMatchObject({natural,result:expected});
    expect(unit(result.state,4).hp).toBe(100-(expected==='critical'?preview.criticalDamage:expected==='hit'?preview.damage:0));
    expect(result.state.rng).toEqual(rollDie(ready.rng,20).rng);
    expect(replayCommandSequence(ready,[basic],catalog)).toMatchObject({ok:true,state:result.state,events:result.events});
  }
});

it('qualifies only true sword profiles and keeps Weapon Specialization damage separate',()=>{
  const {initial,catalog}=fixture({cleave:false}), ready=nextTo(initial,1,catalog);
  for(const strike of [basic,guard,power]) {
    const forecast=previewAttack(ready,strike,catalog);assert(forecast.ok);
    expect(forecast).toMatchObject({criticalThreatMin:19,weaponSpecializationBonus:2});
    expect(previewText(forecast)).toContain('Improved Critical: 19–20 (19 must hit)');
    expect(previewText(forecast)).toContain('Weapon Specialization: +2');
  }
  expect(improvedCriticalThreatMin(catalog,unit(ready,1),DRIVING_BASH.id,DRIVING_BASH)).toBeUndefined();
  expect(improvedCriticalThreatMin(catalog,unit(ready,1),shieldBash.id,catalog.abilities[shieldBash.id])).toBeUndefined();
  const ranger=nextTo(initial,2,catalog), ranged={...basic,unitId:2,abilityId:'ability:high_shot'} as const;
  const rangedPreview=previewAttack(ranger,ranged,catalog);assert(rangedPreview.ok);
  expect(rangedPreview).not.toHaveProperty('criticalThreatMin');
  expect(previewText(rangedPreview)).not.toContain('Improved Critical');
  expect(use({...ranger,rng:rngFor(19)},ranged,catalog).events.find(event=>event.type==='attackRolled'))
    .toMatchObject({natural:19,result:'hit'});
  const mage=nextTo(initial,3,catalog), missile={...basic,unitId:3,abilityId:'ability:magic_missile'} as const;
  const spell=previewMagicMissile(mage,missile,catalog);assert(spell.ok);
  expect(spell).not.toHaveProperty('criticalThreatMin');
  expect(previewText(spell)).not.toContain('Improved Critical');
  expect(improvedCriticalThreatMin(catalog,unit(mage,3),basic.abilityId,catalog.abilities[basic.abilityId])).toBeUndefined();
  const plain=fixture({specialized:false});
  const without=previewAttack(nextTo(plain.initial,1,plain.catalog),basic,plain.catalog), withBonus=previewAttack(ready,basic,catalog);
  assert(without.ok && withBonus.ok);
  expect(withBonus.damage-without.damage).toBe(2);
  expect(withBonus.criticalDamage-without.criticalDamage).toBe(4);
  expect(without.criticalThreatMin).toBe(withBonus.criticalThreatMin);
  expect(previewText(without)).toContain('Improved Critical: 19–20');
  expect(previewText(without)).not.toContain('Weapon Specialization');
});

it('applies to a Cleave sword follow-up without adding a draw, and to the explicit Haste sword strike',()=>{
  const rolled=fixture();
  let ready=nextTo(rolled.initial,1,rolled.catalog);
  ready={...ready,rng:rngFor(19,19),units:ready.units.map(target=>target.id===4?{...target,hp:1}:target)};
  const cleave=use(ready,basic,rolled.catalog);
  expect(cleave.events.filter(event=>event.type==='attackRolled')).toMatchObject([
    {natural:19,targetId:4,result:'critical'},{natural:19,targetId:5,result:'critical'},
  ]);
  expect(cleave.state.rng).toEqual(rollDie(rollDie(ready.rng,20).rng,20).rng);

  const hasted=fixture({haste:true});
  const mage=nextTo(hasted.initial,3,hasted.catalog);
  const buff=use(mage,{type:'useAbility',unitId:3,abilityId:HASTE.id,target:{unitId:1}},hasted.catalog).state;
  const fighter=nextTo(buff,1,hasted.catalog);
  const rolledFighter={...fighter,rng:rngFor(18,19)};
  const first=use(rolledFighter,basic,hasted.catalog);
  expect(unit(first.state,1)).toMatchObject({haste:'strikeReady',hasActed:true,hasMoved:false});
  const strike={...basic,hasteStrike:true,target:{unitId:5}} as const;
  const second=use(first.state,strike,hasted.catalog);
  expect(second.events.filter(event=>event.type==='attackRolled')).toMatchObject([{natural:19,result:'critical',targetId:5}]);
  expect(unit(second.state,1).hasMoved).toBe(true);
  expect(replayCommandSequence(rolledFighter,[basic,strike],hasted.catalog))
    .toMatchObject({ok:true,state:second.state,events:[...first.events,...second.events]});
});
