import { assert, expect, it } from 'vitest';
import type { ContentCatalog, MapRecord, TerrainRecord } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { CLEAVE_CANDIDATE } from '../../src/domain/cleave';
import { previewAbility } from '../../src/domain/combat';
import { D20_SIDES, RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { DRIVING_BASH, DRIVING_BASH_CANDIDATE, scopedDrivingBashProfile } from '../../src/domain/drivingBash';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { rollDie } from '../../src/domain/rng';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { eventText, previewText } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'driving-bash-mechanics'} as const;
const grant={...scope,revision:5,checkpoint:'reviewed-drive-fixture'};
const authored=runContext.catalog;
const mapId='map:forest_ruins', map=authored.maps[mapId];
const bash={type:'useAbility',unitId:1,abilityId:DRIVING_BASH.id,target:{unitId:4}} as const;
const punch={...bash,abilityId:'ability:basic_attack'} as const;

type Geometry='open'|'edge'|'terrain'|'hazard'|'occupied-ally'|'occupied-enemy'|'uphill'|'drop-two'|'drop-one'|'approach';
/** Quarry Shaft spike_trap parity for the hazard push geometry (issue #171). */
const hazardSpikes={id:'spikes',surfaceAssetId:'asset:terrain_grass',moveCost:1,walkable:true,blocksLineOfSight:false,
  hazard:{triggers:['crossing','entry'] as const,damage:2}} satisfies TerrainRecord;
function fixtureCatalog(geometry:Geometry='open', attacker=8, defender=3) {
  const edge=geometry==='edge', fighterX=edge?map.width-2:geometry==='approach'?2:3, targetX=edge?map.width-1:4;
  const enemyBlock=geometry==='occupied-enemy', allyBlock=geometry==='occupied-ally';
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:fighterX,y:3},
    {id:2,side:'heroes',unitId:'ranger',x:allyBlock?5:2,y:allyBlock?3:4},
    {id:3,side:'heroes',unitId:'mage',x:1,y:3},
    {id:4,side:'enemies',unitId:'goblin_grunt',x:targetX,y:3},
    {id:5,side:'enemies',unitId:'goblin_archer',x:5,y:enemyBlock?3:4},
  ];
  return { ...authored, maps:{...authored.maps,[mapId]:{...map,spawns,cells:map.cells.map(cell=>{
    const target=cell.x===targetX && cell.y===3, destination=cell.x===targetX+1 && cell.y===3;
    return {...cell,terrainId:destination&&geometry==='terrain'?'forest' as const:destination&&geometry==='hazard'?'spikes' as const:'grass' as const,
      elevation:target&&geometry==='drop-two'?2:(target&&geometry==='drop-one')||(destination&&geometry==='uphill')?1:0};
  })}},
  ...(geometry==='hazard'?{terrains:{...authored.terrains,[hazardSpikes.id]:hazardSpikes}}:{}),
  heroes:{...authored.heroes,fighter:{...authored.heroes.fighter,stats:{...authored.heroes.fighter.stats,power:attacker}}},
  enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,stats:{...authored.enemies.goblin_grunt.stats,power:defender}}}
  } satisfies ContentCatalog;
}

function tagged(candidate?: typeof DRIVING_BASH_CANDIDATE | typeof CLEAVE_CANDIDATE) {
  const fresh=freshLocalDungeonFeatSnapshot(scope.runId,34);
  const party=fresh.party.map(hero=>({...hero,xp:hero.heroId==='fighter'?840:0}));
  const context={...scope,revision:grant.revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,
    picks:heroId==='fighter'?[
      {earnedTier:2,candidateId:'class-feat:fighter:second-wind'},
      {earnedTier:4,candidateId:'class-feat:fighter:total-defense'},
      ...(candidate?[{earnedTier:6,candidateId:candidate}]:[]),
    ]:[],
  }));
  const feats=encodeClassFeatSave(ledgers,context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision:context.revision},featText:feats.text},scope);
  assert(text);
  const loaded=decodeLocalDungeonFeatSnapshot(text,scope);assert(loaded);
  return {checkpoint:grant.checkpoint,context,phase:loaded.snapshot.world.phase,hasActiveBattle:false,
    featText:loaded.snapshot.featText,party:loaded.snapshot.party} as const;
}
function selected(geometry:Geometry='open', attacker=8, defender=3) {
  const view=projectClassFeatBattle(grant,tagged(DRIVING_BASH_CANDIDATE),fixtureCatalog(geometry,attacker,defender));
  assert(view);
  return view.catalog;
}
function use(state:BattleState,command:Command,catalog:ContentCatalog,log:Command[] = []) {
  const result=dispatch(state,command,catalog);assert(result.ok,JSON.stringify(result));
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  log.push(command);return result;
}
function until(state:BattleState,actor:number,catalog:ContentCatalog,log:Command[] = []) {
  for (let step=0;step<=state.units.length;step++) {
    const unitId=state.initiative[state.activeIndex];
    if (unitId===actor) return state;
    state=use(state,{type:'endTurn',unitId},catalog,log).state;
  }
  throw Error('Expected active actor');
}
function seeded(catalog:ContentCatalog,want:(attack:number,defense:number)=>boolean) {
  for(let seed=1;seed<=400;seed++) {
    const created=createBattle(mapId,seed,catalog);assert(created.ok);
    const attack=rollDie(created.state.rng,D20_SIDES), defense=rollDie(attack.rng,D20_SIDES);
    if(want(attack.value,defense.value)) return {initial:created.state,attack,defense};
  }
  throw Error('No deterministic seed for contest evidence');
}
const unit=(state:BattleState,id:number)=>state.units.find(row=>row.id===id)!;

it('requires the exact tagged choice and rejects unissued catalogs',()=>{
  const base=fixtureCatalog(), source=tagged(DRIVING_BASH_CANDIDATE);
  expect(admitClassFeatCombatOption(grant,source.context,base,'fighter',DRIVING_BASH_CANDIDATE,source.featText)).toBe('inactive');
  for (const invalid of [null,{...grant,revision:4},{...grant,runId:'another'},{...grant,checkpoint:'another'}])
    expect(projectClassFeatBattle(invalid,source,base)).toBeNull();
  for (const invalid of [{...source,phase:'reward' as const},{...source,hasActiveBattle:true},
    {...source,context:{...source.context,mode:'short-run' as const}}])
    expect(projectClassFeatBattle(grant,invalid,base)).toBeNull();
  expect(projectClassFeatBattle(grant,source,{...base,abilities:{...base.abilities,[DRIVING_BASH.id]:DRIVING_BASH}})).toBeNull();

  const catalog=selected(), {initial}=seeded(catalog,()=>true);
  const noPick=projectClassFeatBattle(grant,tagged(),base); assert(noPick);
  expect(noPick.catalog.abilities[DRIVING_BASH.id]).toBeUndefined();
  expect(scopedDrivingBashProfile(catalog)).toBe(DRIVING_BASH);
  const copy={...catalog};
  expect(contentVersion(copy)).toBe(contentVersion(catalog));
  expect(readBattleState(initial,copy).ok).toBe(false);
  expect(readBattleState(initial,noPick.catalog).ok).toBe(false);
  const cleave=projectClassFeatBattle(grant,tagged(CLEAVE_CANDIDATE),base); assert(cleave);
  expect(scopedDrivingBashProfile(cleave.catalog)).toBeNull();
  expect(cleave.catalog.abilities[DRIVING_BASH.id]).toBeUndefined();
  const ordinary=seeded(noPick.catalog,()=>true);
  expect(dispatch(until(ordinary.initial,1,noPick.catalog),bash,noPick.catalog)).toEqual({ok:false,reason:'unknownAbility'});
});

it('approaches through normal movement then uses independent Power to win, changing only the target cell and the action/RNG',()=>{
  const catalog=selected('approach');
  const {initial,attack,defense}=seeded(catalog,(a,b)=>a<b && a+8>b+3), log:Command[]=[];
  const start=until(initial,1,catalog,log);
  expect(previewAbility(start,bash,catalog)).toEqual({ok:false,reason:'outOfRange'});
  const moved=use(start,{type:'move',unitId:1,to:{x:3,y:3}},catalog,log).state;
  const preview=previewAbility(moved,bash,catalog); assert(preview.ok);
  expect(preview).toMatchObject({kind:'drivingBash',attackerPower:8,defenderPower:3,push:{from:{x:4,y:3},to:{x:5,y:3}}});
  expect(previewText(preview)).toContain('d20 + 8 vs d20 + 3');
  const result=use(moved,bash,catalog,log);
  expect(result.events).toEqual([
    {type:'abilityUsed',unitId:1,abilityId:DRIVING_BASH.id,target:{unitId:4}},
    {type:'pushContested',unitId:1,targetId:4,attack:attack.value,defense:defense.value,attackerPower:8,defenderPower:3,won:true},
    {type:'pushed',unitId:4,path:[{x:4,y:3},{x:5,y:3}]},
  ]);
  expect(eventText(result.events[1],id=>`Unit ${id}`)).toContain('Unit 4 is driven back');
  expect(abilityPresentation(result.events,catalog)).toEqual({signature:null,feedback:[]});
  expect(result.state).toEqual({...moved,rng:defense.rng,commandCount:moved.commandCount+1,
    units:moved.units.map(row=>row.id===1?{...row,hasActed:true}:row.id===4?{...row,cell:{x:5,y:3}}:row)});
  expect(dispatch(result.state,bash,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  const repeated=replayCommandSequence(initial,log,catalog);assert(repeated.ok);
  expect(repeated.state).toEqual(result.state);
  expect(repeated.events.slice(-3)).toEqual(result.events);
});

it.each([['tie',(a:number,b:number)=>a+8===b+3],['lower total',(a:number,b:number)=>a+8<b+3]] as const)
('spends an action with both draws on a resisted %s without moving or damaging either unit',(_label,want)=>{
  const catalog=selected(), {initial,attack,defense}=seeded(catalog,want);
  const start=until(initial,1,catalog);
  const result=use(start,bash,catalog);
  expect(result.events.map(e=>e.type)).toEqual(['abilityUsed','pushContested']);
  expect(result.events[1]).toMatchObject({attack:attack.value,defense:defense.value,won:false});
  const [used, contest]=result.events; assert(used.type==='abilityUsed' && contest.type==='pushContested');
  expect(abilityPresentation(result.events,catalog)).toEqual({
    signature:null,feedback:[{unitId:4,kind:'result',text:'Resists Driving Bash'}],
  });
  for (const [events, rules] of [
    [result.events,{...catalog}],
    [[contest],catalog],
    [[{...used,abilityId:punch.abilityId},contest],catalog],
    [[used,{...contest,unitId:2}],catalog],
    [[used,{...contest,targetId:5}],catalog],
  ] as const) expect(abilityPresentation(events,rules)).toEqual({signature:null,feedback:[]});
  expect(result.state).toEqual({...start,rng:defense.rng,commandCount:start.commandCount+1,
    units:start.units.map(row=>row.id===1?{...row,hasActed:true}:row)});
  const onward=use(result.state,{type:'move',unitId:1,to:{x:3,y:4}},catalog);
  expect(unit(onward.state,1)).toMatchObject({hasActed:true,hasMoved:true});
});

it('uses check totals even on natural 20, with no automatic success',()=>{
  const catalog=selected('open',0,20), {initial}=seeded(catalog,(a,b)=>a===20&&b>1);
  const result=use(until(initial,1,catalog),bash,catalog);
  expect(result.events[1]).toMatchObject({attack:20,won:false});
});

it.each([
  ['edge','outOfBounds'],['terrain','notWalkable'],['occupied-ally','occupied'],['occupied-enemy','occupied'],
  ['uphill','unsafePushElevation'],['drop-two','unsafePushElevation'],
] as const)('rejects a %s destination before dice/action without chain or collision damage',(geometry,reason)=>{
  const catalog=selected(geometry), {initial,attack}=seeded(catalog,()=>true);
  const start=until(initial,1,catalog), original=structuredClone(start);
  expect(previewAbility(start,bash,catalog)).toEqual({ok:false,reason});
  expect(dispatch(start,bash,catalog)).toEqual({ok:false,reason});
  expect(start).toEqual(original);
  // The ordinary weapon action and original first die are still available.
  expect(use(start,punch,catalog).state.rng).toEqual(attack.rng);
});

it('allows a one-level drop and a defeated occupant but not an invalid, dead or allied target',()=>{
  const catalog=selected('drop-one'), {initial}=seeded(catalog,(a,b)=>a+8>b+3);
  const start=until(initial,1,catalog);
  expect(unit(use(start,bash,catalog).state,4).cell).toEqual({x:5,y:3});
  expect(dispatch(start,{...bash,target:{cell:{x:4,y:3}}},catalog)).toEqual({ok:false,reason:'wrongTargetKind'});
  expect(dispatch(start,{...bash,target:{unitId:3}},catalog)).toEqual({ok:false,reason:'sameSide'});
  expect(dispatch(start,{...bash,target:{unitId:8}},catalog)).toEqual({ok:false,reason:'missingTarget'});
  expect(dispatch(start,{...bash,target:{unitId:5}},catalog)).toEqual({ok:false,reason:'outOfRange'});
  expect(dispatch(until(initial,2,catalog),{...bash,unitId:2},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  const withDefeatedTarget={...start,units:start.units.map(row=>row.id===4?{...row,hp:0}:row)};
  expect(dispatch(withDefeatedTarget,bash,catalog)).toEqual({ok:false,reason:'targetDefeated'});

  const occupied=selected('occupied-enemy'), legal=seeded(occupied,(a,b)=>a+8>b+3);
  const before=until(legal.initial,1,occupied);
  const corpse={...before,units:before.units.map(row=>row.id===5?{...row,hp:0}:row)};
  const pushed=use(corpse,bash,occupied);
  expect(unit(pushed.state,4).cell).toEqual(unit(pushed.state,5).cell);
  expect(unit(pushed.state,5).hp).toBe(0);
});

it('rejects atomically if the second die cannot be drawn',()=>{
  const catalog=selected(), {initial}=seeded(catalog,()=>true), start=until(initial,1,catalog);
  const cursor=RULE_BOUNDS.cursor.max-1, counter=(cursor%UINT32_RANGE+RNG_WARMUP_DRAWS+1)%UINT32_RANGE;
  const exhausted={...start,rng:{words:[0,0,0,counter] as const,cursor}};
  const original=structuredClone(exhausted);
  expect(previewAbility(exhausted,bash,catalog).ok).toBe(true);
  expect(dispatch(exhausted,bash,catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(exhausted).toEqual(original);
});

it('hazard geometry: a won push fires the destination entry hook and the preview agrees',()=>{
  const catalog=selected('hazard'), {initial,attack,defense}=seeded(catalog,(a,b)=>a+8>b+3);
  const log:Command[]=[];
  const start=until(initial,1,catalog,log);
  const preview=previewAbility(start,bash,catalog); assert(preview.ok && 'kind' in preview && preview.kind==='drivingBash');
  expect(preview.push.hazard).toEqual({cell:{x:5,y:3},trigger:'entry',damage:2});
  expect(previewText(preview)).toContain('no direct damage · on a win, 2 terrain hazard damage on entry (before temporary HP absorption)');
  expect(previewText(preview)).not.toContain(' · no damage');
  const result=use(start,bash,catalog,log);
  const maxHp=catalog.enemies.goblin_grunt.stats.maxHp;
  expect(result.events).toEqual([
    {type:'abilityUsed',unitId:1,abilityId:DRIVING_BASH.id,target:{unitId:4}},
    {type:'pushContested',unitId:1,targetId:4,attack:attack.value,defense:defense.value,attackerPower:8,defenderPower:3,won:true},
    {type:'pushed',unitId:4,path:[{x:4,y:3},{x:5,y:3}]},
    {type:'terrainHazardTriggered',unitId:4,cell:{x:5,y:3},trigger:'entry',damage:2},
    {type:'damaged',unitId:4,damage:2,hp:maxHp-2},
  ]);
  expect(unit(result.state,4)).toMatchObject({cell:{x:5,y:3},hp:maxHp-2});
  expect(result.state.outcome).toBe('ongoing');
  const repeated=replayCommandSequence(initial,log,catalog);assert(repeated.ok);
  expect(repeated.state).toEqual(result.state);
});

it('hazard geometry: a lethal push settles the battle like any other defeat',()=>{
  const catalog=selected('hazard'), {initial}=seeded(catalog,(a,b)=>a+8>b+3);
  const start=until(initial,1,catalog);
  // The archer is already down; the grunt enters the spike tile at 2 HP and dies there.
  const weakened={...start,units:start.units.map(row=>row.id===5?{...row,hp:0}:row.id===4?{...row,hp:2}:row)};
  const result=use(weakened,bash,catalog);
  expect(result.events.map(e=>e.type)).toEqual(['abilityUsed','pushContested','pushed','terrainHazardTriggered','damaged','defeated','battleEnded']);
  expect(result.events.at(-1)).toMatchObject({type:'battleEnded',outcome:'playerWin'});
  expect(result.state.outcome).toBe('playerWin');
  expect(unit(result.state,4)).toMatchObject({hp:0,cell:{x:5,y:3}});
});

it('hazard geometry: a resisted push never touches the hazard tile',()=>{
  const catalog=selected('hazard'), {initial}=seeded(catalog,(a,b)=>a+8<=b+3);
  const start=until(initial,1,catalog);
  const result=use(start,bash,catalog);
  expect(result.events.map(e=>e.type)).toEqual(['abilityUsed','pushContested']);
  expect(unit(result.state,4).cell).toEqual({x:4,y:3});
});
