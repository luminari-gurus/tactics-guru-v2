import { assert, expect, it } from 'vitest';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { CLEAVE, CLEAVE_CANDIDATE, ownsCleaveCatalog } from '../../src/domain/cleave';
import { previewAttack } from '../../src/domain/combat';
import { D20_SIDES, RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { rollDie } from '../../src/domain/rng';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { BattleLog } from '../../src/ui/battleLog';
import { displayName, eventText } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'cleave-mechanics'} as const;
const mapId='map:forest_ruins';
const authored=runContext.catalog;
const map=authored.maps[mapId];
const grantScope={...scope,revision:5,checkpoint:'reviewed-cleave-fixture'};
const basic='ability:basic_attack', guard='ability:guarded_strike', power='ability:power_attack';
const fighterStrike=(abilityId:typeof basic|typeof guard|typeof power,targetId=4)=>
  ({type:'useAbility',unitId:1,abilityId,target:{unitId:targetId}} as const);

function fixtureCatalog({far=false,terminal=false,sturdy=false} = {}) {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:3,y:3},
    {id:2,side:'heroes',unitId:'ranger',x:5,y:3},
    {id:3,side:'heroes',unitId:'mage',x:1,y:3},
    {id:4,side:'enemies',unitId:'goblin_grunt',x:3,y:4},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:far?3:4,y:far?5:3},
    ...(!far && !terminal ? [{id:6,side:'enemies',unitId:'goblin_grunt',x:2,y:3} as const] : []),
  ];
  return { ...authored, maps:{...authored.maps,[mapId]:{...map,spawns,
    cells:map.cells.map(cell=>({...cell,terrainId:'grass' as const,elevation:cell.x===4&&cell.y===3?1:0})),
  }}, enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,
    stats:{...authored.enemies.goblin_grunt.stats,maxHp:sturdy?80:1}}},
  } satisfies ContentCatalog;
}

function tagged({picked=true,mark=false,priorPower=true}={}) {
  const fresh=freshLocalDungeonFeatSnapshot(scope.runId,34);
  const party=fresh.party.map(hero=>({...hero,xp:hero.heroId==='fighter'?840:hero.heroId==='ranger'&&mark?60:0}));
  const context={...scope,revision:grantScope.revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,
    picks:heroId==='fighter' ? [
      {earnedTier:2,candidateId:'class-feat:fighter:second-wind'},
      {earnedTier:4,candidateId:priorPower?'class-feat:fighter:power-attack':'class-feat:fighter:total-defense'},
      ...(picked?[{earnedTier:6,candidateId:CLEAVE_CANDIDATE}]:[]),
    ] : heroId==='ranger'&&mark?[{earnedTier:2,candidateId:'class-feat:ranger:mark-target'}]:[],
  }));
  const feats=encodeClassFeatSave(ledgers,context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision:context.revision},featText:feats.text},scope);
  assert(text);
  const loaded=decodeLocalDungeonFeatSnapshot(text,scope);assert(loaded);
  return {checkpoint:grantScope.checkpoint,context,phase:loaded.snapshot.world.phase,hasActiveBattle:false,
    featText:loaded.snapshot.featText,party:loaded.snapshot.party} as const;
}
function use(state:BattleState,command:Command,catalog:ContentCatalog,log:Command[] = []) {
  const result=dispatch(state,command,catalog);assert(result.ok);
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  log.push(command);
  return result;
}
function until(state:BattleState,unitId:number,catalog:ContentCatalog,log:Command[] = []) {
  for (let i=0;i<=state.units.length;i++) {
    const active=state.initiative[state.activeIndex];
    if (active===unitId) return state;
    state=use(state,{type:'endTurn',unitId:active},catalog,log).state;
  }
  throw Error('No living turn for requested actor');
}
function seeded(catalog:ContentCatalog, want:(first:number,second:number)=>boolean) {
  for(let seed=1;seed<=200;seed++) {
    const created=createBattle(mapId,seed,catalog);assert(created.ok);
    const first=rollDie(created.state.rng,D20_SIDES), second=rollDie(first.rng,D20_SIDES);
    if(want(first.value,second.value)) return {initial:created.state,first,second};
  }
  throw Error('No deterministic seed for requested strike evidence');
}
const twoGood=(a:number,b:number)=>a>=16&&b>=16;

it('requires exact tagged selection and an independently issued local Cleave catalog',()=>{
  const source=tagged(), base=fixtureCatalog();
  expect(admitClassFeatCombatOption(grantScope,source.context,base,'fighter',CLEAVE_CANDIDATE,source.featText)).toBe('inactive');
  for(const gate of [null,{...grantScope,checkpoint:'other'},{...grantScope,revision:4},{...grantScope,runId:'other'}])
    expect(projectClassFeatBattle(gate,source,base)).toBeNull();
  expect(projectClassFeatBattle(grantScope,{...source,phase:'reward'},base)).toBeNull();
  expect(projectClassFeatBattle(grantScope,{...source,hasActiveBattle:true},base)).toBeNull();
  expect(projectClassFeatBattle(grantScope,{...source,context:{...source.context,mode:'short-run'}},base)).toBeNull();
  expect(projectClassFeatBattle(grantScope,source,{...base,classFeatCleave:CLEAVE} as ContentCatalog)).toBeNull();

  const selected=projectClassFeatBattle(grantScope,source,base);assert(selected);
  const noPick=projectClassFeatBattle(grantScope,tagged({picked:false}),base);assert(noPick);
  expect(ownsCleaveCatalog(selected.catalog)).toBe(true);
  expect(ownsCleaveCatalog(noPick.catalog)).toBe(false);
  expect(selected.party[0].learned).toEqual(noPick.party[0].learned); // Passive; no new command.
  expect(contentVersion(selected.catalog)).not.toBe(contentVersion(noPick.catalog));
  const issued=seeded(selected.catalog,twoGood), copied={...selected.catalog};
  expect(contentVersion(copied)).toBe(contentVersion(selected.catalog));
  expect(readBattleState(issued.initial,copied).ok).toBe(false);
  expect(readBattleState(issued.initial,noPick.catalog).ok).toBe(false);

  const pending=seeded(noPick.catalog,twoGood);
  const ordinary=use(until(pending.initial,1,noPick.catalog),fighterStrike(basic),noPick.catalog);
  expect(ordinary.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
  expect(ordinary.state.rng).toEqual(pending.first.rng);
});

it.each([basic,guard,power] as const)('uses the same %s mechanics against only the lowest-ID reachable second foe',ability=>{
  const source=tagged(), view=projectClassFeatBattle(grantScope,source,fixtureCatalog());assert(view);
  const {catalog}=view, {initial,first,second}=seeded(catalog,twoGood), log:Command[]=[];
  const start=until(initial,1,catalog,log);
  const original=previewAttack(start,fighterStrike(ability),catalog);
  const other=previewAttack(start,fighterStrike(ability,5),catalog);
  assert(original.ok&&other.ok);
  expect(other.bonus).toBeLessThan(original.bonus); // Its height, not the first target's.
  const accepted=use(start,fighterStrike(ability),catalog,log);
  expect(accepted.events.filter(event=>event.type==='attackRolled')).toMatchObject([
    {unitId:1,targetId:4,natural:first.value,bonus:original.bonus,armorClass:original.armorClass},
    {unitId:1,targetId:5,natural:second.value,bonus:other.bonus,armorClass:other.armorClass},
  ]);
  expect(accepted.events.filter(event=>event.type==='abilityUsed')).toHaveLength(1);
  expect(accepted.events.filter(event=>event.type==='defeated')).toEqual([{type:'defeated',unitId:4},{type:'defeated',unitId:5}]);
  expect(accepted.events.filter(event=>event.type==='guarded')).toHaveLength(ability===guard?1:0);
  expect(accepted.state.units.map(unit=>unit.cell)).toEqual(start.units.map(unit=>unit.cell));
  expect(accepted.state.units.find(unit=>unit.id===6)?.hp).toBe(1);
  expect(accepted.state.units.find(unit=>unit.id===1)).toMatchObject({hasMoved:false,hasActed:true});
  expect(accepted.state.outcome).toBe('ongoing');
  expect(accepted.state.commandCount).toBe(start.commandCount+1);
  expect(accepted.state.rng).toEqual(second.rng);
  expect(dispatch(accepted.state,fighterStrike(ability,6),catalog)).toEqual({ok:false,reason:'alreadyActed'});
  const replay=replayCommandSequence(initial,log,catalog);assert(replay.ok);
  expect(replay.state).toEqual(accepted.state);
  expect(replay.events.slice(-accepted.events.length)).toEqual(accepted.events);
});

it.each([[16,'Hit'],[20,'Critical'],[1,'Miss']] as const)('shows the Cleave roll of %s (%s) on its own target in event order',(face,label)=>{
  const view=projectClassFeatBattle(grantScope,tagged(),fixtureCatalog());assert(view);
  const {catalog}=view, {initial}=seeded(catalog,(a,b)=>a>=12 && a<20 && b===face);
  const before=until(initial,1,catalog);
  const result=use(before,fighterStrike(basic),catalog);
  const log=new BattleLog(before,false,displayName,eventText);
  log.append(before,result.events);
  const rolls=log.snapshot().entries.filter(entry=>entry.type==='attackRolled');
  expect(rolls[0].text).not.toContain('Cleave');
  expect(rolls[1].text).toContain(`Cleave · Fighter #1: ${label.toLowerCase()}`);
  expect(rolls[1].text).toContain('Goblin Grunt #5');
  const damage=result.events.filter(event=>event.type==='damaged');
  const snapshot=structuredClone(result.events);
  expect(abilityPresentation(result.events,catalog).feedback).toEqual([
    {unitId:4,kind:'result',text:`Hit · −${damage[0].damage}`},
    {unitId:4,kind:'defeat',text:'Defeated'},
    {unitId:5,kind:'result',text:`Cleave · ${label}${face===1?'':` · −${damage[1].damage}`}`},
    ...(face===1?[]:[{unitId:5,kind:'defeat',text:'Defeated'}]),
  ]);
  expect(result.events).toEqual(snapshot);
});

it('keeps absorbed damage on the Cleave target without a duplicate result',()=>{
  const view=projectClassFeatBattle(grantScope,tagged(),fixtureCatalog());assert(view);
  const {catalog}=view, {initial}=seeded(catalog,(a,b)=>a>=12 && b===16);
  const {events}=use(until(initial,1,catalog),fighterStrike(basic),catalog);
  // Enemy units do not learn False Life. Model the accepted presentation packets only.
  const roll=events.find(event=>event.type==='attackRolled' && event.targetId===5);assert(roll?.type==='attackRolled');
  const prefix=events.slice(0,events.indexOf(roll)+1);
  expect(abilityPresentation([...prefix,
    {type:'temporaryHpAbsorbed',unitId:5,amount:2,remaining:0},
    {type:'damaged',unitId:5,damage:3,hp:8}],catalog).feedback.filter(item=>item.unitId===5))
    .toEqual([{unitId:5,kind:'result',text:'Cleave · Hit · −3 · 2 absorbed (False Life)'}]);
});

it('does not draw a follow-up on a miss, nonlethal attack, unreachable foe, or another hero’s kill',()=>{
  for(const [base,filter] of [
    [fixtureCatalog(),(a:number)=>a===1],
    [fixtureCatalog({sturdy:true}),twoGood],
    [fixtureCatalog({far:true}),twoGood],
  ] as const) {
    const view=projectClassFeatBattle(grantScope,tagged(),base);assert(view);
    const {initial,first}=seeded(view.catalog,filter);
    const result=use(until(initial,1,view.catalog),fighterStrike(basic),view.catalog);
    expect(result.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
    expect(result.state.rng).toEqual(first.rng);
  }
  const view=projectClassFeatBattle(grantScope,tagged(),fixtureCatalog());assert(view);
  const {initial}=seeded(view.catalog,twoGood);
  const missile={type:'useAbility',unitId:3,abilityId:'ability:magic_missile',target:{unitId:6}} as const;
  const result=use(until(initial,3,view.catalog),missile,view.catalog);
  expect(result.events.filter(event=>event.type==='defeated')).toEqual([{type:'defeated',unitId:6}]);
  expect(result.events.filter(event=>event.type==='attackRolled')).toHaveLength(0);
});

it('uses the second target’s own Mark on a miss, without retrying a third target',()=>{
  const base=fixtureCatalog();
  // Move the Ranger one more step from target #5, then apply the real Mark.
  const descriptor=base.maps[mapId];
  const stage={...base,maps:{...base.maps,[mapId]:{...descriptor,
    spawns:descriptor.spawns.map(spawn=>spawn.id===2?{...spawn,x:6}:spawn),
  }}};
  const view=projectClassFeatBattle(grantScope,tagged({mark:true}),stage);assert(view);
  const {catalog}=view, {initial,second}=seeded(catalog,(a,b)=>a>=16&&b===1);
  const ranger=until(initial,2,catalog);
  const marked=use(ranger,{type:'useAbility',unitId:2,abilityId:'ability:mark_target',target:{unitId:5}},catalog).state;
  const ready=until(marked,1,catalog);
  const primary=previewAttack(ready,fighterStrike(basic),catalog), secondary=previewAttack(ready,fighterStrike(basic,5),catalog);
  assert(primary.ok&&secondary.ok);
  expect(primary.markBonus).toBeUndefined();
  expect(secondary.markBonus).toBe(2);
  const result=use(ready,fighterStrike(basic),catalog);
  expect(result.events.filter(event=>event.type==='attackRolled')).toMatchObject([{targetId:4},{targetId:5,result:'miss'}]);
  expect(result.events.filter(event=>event.type==='markConsumed')).toEqual([{type:'markConsumed',unitId:5,sourceId:2}]);
  expect(result.state.units.find(unit=>unit.id===5)).not.toHaveProperty('markedBy');
  expect(result.state.units.find(unit=>unit.id===6)?.hp).toBe(1);
  expect(result.state.rng).toEqual(second.rng);
});

it('settles terminal victory after the extra kill and refuses exhaustion without partial damage',()=>{
  const view=projectClassFeatBattle(grantScope,tagged({priorPower:false}),fixtureCatalog({terminal:true}));assert(view);
  const {catalog}=view, {initial}=seeded(catalog,twoGood), ready=until(initial,1,catalog);
  expect(catalog.abilities[power]).toBeUndefined();
  const result=use(ready,fighterStrike(basic),catalog);
  expect(result.state.outcome).toBe('playerWin');
  expect(result.events.at(-1)).toEqual({type:'battleEnded',outcome:'playerWin'});
  const cursor=RULE_BOUNDS.cursor.max-1, counter=(cursor % UINT32_RANGE + RNG_WARMUP_DRAWS + 1) % UINT32_RANGE;
  // A natural 20 from the last remaining raw draw leaves no second d20.
  const exhausted={...ready,rng:{words:[19-counter,0,0,counter] as const,cursor}};
  const unchanged=structuredClone(exhausted);
  expect(rollDie(exhausted.rng,D20_SIDES).value).toBe(20);
  expect(dispatch(exhausted,fighterStrike(basic),catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(exhausted).toEqual(unchanged);
});

it('expires the felled shaman’s Weaken before calculating the follow-up',()=>{
  const base=fixtureCatalog(), descriptor=base.maps[mapId];
  const stage={...base,maps:{...base.maps,[mapId]:{...descriptor,
    spawns:descriptor.spawns.map(spawn=>spawn.side==='enemies'&&spawn.id===4?{...spawn,unitId:'goblin_shaman' as const}:spawn),
  }},enemies:{...base.enemies,goblin_shaman:{...base.enemies.goblin_shaman,
    stats:{...base.enemies.goblin_shaman.stats,maxHp:1},
  }}};
  const view=projectClassFeatBattle(grantScope,tagged(),stage);assert(view);
  const {catalog}=view, {initial}=seeded(catalog,twoGood);
  const ready=until(initial,1,catalog);
  const weakened={...ready,units:ready.units.map(unit=>unit.id===1?{...unit,weakenedBy:4}:unit)};
  expect(readBattleState(weakened,catalog).ok).toBe(true);
  const primary=previewAttack(weakened,fighterStrike(basic),catalog);
  const secondary=previewAttack(ready,fighterStrike(basic,5),catalog);
  assert(primary.ok&&secondary.ok);
  expect(primary.bonusBreakdown?.modifiers).toContainEqual({kind:'weakened',amount:-2});
  expect(secondary.bonusBreakdown?.modifiers ?? []).not.toContainEqual({kind:'weakened',amount:-2});
  const result=use(weakened,fighterStrike(basic),catalog);
  expect(result.events.filter(event=>['attackRolled','weakenedExpired'].includes(event.type))).toMatchObject([
    {type:'attackRolled',targetId:4,bonus:primary.bonus,bonusBreakdown:primary.bonusBreakdown},
    {type:'weakenedExpired',unitId:1,sourceId:4},
    {type:'attackRolled',targetId:5,bonus:secondary.bonus},
  ]);
  expect(result.events.filter(event=>event.type==='attackRolled').map(event=>event.bonusBreakdown))
    .toEqual([primary.bonusBreakdown,secondary.bonusBreakdown]);
});
