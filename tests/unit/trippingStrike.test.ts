import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { planEnemyTurn, runEnemyTurn } from '../../src/domain/ai';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticTrippingStrikeBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { CLEAVE_CANDIDATE } from '../../src/domain/cleave';
import { previewAbility, previewAttack } from '../../src/domain/combat';
import { D20_SIDES, RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { rollDie } from '../../src/domain/rng';
import { SCORCHING_RAY_CANDIDATE } from '../../src/domain/scorchingRay';
import { TRIPPING_STRIKE, TRIPPING_STRIKE_CANDIDATE, scopedTrippingStrikeProfile } from '../../src/domain/trippingStrike';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { AbilityId, BattleState, Command } from '../../src/domain/types';
import { WEAPON_SPECIALIZATION } from '../../src/domain/weaponSpecialization';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
import { BattleLog } from '../../src/ui/battleLog';
import { eventText, previewText, unitFeedback } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'tripping-strike-mechanics'} as const;
const grant={...scope,revision:5,checkpoint:'reviewed-trip-fixture'};
const base=runContext.catalog, mapId='map:forest_ruins', map=base.maps[mapId];
const cast=(unitId:number,abilityId:AbilityId,targetId:number)=>({type:'useAbility',unitId,abilityId,target:{unitId:targetId}} as const);
const trip=cast(1,TRIPPING_STRIKE.id,4);
const unit=(state:BattleState,id:number)=>state.units.find(row=>row.id===id)!;
const order=(state:BattleState,id:number)=>state.initiative.indexOf(id);

function authored({remote=false, immunity, defenderPower=3, targetHp=20}:{
  remote?:boolean; immunity?:'debuff'|'weakened'; defenderPower?:number; targetHp?:number;
}={}) {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:remote?2:3,y:3},
    {id:2,side:'heroes',unitId:'ranger',x:4,y:5},
    {id:3,side:'heroes',unitId:'mage',x:4,y:4},
    {id:4,side:'enemies',unitId:'goblin_grunt',x:4,y:3},
    {id:5,side:'enemies',unitId:'goblin_archer',x:5,y:5},
  ];
  return {...base,maps:{...base.maps,[mapId]:{...map,spawns,cells:map.cells.map(cell=>({...cell,terrainId:'grass' as const,elevation:0}))}},
    heroes:{...base.heroes,fighter:{...base.heroes.fighter,stats:{...base.heroes.fighter.stats,power:8}}},
    enemies:{...base.enemies,goblin_grunt:{...base.enemies.goblin_grunt,...(immunity?{immunities:[immunity]}:{}),
      stats:{...base.enemies.goblin_grunt.stats,dexterity:6,power:defenderPower,maxHp:targetHp}}},
  } satisfies ContentCatalog;
}

function tagged(candidate:typeof TRIPPING_STRIKE_CANDIDATE | typeof WEAPON_SPECIALIZATION.id | null=TRIPPING_STRIKE_CANDIDATE,
  extras=false) {
  const fresh=freshLocalDungeonFeatSnapshot(scope.runId,34);
  const party=fresh.party.map(hero=>({...hero,xp:hero.heroId==='fighter'?1_440:extras?360:0}));
  const context={...scope,revision:grant.revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,
    picks:heroId==='fighter'?[
      {earnedTier:2,candidateId:'class-feat:fighter:second-wind'}, {earnedTier:4,candidateId:'class-feat:fighter:total-defense'},
      {earnedTier:6,candidateId:CLEAVE_CANDIDATE}, ...(candidate?[{earnedTier:8,candidateId:candidate}]:[]),
    ]:extras&&heroId==='ranger'?[{earnedTier:2,candidateId:'class-feat:ranger:mark-target'}]:
      extras&&heroId==='mage'?[{earnedTier:2,candidateId:'class-feat:mage:shield'},{earnedTier:4,candidateId:SCORCHING_RAY_CANDIDATE}]:[],
  }));
  const feats=encodeClassFeatSave(ledgers,context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision:context.revision},featText:feats.text},scope);
  assert(text);
  const loaded=decodeLocalDungeonFeatSnapshot(text,scope);assert(loaded);
  return {checkpoint:grant.checkpoint,context,phase:loaded.snapshot.world.phase,hasActiveBattle:false,
    featText:loaded.snapshot.featText,party:loaded.snapshot.party} as const;
}

function selected(options?:Parameters<typeof authored>[0], extras=false) {
  const view=projectSyntheticTrippingStrikeBattle(grant,tagged(TRIPPING_STRIKE_CANDIDATE,extras),authored(options));assert(view);
  return view.catalog;
}
function seeded(catalog:ContentCatalog, want: (state:BattleState,attack:number,defense:number)=>boolean) {
  for(let seed=1;seed<=400;seed++) {
    const entry=createBattle(mapId,seed,catalog);assert(entry.ok);
    const attack=rollDie(entry.state.rng,D20_SIDES), defense=rollDie(attack.rng,D20_SIDES);
    if(want(entry.state,attack.value,defense.value)) return {initial:entry.state,attack,defense};
  }
  throw Error('No deterministic fixture seed');
}
function use(state:BattleState, command:Command, catalog:ContentCatalog, transcript:Command[] = []) {
  const next=dispatch(state,command,catalog);assert(next.ok,JSON.stringify(next));
  expect(readBattleState(next.state,catalog).ok).toBe(true);
  transcript.push(command);return next;
}
function waitFor(state:BattleState, id:number, catalog:ContentCatalog, transcript:Command[] = []) {
  for(let i=0;i<state.units.length;i++) {
    const actor=state.initiative[state.activeIndex];
    if(actor===id) return state;
    state=use(state,{type:'endTurn',unitId:actor},catalog,transcript).state;
  }
  throw Error('Actor never became active');
}

it('keeps the L8 pair inactive and accepts only exact selected, issued Dungeon mechanics',()=>{
  const source=tagged(), catalog=authored();
  for(const invalid of [null,{...grant,runId:'wrong'},{...grant,revision:4},{...grant,checkpoint:'wrong'}])
    expect(projectSyntheticTrippingStrikeBattle(invalid,source,catalog)).toBeNull();
  for(const context of [{...source,phase:'reward' as const},{...source,hasActiveBattle:true},
    {...source,context:{...source.context,mode:'short-run' as const}}])
    expect(projectSyntheticTrippingStrikeBattle(grant,context,catalog)).toBeNull();
  expect(projectSyntheticTrippingStrikeBattle(grant,tagged(null),catalog)).toBeNull();
  expect(projectSyntheticTrippingStrikeBattle(grant,tagged(WEAPON_SPECIALIZATION.id),catalog)).toBeNull();
  expect(projectSyntheticTrippingStrikeBattle(grant,source,{...catalog,abilities:{...catalog.abilities,[TRIPPING_STRIKE.id]:TRIPPING_STRIKE}})).toBeNull();
  expect(projectClassFeatBattle(grant,source,catalog)).toBeNull();
  for(const candidate of [TRIPPING_STRIKE_CANDIDATE,WEAPON_SPECIALIZATION.id])
    expect(admitClassFeatCombatOption(grant,source.context,catalog,'fighter',candidate,tagged(null).featText)).toBe('inactive');
  const issued=selected(), ordinary=projectClassFeatBattle(grant,tagged(null),catalog);assert(ordinary);
  expect(scopedTrippingStrikeProfile(issued)).toBe(TRIPPING_STRIKE);
  expect(ordinary.catalog.abilities[TRIPPING_STRIKE.id]).toBeUndefined();
  const {initial}=seeded(issued,()=>true), copy=structuredClone(issued);
  expect(contentVersion(copy)).toBe(contentVersion(issued));
  expect(readBattleState(initial,copy)).toEqual({ok:false,reason:'invalidState'});
  const old=seeded(ordinary.catalog,()=>true).initial;
  const oldFighter=waitFor(old,1,ordinary.catalog);
  expect(dispatch(oldFighter,trip,ordinary.catalog)).toEqual({ok:false,reason:'unknownAbility'});
  expect(readBattleState({...oldFighter,units:oldFighter.units.map(row=>row.id===1?{...row,trippingStrikeUsed:true}:row)},ordinary.catalog).ok).toBe(false);
});

it('uses the same legal plan and visible contest; a win retains movement, gives Prone immediately and replays exactly',()=>{
  const catalog=selected({immunity:'weakened'}), transcript:Command[]=[];
  const {initial,attack,defense}=seeded(catalog,(_,a,d)=>a<d && a+8>d+6);
  const start=waitFor(initial,1,catalog,transcript);
  const session=new BattleSession(catalog,start,start.seed);
  expect(ownedAbilities(session).map(a=>a.id)).toContain(TRIPPING_STRIKE.id);
  expect(actionCommand(session,TRIPPING_STRIKE.id,unit(start,4).cell)).toEqual(trip);
  const preview=session.prepare(trip);assert(preview.ok);
  expect(previewText(preview)).toContain('d20 + 8 vs d20 + 6; ties resist');
  const applied=session.confirm();assert(applied);
  const direct=use(start,trip,catalog,transcript);
  expect(applied.after).toEqual(direct.state);
  expect(applied.events).toEqual(direct.events);
  const events=direct.events, state=direct.state;
  expect(events).toEqual([
    {type:'abilityUsed',unitId:1,abilityId:TRIPPING_STRIKE.id,target:{unitId:4}},
    {type:'tripContested',unitId:1,targetId:4,attack:attack.value,defense:defense.value,attackerPower:8,defenderModifier:6,won:true},
  ]);
  expect(state).toEqual({...start,rng:defense.rng,commandCount:start.commandCount+1,
    units:start.units.map(row=>row.id===1?{...row,hasActed:true,trippingStrikeUsed:true}:
      row.id===4?{...row,prone:{sourceId:1,castRound:start.round}}:row)});
  expect(unitFeedback(session,unit(state,4)).status).toContain('Prone (−4 AC vs melee');
  expect(eventText(events[1],id=>`Unit ${id}`)).toContain('Unit 4 is Prone');
  expect(abilityPresentation(events,catalog).feedback).toEqual([{unitId:4,kind:'guard',text:'Prone · −4 melee AC'}]);
  const afterMove=use(state,{type:'move',unitId:1,to:{x:2,y:3}},catalog,transcript);
  const repeated=replayCommandSequence(initial,transcript,catalog);assert(repeated.ok);
  expect(repeated.state).toEqual(afterMove.state);
  expect(dispatch(state,trip,catalog)).toEqual({ok:false,reason:'alreadyActed'});
});

it('invalid targeting or exhausted dice do not spend; a tied legal attempt spends the only use',()=>{
  const remote=selected({remote:true}), remoteStart=waitFor(seeded(remote,()=>true).initial,1,remote);
  expect(dispatch(remoteStart,trip,remote)).toEqual({ok:false,reason:'outOfRange'});
  const immune=selected({immunity:'debuff'}), immuneStart=waitFor(seeded(immune,()=>true).initial,1,immune);
  expect(dispatch(immuneStart,trip,immune)).toEqual({ok:false,reason:'immune'});
  const catalog=selected({defenderPower:9});
  const {initial,defense}=seeded(catalog,(_,a,d)=>a+8===d+9);
  const start=waitFor(initial,1,catalog), pristine=structuredClone(start);
  expect(dispatch(waitFor(initial,2,catalog),cast(2,TRIPPING_STRIKE.id,4),catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  expect(dispatch(start,cast(1,TRIPPING_STRIKE.id,1),catalog)).toEqual({ok:false,reason:'sameSide'});
  expect(dispatch(start,cast(1,TRIPPING_STRIKE.id,6),catalog)).toEqual({ok:false,reason:'missingTarget'});
  expect(dispatch(start,{...trip,target:{cell:unit(start,4).cell}},catalog)).toEqual({ok:false,reason:'wrongTargetKind'});
  const cursor=RULE_BOUNDS.cursor.max-1, counter=(cursor%UINT32_RANGE+RNG_WARMUP_DRAWS+1)%UINT32_RANGE;
  const exhausted={...start,rng:{words:[0,0,0,counter] as const,cursor}};
  expect(dispatch(exhausted,trip,catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(start).toEqual(pristine);
  const result=use(start,trip,catalog);
  expect(result.events.at(-1)).toMatchObject({type:'tripContested',won:false,defenderModifier:9});
  expect(result.state.rng).toEqual(defense.rng);
  expect(unit(result.state,1)).toMatchObject({hasActed:true,hasMoved:false,trippingStrikeUsed:true});
  expect(unit(result.state,4).prone).toBeUndefined();
  expect(abilityPresentation(result.events,catalog).feedback).toEqual([{unitId:4,kind:'result',text:'Resists trip'}]);
  const retry=waitFor(use(result.state,{type:'endTurn',unitId:1},catalog).state,1,catalog);
  expect(dispatch(retry,trip,catalog)).toEqual({ok:false,reason:'useExhausted'});
  const fresh=seeded(catalog,()=>true).initial;
  expect(unit(fresh,1).trippingStrikeUsed).toBeUndefined();
});

it('reduces only rolled melee AC, does not consume Mark or change ranged, adjacent ray or automatic missile',()=>{
  const catalog=selected({},true);
  const {initial}=seeded(catalog,(s,a,d)=>order(s,2)<order(s,1)&&order(s,1)<order(s,3)&&order(s,3)<order(s,4)&&a+8>d+6);
  const ranger=waitFor(initial,2,catalog);
  const marked=use(ranger,cast(2,'ability:mark_target',4),catalog).state;
  const fighter=waitFor(marked,1,catalog);
  const resolved=use(fighter,trip,catalog);
  expect(unit(resolved.state,4).markedBy).toBe(2);
  const mage=waitFor(resolved.state,3,catalog);
  // Same RNG, initiative, marks and equipment; only the target's Prone status differs.
  const normal={...mage,units:mage.units.map(({prone:_,...row})=>row)};
  const basic=cast(3,'ability:basic_attack',4), prone=previewAttack(mage,basic,catalog), upright=previewAttack(normal,basic,catalog);
  assert(prone.ok&&upright.ok);
  expect(prone).toEqual({...upright,armorClass:upright.armorClass-4,proneArmorPenalty:4});
  expect(previewText(prone)).toContain('Prone −4 melee AC');
  const melee=use(mage,basic,catalog);
  expect(melee.events).toContainEqual(expect.objectContaining({type:'attackRolled',armorClass:prone.armorClass}));
  for(const action of [cast(3,'ability:scorching_ray',4),
    {type:'useAbility',unitId:3,abilityId:'ability:magic_missile',target:{missileTargets:[4,4]}} as const]) {
    expect(previewAbility(mage,action,catalog)).toEqual(previewAbility(normal,action,catalog));
    const a=use(mage,action,catalog), b=use(normal,action,catalog);
    expect(a.events).toEqual(b.events);
    expect(a.state.rng).toEqual(b.state.rng);
  }
  const another=seeded(catalog,(s,a,d)=>order(s,1)<order(s,2)&&order(s,2)<order(s,4)&&a+8>d+6).initial;
  const range=waitFor(use(waitFor(another,1,catalog),trip,catalog).state,2,catalog);
  expect(previewAttack(range,cast(2,'ability:high_shot',4),catalog)).toEqual(previewAttack(
    {...range,units:range.units.map(({prone:_,...row})=>row)},cast(2,'ability:high_shot',4),catalog));
});

it.each([false,true])('automatically stands at next turn (initiative wrap %s), loses move not its AI attack',wraps=>{
  const catalog=selected();
  const {initial}=seeded(catalog,(s,a,d)=>(order(s,4)<order(s,1))===wraps&&a+8>d+6);
  const start=waitFor(initial,1,catalog);
  let state=use(start,trip,catalog).state, witnessed=false;
  while(state.initiative[state.activeIndex]!==4) {
    const active=state.initiative[state.activeIndex], transition=use(state,{type:'endTurn',unitId:active},catalog);
    if(transition.state.initiative[transition.state.activeIndex]===4) {
      expect(transition.events.at(-1)).toEqual({type:'stoodFromProne',unitId:4});
      const log=new BattleLog(state,false,String,eventText);
      log.append(state,transition.events);
      const [started,standing]=log.snapshot().entries.slice(-2);
      expect(started.type).toBe('turnStarted');
      expect(standing.type).toBe('stoodFromProne');
      expect(standing.context).toEqual(started.context);
      expect(standing.context).toMatchObject({round:transition.state.round,actor:{id:4},action:{type:'turnStart'}});
      expect(abilityPresentation(transition.events,catalog).feedback).toContainEqual({unitId:4,kind:'guard',text:'Stands · movement spent'});
      witnessed=true;
    } else expect(unit(transition.state,4).prone).toBeDefined();
    state=transition.state;
  }
  expect(witnessed).toBe(true);
  expect(state.round).toBe(start.round+Number(wraps));
  expect(unit(state,4)).toMatchObject({hasMoved:true,hasActed:false});
  expect(unit(state,4).prone).toBeUndefined();
  const plan=planEnemyTurn(state,4,catalog);assert(plan.ok);
  expect(plan.commands.map(command=>command.type)).toEqual(['useAbility','endTurn']);
  const enemy=runEnemyTurn(state,4,catalog);assert(enemy.ok);
  expect(enemy.events.some(event=>event.type==='attackRolled'&&event.unitId===4)).toBe(true);
  expect(unit(enemy.state,4).cell).toEqual(unit(state,4).cell);
});

it('rejects impossible prone markers and clears on target defeat, not on ongoing source defeat',()=>{
  const catalog=selected({targetHp:1});
  const {initial}=seeded(catalog,(s,a,d)=>order(s,1)<order(s,3)&&order(s,3)<order(s,4)&&a+8>d+6);
  const start=waitFor(initial,1,catalog);
  const checked={...start,units:start.units.map(row=>row.id===1?{...row,hp:1}:row)};
  const applied=use(checked,trip,catalog).state;
  for(const bad of [
    {...applied,units:applied.units.map(row=>row.id===4?{...row,prone:{sourceId:2,castRound:start.round}}:row)},
    {...applied,units:applied.units.map(({trippingStrikeUsed:_,...row})=>row)},
    {...applied,activeIndex:order(applied,4)},
    {...applied,round:applied.round+2},
  ]) expect(readBattleState(bad,catalog)).toEqual({ok:false,reason:'invalidState'});
  const mage=waitFor(applied,3,catalog), defeated=use(mage,cast(3,'ability:magic_missile',1),catalog);
  expect(unit(defeated.state,1).hp).toBe(0);
  expect(unit(defeated.state,4).prone).toEqual(unit(applied,4).prone);
  const kill=use(mage,cast(3,'ability:magic_missile',4),catalog);
  expect(unit(kill.state,4)).toMatchObject({hp:0});
  expect(unit(kill.state,4).prone).toBeUndefined();
  expect(unit(kill.state,1).trippingStrikeUsed).toBe(true);
  const terminal=use({...mage,units:mage.units.map(row=>row.id===5?{...row,hp:0}:row)},cast(3,'ability:magic_missile',4),catalog);
  expect(terminal.state.outcome).toBe('playerWin');
  expect(terminal.state.units.every(row=>!row.prone&&!row.trippingStrikeUsed)).toBe(true);
});

it('clears a living target’s Prone and the spent use when its source was the last player',()=>{
  const catalog=selected();
  const {initial}=seeded(catalog,(s,a,d)=>
    order(s,1)<order(s,5)&&order(s,5)<order(s,4)&&a+8>d+6 &&
    rollDie(rollDie(rollDie(s.rng,D20_SIDES).rng,D20_SIDES).rng,D20_SIDES).value>=14);
  const start=waitFor(initial,1,catalog);
  const solo={...start,units:start.units.map(row=>row.side==='player'?{...row,hp:row.id===1?1:0}:row)};
  const tripped=use(solo,trip,catalog).state;
  expect(unit(tripped,4).prone).toBeDefined();
  const archer=waitFor(tripped,5,catalog);
  const loss=use(archer,cast(5,'ability:shortbow_shot',1),catalog);
  expect(loss.state.outcome).toBe('playerLoss');
  expect(unit(loss.state,4).hp).toBeGreaterThan(0);
  expect(loss.state.units.every(row=>!row.prone&&!row.trippingStrikeUsed)).toBe(true);
});
