import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { shieldBash } from '../../src/content/abilities';
import { generatedBattlefieldSources } from '../../src/content/battlefieldTypes';
import { hobgoblinBattleContent } from '../../src/content/hobgoblin';
import { regionalTerrainContent } from '../../src/content/regionalTerrain';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility, previewAttack } from '../../src/domain/combat';
import { RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { FALSE_LIFE, FALSE_LIFE_CANDIDATE, scopedFalseLifeBonus } from '../../src/domain/falseLife';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { rollDie, seedRng } from '../../src/domain/rng';
import { SCORCHING_RAY_CANDIDATE } from '../../src/domain/scorchingRay';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { actionTargets, friendlyFire } from '../../src/ui/battleActions';
import { previewAction, selectableSpecials } from '../../src/ui/battleSelection';
import { BattleLog } from '../../src/ui/battleLog';
import { displayName, eventText, previewText, unitLabel } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'mage-false-life-mechanics'} as const;
const grant={...scope,revision:4,checkpoint:'reviewed-false-life'};
const mapId='map:forest_ruins', authored=hobgoblinBattleContent(runContext.catalog);
const enemyMissile='ability:test_magic_missile';
const cast={type:'useAbility',unitId:3,abilityId:FALSE_LIFE.id,target:{unitId:3}} as const;
const shield={...cast,abilityId:MAGE_SHIELD.id} as const;
const move={type:'move',unitId:3,to:{x:3,y:4}} as const;
const bash={...cast,unitId:4,abilityId:shieldBash.id} as const;
const hit={...cast,unitId:5,abilityId:'ability:basic_attack'} as const;
const missiles=(...missileTargets:number[])=>({...cast,unitId:5,abilityId:enemyMissile,target:{missileTargets}}) as const;
const mage=(state:BattleState)=>state.units.find(unit=>unit.id===3)!;

function authoredFixture():ContentCatalog {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:3,y:2},{id:2,side:'heroes',unitId:'ranger',x:4,y:2},
    {id:3,side:'heroes',unitId:'mage',x:3,y:3},{id:4,side:'enemies',unitId:'hobgoblin_warrior',x:2,y:3},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:4,y:4},
  ];
  const map=authored.maps[mapId], grunt=authored.enemies.goblin_grunt, hob=authored.enemies.hobgoblin_warrior;
  assert(hob);
  // Fixture-only incoming caster, distinct from the Mage's pinned starter.
  return {...authored,abilities:{...authored.abilities,[shieldBash.id]:shieldBash,[enemyMissile]:{
    id:enemyMissile,kind:'magicMissile',owners:['goblin_grunt'],casterLevel:5,rangeMin:1,rangeMax:5,
  }},maps:{...authored.maps,[mapId]:{...map,spawns,cells:map.cells.map(cell=>({...cell,terrainId:'grass' as const,elevation:0}))}},
  enemies:{...authored.enemies,goblin_grunt:{...grunt,stats:{...grunt.stats,power:3,accuracy:3}},
    hobgoblin_warrior:{...hob,stats:{...hob.stats,power:4,accuracy:3}}}};
}

function saved({pick='false-life',mageLevel=4,prior=MAGE_SHIELD_CANDIDATE}:
  {pick?:'false-life'|'ray'|'pending';mageLevel?:number;prior?:typeof MAGE_SHIELD_CANDIDATE|'class-feat:mage:frost-snare'}={}) {
  const fresh=freshLocalDungeonFeatSnapshot(scope.runId,34);
  const party=fresh.party.map(hero=>({...hero,xp:hero.heroId==='mage'?CLASS_FEAT_XP_THRESHOLDS[mageLevel-1]:0}));
  const context={...scope,revision:grant.revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='mage'?[
    {earnedTier:2,candidateId:prior},
    ...(pick==='pending'?[]:[{earnedTier:4,candidateId:pick==='ray'?SCORCHING_RAY_CANDIDATE:FALSE_LIFE_CANDIDATE}]),
  ]:[]}));
  const feats=encodeClassFeatSave(ledgers,context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision:context.revision},featText:feats.text},scope);
  assert(text);
  const found=decodeLocalDungeonFeatSnapshot(text,scope);assert(found);
  return {checkpoint:grant.checkpoint,context,phase:found.snapshot.world.phase,hasActiveBattle:false,
    featText:found.snapshot.featText,party:found.snapshot.party} as const;
}
function selected(options?:Parameters<typeof saved>[0]) {
  const projection=projectClassFeatBattle(grant,saved(options),authoredFixture());assert(projection);
  return projection;
}
function accept(state:BattleState,command:Command,catalog:ContentCatalog,log:Command[]=[]){
  const result=dispatch(state,command,catalog);assert(result.ok,JSON.stringify(result));
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  log.push(command);
  return result;
}
function until(state:BattleState,next:number,catalog:ContentCatalog,log:Command[]=[]){
  for(let i=0;i<=state.units.length;i++) {
    const unitId=state.initiative[state.activeIndex];
    if(unitId===next)return state;
    state=accept(state,{type:'endTurn',unitId},catalog,log).state;
  }
  throw Error('Expected turn');
}
function nextMage(state:BattleState,catalog:ContentCatalog) {
  return until(accept(state,{type:'endTurn',unitId:3},catalog).state,3,catalog);
}
function begin(catalog:ContentCatalog,seed=19) {
  const created=createBattle(mapId,seed,catalog);assert(created.ok);
  const log:Command[]=[];
  return {initial:created.state,active:until(created.state,3,catalog,log),log};
}
function faces(sides:number,...values:number[]) {
  for(let seed=1;seed<20_000;seed++) {
    const start=seedRng(seed);let rng=start;
    if(values.every(value=>{const die=rollDie(rng,sides);rng=die.rng;return die.value===value;})) return start;
  }
  throw Error('Expected seeded dice');
}
const withFace=(state:BattleState,sides:number,face:number)=>({...state,rng:faces(sides,face)});

it('uses only an exact saved L4 selection, retains either L2 selection, and keeps copied scopes closed',()=>{
  const base=authoredFixture(), chosen=saved(), pending=saved({pick:'pending'});
  const ordinary=projectClassFeatBattle(grant,pending,base);assert(ordinary);
  expect(dispatch(begin(ordinary.catalog).active,cast,ordinary.catalog)).toEqual({ok:false,reason:'unknownAbility'});
  for (const id of [FALSE_LIFE_CANDIDATE,SCORCHING_RAY_CANDIDATE])
    expect(admitClassFeatCombatOption(grant,pending.context,base,'mage',id,pending.featText)).toBe('admitted');
  const ray=projectClassFeatBattle(grant,saved({pick:'ray'}),base);assert(ray);
  expect(ray.catalog.abilities[FALSE_LIFE.id]).toBeUndefined();
  for (const source of [{...chosen,hasActiveBattle:true},{...chosen,phase:'reward' as const}])
    expect(projectClassFeatBattle(grant,source,base)).toBeNull();
  for (const admission of [null,{...grant,mode:'short-run' as const},{...grant,checkpoint:'other'},{...grant,revision:1},{...grant,runId:'other'}])
    expect(projectClassFeatBattle(admission,chosen,base)).toBeNull();
  const collision={...base,abilities:{...base.abilities,[FALSE_LIFE.id]:FALSE_LIFE}};
  expect(projectClassFeatBattle(grant,chosen,collision)).toBeNull();
  expect(createBattle(mapId,19,collision)).toEqual({ok:false,reason:'invalidState'});

  const {catalog,party}=selected(), {initial,active,log}=begin(catalog);
  expect(party[2].learned).toEqual(['ability:basic_attack','ability:false_life','ability:magic_missile','ability:shield']);
  expect(selected({prior:'class-feat:mage:frost-snare'}).party[2].learned).toEqual(['ability:basic_attack','ability:false_life','ability:frost_snare','ability:magic_missile']);
  const alias=Object.freeze({...catalog});
  expect(contentVersion(alias)).toBe(contentVersion(catalog));
  expect(readBattleState(active,alias).ok).toBe(false);
  const other={...grant,checkpoint:'other-valid-checkpoint'};
  const moved=projectClassFeatBattle(other,{...chosen,checkpoint:other.checkpoint},base);assert(moved);
  expect(readBattleState(active,moved.catalog).ok).toBe(false);
  const accepted=accept(active,cast,catalog,log);
  const replay=replayCommandSequence(initial,log,catalog);assert(replay.ok);
  expect(replay.state).toEqual(accepted.state);
  expect(replay.events.slice(-accepted.events.length)).toEqual(accepted.events);
  expect(readBattleState({...initial,units:initial.units.map(u=>u.id===3?{...u,falseLifeHp:7}:u)},catalog).ok).toBe(false);
});

it('spends one self-only action and one seeded d10, retains movement, and caps the level bonus at +10',()=>{
  const {catalog}=selected(), {initial,active}=begin(catalog), state=withFace(active,10,4), backup=structuredClone(state);
  expect(previewText(previewAbility(state,cast,catalog))).toContain('1d10 + 4 temporary HP');
  const bad=[[{...cast,target:{unitId:1}},'selfTargetRequired'],[{...cast,target:{cell:move.to}},'wrongTargetKind']] as const;
  for(const [command,reason] of bad) expect(dispatch(state,command,catalog)).toEqual({ok:false,reason});
  expect(dispatch(until(initial,1,catalog),{...cast,unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  expect(state).toEqual(backup);
  const result=accept(state,cast,catalog);
  expect(mage(result.state)).toMatchObject({hp:mage(state).hp,hasMoved:false,hasActed:true,falseLifeHp:8});
  expect(result.state.rng).toEqual(rollDie(state.rng,10).rng);
  expect(result.events[1]).toEqual({type:'temporaryHpGained',unitId:3,amount:8,natural:4,levelBonus:4});
  expect(abilityPresentation(result.events,catalog).feedback[0]?.text).toBe('+8 temporary HP');
  expect(accept(result.state,move,catalog).state.units.find(u=>u.id===3)).toMatchObject({cell:move.to,hasMoved:true,hasActed:true});
  expect(dispatch(result.state,shield,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  expect(dispatch(nextMage(result.state,catalog),cast,catalog)).toEqual({ok:false,reason:'useExhausted'});
  expect(dispatch(state,{...cast,unitId:5},catalog)).toEqual({ok:false,reason:'notActiveUnit'});
  const high=selected({mageLevel:12}).catalog, highest=begin(high).active;
  expect(scopedFalseLifeBonus(high)).toBe(10);
  expect(mage(accept(withFace(highest,10,10),cast,high).state).falseLifeHp).toBe(20);
  const cursor=RULE_BOUNDS.cursor.max,counter=(cursor%UINT32_RANGE+RNG_WARMUP_DRAWS+1)%UINT32_RANGE;
  const exhausted={...state,rng:{cursor,words:[0,0,0,counter] as const}};
  expect(dispatch(exhausted,cast,catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(mage(exhausted)).not.toHaveProperty('falseLifeHp');
});

it('offers a personal cast through existing target/plan presentation without a friendly-fire warning',()=>{
  const {catalog}=selected(), {active}=begin(catalog);
  const session=new BattleSession(catalog,active,2);
  expect(actionTargets(session,FALSE_LIFE.id)).toEqual([session.active]);
  expect(friendlyFire(session,cast)).toBe('');
  expect(selectableSpecials(session,move.to,move).some(a=>a.id===FALSE_LIFE.id)).toBe(true);
  expect(previewAction(session,FALSE_LIFE.id,session.active.cell,move)).toMatchObject({command:cast,preview:{ok:true,kind:'falseLife'}});
  const result=accept(withFace(active,10,4),cast,catalog);
  expect(unitLabel(session,mage(result.state))).toContain('False Life: 8 temporary HP');
});

it('absorbs an exact 6 then 5 from an 8 pool, never spends normal HP early, and still pushes on hit',()=>{
  const {catalog}=selected(), {active}=begin(catalog), start=accept(withFace(active,10,4),cast,catalog).state;
  const hp=mage(start).hp, first=withFace(until(start,4,catalog),20,18), firstRoll=previewAttack(first,bash,catalog);
  assert(firstRoll.ok);expect(firstRoll.damage).toBe(6);
  const landed=accept(first,bash,catalog);
  expect(mage(landed.state)).toMatchObject({hp,falseLifeHp:2,cell:{x:4,y:3}});
  expect(landed.events.map(e=>e.type)).toEqual(['abilityUsed','attackRolled','temporaryHpAbsorbed','pushed']);
  const absorbed=landed.events[2];assert(absorbed.type==='temporaryHpAbsorbed');
  expect(eventText(absorbed,id=>id===3?'Mage':'Other')).toContain('absorbs 6 damage · 2 temporary HP left');
  expect(abilityPresentation(landed.events,catalog).feedback[0]?.text).toBe('Hit · 6 absorbed (False Life)');
  const log=new BattleLog(first,false,displayName,eventText);
  log.append(first,landed.events);
  expect(log.snapshot().entries.find(e=>e.type==='temporaryHpAbsorbed')?.result).toEqual({absorbed:6,temporaryHpRemaining:2});
  const second=withFace(until(landed.state,5,catalog),20,18), leaked=accept(second,hit,catalog);
  expect(leaked.events.slice(-2)).toEqual([{type:'temporaryHpAbsorbed',unitId:3,amount:2,remaining:0},
    {type:'damaged',unitId:3,damage:3,hp:hp-3}]);
  expect(mage(leaked.state)).toMatchObject({hp:hp-3,falseLifeHp:0});
  expect(abilityPresentation(leaked.events,catalog).feedback[0]?.text).toBe('Hit · −3 · 2 absorbed (False Life)');
  expect(dispatch(until(leaked.state,3,catalog),cast,catalog)).toEqual({ok:false,reason:'useExhausted'});
  const untouched=begin(catalog,20).active;
  expect(mage(untouched)).not.toHaveProperty('falseLifeHp');
});

it('processes each missile in slot order, and Shield avoids an attack or blocks its slots before absorption',()=>{
  const {catalog}=selected(), {active}=begin(catalog), hp=mage(active).hp;
  const started=accept(withFace(active,10,4),cast,catalog).state;
  const assigned=missiles(3,2,3), rng=faces(4,4,1,4);
  const bare={...until(started,5,catalog),rng};
  const packet=accept(bare,assigned,catalog);
  expect(packet.events.map(e=>e.type)).toEqual(['abilityUsed','missileRolled','temporaryHpAbsorbed','missileRolled','damaged','missileRolled','temporaryHpAbsorbed','damaged']);
  expect(packet.events.filter(e=>e.type==='temporaryHpAbsorbed')).toEqual([
    {type:'temporaryHpAbsorbed',unitId:3,amount:5,remaining:3},{type:'temporaryHpAbsorbed',unitId:3,amount:3,remaining:0},
  ]);
  expect(mage(packet.state)).toMatchObject({hp:hp-2,falseLifeHp:0});
  expect(abilityPresentation(packet.events,catalog).feedback.filter(e=>e.unitId===3)).toEqual([
    {unitId:3,kind:'result',text:'−2 HP · 8 absorbed (False Life)'},
  ]);

  const shielded=accept(nextMage(started,catalog),shield,catalog).state;
  const guarded={...until(shielded,5,catalog),rng};
  const blocked=accept(guarded,assigned,catalog);
  expect(blocked.state.rng).toEqual(packet.state.rng);
  expect(blocked.events.flatMap(e=>e.type==='missileBlocked'?[e.missile]:[])).toEqual([1,3]);
  expect(blocked.events.some(e=>e.type==='temporaryHpAbsorbed')).toBe(false);
  expect(mage(blocked.state)).toMatchObject({hp,falseLifeHp:8});
  const enemy=until(shielded,4,catalog);
  const far=previewAttack(enemy,bash,catalog);assert(far.ok);
  const unshielded=previewAttack(until(started,4,catalog),bash,catalog);assert(unshielded.ok);
  expect(far.armorClass).toBe(unshielded.armorClass+4);
  const natural=unshielded.armorClass-unshielded.bonus;
  const missed=accept(withFace(enemy,20,natural),bash,catalog);
  expect(missed.events[1]).toMatchObject({result:'miss'});
  expect(mage(missed.state)).toMatchObject({hp,falseLifeHp:8,cell:mage(enemy).cell});
});

it('absorbs a turn-end lava burn before normal HP',()=>{
  const base=regionalTerrainContent(authoredFixture(),generatedBattlefieldSources['ember-wastes-v2']), map=base.maps[mapId];
  const projection=projectClassFeatBattle(grant,saved(),{...base,
    maps:{...base.maps,[mapId]:{...map,cells:map.cells.map(cell=>cell.x===3&&cell.y===3?{...cell,terrainId:'lava_flow' as const}:cell)}}});
  assert(projection);
  const {catalog}=projection, {active}=begin(catalog);
  const started=accept(withFace(active,10,4),cast,catalog).state, {hp,falseLifeHp}=mage(started);
  const ended=accept(started,{type:'endTurn',unitId:3},catalog);
  expect(ended.events.slice(0,3)).toMatchObject([{type:'terrainHazardTriggered',unitId:3,trigger:'endOfTurn',damage:3},
    {type:'temporaryHpAbsorbed',unitId:3,amount:3,remaining:falseLifeHp!-3},{type:'turnEnded',unitId:3}]);
  expect(mage(ended.state)).toMatchObject({hp,falseLifeHp:falseLifeHp!-3});
});

it('normal healing cannot replenish the pool; defeat follows the excess and terminal combat discards it',()=>{
  const {catalog}=selected(), {active}=begin(catalog);
  const injured={...active,units:active.units.map(u=>u.id===3?{...u,hp:8}:u),draughts:{stock:1,used:{fighter:0,ranger:0,mage:0}}};
  const started=accept(withFace(injured,10,4),cast,catalog).state;
  const first=accept(withFace(until(started,4,catalog),20,18),bash,catalog).state;
  const healed=accept(until(first,3,catalog),{type:'drinkDraught',unitId:3},catalog);
  expect(mage(healed.state)).toMatchObject({hp:14,falseLifeHp:2});
  expect(healed.events).toEqual([{type:'healed',unitId:3,healing:6,hp:14}]);

  const before=until(healed.state,5,catalog);
  const fragile={...before,units:before.units.map(u=>u.id===3?{...u,hp:1}:u)};
  const fell=accept(withFace(fragile,20,18),hit,catalog);
  expect(fell.events.slice(-3)).toEqual([{type:'temporaryHpAbsorbed',unitId:3,amount:2,remaining:0},
    {type:'damaged',unitId:3,damage:3,hp:0},{type:'defeated',unitId:3}]);
  expect(mage(fell.state)).toMatchObject({hp:0,falseLifeHp:0});
  const last={...fragile,units:fragile.units.map(u=>u.side==='player'&&u.id!==3?{...u,hp:0}:u)};
  const ended=accept(withFace(last,20,18),hit,catalog);
  expect(ended.state.outcome).toBe('playerLoss');
  expect(mage(ended.state)).not.toHaveProperty('falseLifeHp');
  // A victory clears even an intact pool without laundering it into normal HP.
  const mageTurn=nextMage(started,catalog), victory={...mageTurn,units:mageTurn.units.map(u=>u.side==='enemy'?{...u,hp:u.id===4?1:0}:u)};
  const won=accept(victory,{...cast,abilityId:'ability:magic_missile',target:{unitId:4}},catalog);
  expect(won.state.outcome).toBe('playerWin');
  expect(mage(won.state).hp).toBe(8);
  expect(mage(won.state)).not.toHaveProperty('falseLifeHp');
});
