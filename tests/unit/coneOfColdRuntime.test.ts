import { assert, expect, it, vi } from 'vitest';
import { issueConeOfColdDevWitness } from '../../src/app/coneOfColdDevWitness';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility } from '../../src/domain/combat';
import { CONE_OF_COLD, CONE_OF_COLD_CANDIDATE, scopedConeOfColdProfile } from '../../src/domain/coneOfCold';
import { REPLAY_FORMAT_VERSION } from '../../src/domain/constants';
import { FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { FIREBALL_CANDIDATE } from '../../src/domain/fireball';
import { ICE_STORM_CANDIDATE } from '../../src/domain/iceStorm';
import { MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { createBattle, dispatch, replayBattle } from '../../src/domain/turns';
import type { BattleEvent, BattleState, Command } from '../../src/domain/types';
import { BattleLog, serializeBattleLog } from '../../src/ui/battleLog';
import { displayName, eventText } from '../../src/ui/hud';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
import { runContext } from '../helpers/runItemFixtures';

const scope={policy:CLASS_FEAT_PROGRESSION_VERSION,mode:'local-dungeon',runId:'cone-witness',revision:10} as const;
const mapId='map:forest_ruins';
const cast={type:'useAbility',unitId:3,abilityId:CONE_OF_COLD.id,target:{cell:{x:2,y:2}}} as const;
const content=runContext.catalog, map=content.maps[mapId];
const spawns:MapRecord['spawns']=[
  {id:1,side:'heroes',unitId:'fighter',x:3,y:2},
  {id:2,side:'heroes',unitId:'ranger',x:1,y:5},
  {id:3,side:'heroes',unitId:'mage',x:1,y:2},
  {id:4,side:'enemies',unitId:'goblin_grunt',x:3,y:1},
  {id:5,side:'enemies',unitId:'goblin_grunt',x:5,y:5},
];
const base=(blocked=false):ContentCatalog=>({...content,maps:{...content.maps,[mapId]:{...map,spawns,cells:map.cells.map(tile=>
  ({...tile,elevation:0,terrainId:blocked&&tile.x===2&&tile.y===2?'forest':'grass'}))}}});

function checkpoint(selected=true) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='mage'?1800:0,hp:12}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const saved=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='mage'?[
    {earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE},
    {earnedTier:6,candidateId:FIREBALL_CANDIDATE},{earnedTier:8,candidateId:ICE_STORM_CANDIDATE},
    ...(selected?[{earnedTier:10 as const,candidateId:CONE_OF_COLD_CANDIDATE}]:[]),
  ]:[]})),context);
  assert(saved.ok);
  const admission={...scope,checkpoint:'cone-selected-synthetic'};
  return {admission,source:{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:saved.text,party} as const};
}
const active=(state:BattleState)=>state.initiative[state.activeIndex];
function fixture(blocked=false, terminal=false) {
  const {admission,source}=checkpoint();
  const authored=base(blocked), grid=authored.maps[mapId];
  const provided=terminal?{...authored,maps:{...authored.maps,[mapId]:{...grid,spawns:grid.spawns.slice(0,-1)}},
    enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,
      stats:{...authored.enemies.goblin_grunt.stats,maxHp:1}}}}:authored;
  const scoped=issueConeOfColdDevWitness(admission,source,provided);assert(scoped);
  const {catalog}=scoped;
  const fresh=createBattle(mapId,19,catalog);assert(fresh.ok);
  const {state:initial}=fresh, history:Command[]=[], events:BattleEvent[]=[];
  const step=(state:BattleState,command:Command)=>{
    const next=dispatch(state,command,catalog);assert(next.ok,JSON.stringify(next));
    expect(readBattleState(next.state,catalog).ok).toBe(true);
    history.push(command);events.push(...next.events);
    return next.state;
  };
  let ready=initial;
  while(active(ready)!==3)ready=step(ready,{type:'endTurn',unitId:active(ready)});
  return {catalog,initial,ready,history,events,step};
}

it('admits only an exactly issued selected fixture and never supplies board controls',()=>{
  const {admission,source}=checkpoint(), pending=checkpoint(false), authored=base();
  expect(projectClassFeatBattle(admission,source,authored)).toBeNull();
  expect(issueConeOfColdDevWitness(pending.admission,pending.source,authored)).toBeNull();
  expect(admitClassFeatCombatOption(pending.admission,pending.source.context,authored,'mage',CONE_OF_COLD_CANDIDATE,pending.source.featText)).not.toBe('admitted');
  expect(issueConeOfColdDevWitness({...admission,checkpoint:'different'},source,authored)).toBeNull();
  expect(issueConeOfColdDevWitness(admission,{...source,hasActiveBattle:true},authored)).toBeNull();
  expect(issueConeOfColdDevWitness({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},authored)).toBeNull();
  const {catalog,ready}=fixture();
  expect(scopedConeOfColdProfile(catalog)).toBe(CONE_OF_COLD);
  const unissued={...authored,abilities:{...authored.abilities,[CONE_OF_COLD.id]:structuredClone(CONE_OF_COLD)}};
  expect(createBattle(mapId,19,unissued)).toEqual({ok:false,reason:'invalidState'});
  expect(dispatch(ready,cast,{...catalog})).toEqual({ok:false,reason:'malformedCommand'});
  expect(scopedConeOfColdProfile({...catalog})).toBeNull();
  const ordinary=createBattle(mapId,19,authored);assert(ordinary.ok);
  expect(dispatch(ordinary.state,cast,authored)).toEqual({ok:false,reason:'malformedCommand'});
  const s=new BattleSession(catalog,ready,ready.seed,undefined,true);
  expect(ownedAbilities(s).map(a=>a.id)).not.toContain(CONE_OF_COLD.id);
  expect(actionCommand(s,CONE_OF_COLD.id,cast.target.cell)).toBeNull();
});

it('uses one action and shared cold pool, emits ordered Reflex saves, and replays the exact accepted trace',()=>{
  const {catalog,initial,ready,history,events,step}=fixture();
  const before=structuredClone(ready), planned=previewAbility(ready,cast,catalog);
  expect(planned).toMatchObject({ok:true,kind:'coneOfCold',dc:13,damageDice:6,damageType:'cold',
    targets:[{unitId:1,side:'player'},{unitId:4,side:'enemy'}]});
  expect(ready).toEqual(before);
  const start=events.length, next=step(ready,cast), burst=events.slice(start);
  expect(next.rng.cursor-ready.rng.cursor).toBe(8);
  expect(next.units.find(unit=>unit.id===3)).toMatchObject({hp:ready.units.find(unit=>unit.id===3)!.hp,hasMoved:false,
    hasActed:true,coneOfColdCastRound:ready.round});
  expect(burst.map(e=>e.type).slice(0,2)).toEqual(['abilityUsed','coneOfColdBurst']);
  expect(burst.filter(e=>e.type==='saveRolled').map(e=>[e.unitId,e.saveKind,e.dc])).toEqual([[1,'reflex',13],[4,'reflex',13]]);
  expect(burst.filter(e=>e.type==='damaged').map(e=>[e.unitId,e.damageType])).toEqual([[1,'cold'],[4,'cold']]);
  expect(next.commandCount).toBe(ready.commandCount+1);
  const moved=step(next,{type:'move',unitId:3,to:{x:2,y:2}});
  expect(moved.units.find(unit=>unit.id===3)).toMatchObject({hasMoved:true,hasActed:true});
  let following=moved;
  do { following=step(following,{type:'endTurn',unitId:active(following)}); } while(active(following)!==3);
  expect(dispatch(following,{...cast,target:{cell:{x:3,y:2}}},catalog)).toEqual({ok:false,reason:'useExhausted'});
  expect(replayBattle({format:REPLAY_FORMAT_VERSION,versions:initial.versions,initial,commands:history},catalog))
    .toEqual({ok:true,state:following,events});
});

it('does not mutate or spend a die for illegal scope, direction, actor, terrain or action state',()=>{
  const {catalog,ready,step}=fixture(true), before=structuredClone(ready);
  expect(dispatch(ready,cast,catalog)).toEqual({ok:false,reason:'blockedBlastCenter'});
  expect(dispatch(ready,{...cast,target:{cell:{x:2,y:3}}},catalog)).toEqual({ok:false,reason:'outOfRange'});
  expect(dispatch(ready,{...cast,target:{unitId:4}},catalog)).toEqual({ok:false,reason:'malformedCommand'});
  expect(ready).toEqual(before);
  const next=step(ready,{type:'endTurn',unitId:3}), actor=next.units.find(unit=>unit.id===active(next))!;
  const impossible={...cast,unitId:actor.id,target:{cell:{x:actor.cell.x+1,y:actor.cell.y}}};
  expect(dispatch(next,impossible,catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  const forged={...ready,units:ready.units.map(unit=>unit.id===3?{...unit,coneOfColdCastRound:ready.round}:unit)};
  expect(readBattleState(forged,catalog)).toEqual({ok:false,reason:'invalidState'});
  vi.stubEnv('DEV',false);
  try {
    const {admission,source}=checkpoint();
    expect(issueConeOfColdDevWitness(admission,source,base())).toBeNull();
  } finally { vi.unstubAllEnvs(); }
});

it('clears encounter-scoped use on a terminal burst and does not leave a lingering area',()=>{
  const {ready,step,events}=fixture(false,true);
  const ended=step(ready,cast);
  expect(ended.outcome).toBe('playerWin');
  expect(ended.units.find(unit=>unit.id===3)).not.toHaveProperty('coneOfColdCastRound');
  expect(events.at(-1)).toEqual({type:'battleEnded',outcome:'playerWin'});
  expect(events.filter(event=>event.type==='coneOfColdBurst')).toHaveLength(1);
});

it('exports the actual shared cold roll once, before the individual saves and damage',()=>{
  const {ready,step,events}=fixture(), start=events.length;
  step(ready,cast);
  const trace=events.slice(start), shared=trace.find(event=>event.type==='coneOfColdBurst');assert(shared);
  const log=new BattleLog(ready,false,displayName,eventText);
  log.append(ready,trace);
  const {groups}=JSON.parse(serializeBattleLog(log.snapshot(),{commit:'test',dirty:false},ready.versions));
  const {entries}=groups.at(-1);
  expect(entries.map((entry:{type:string})=>entry.type)).toEqual(trace.map(event=>event.type));
  expect(entries.filter((entry:{type:string})=>entry.type==='coneOfColdBurst')).toEqual([{
    type:'coneOfColdBurst',text:`Mage #3 rolls ${shared.damage} cold before saves`,
    unit:{id:3,name:'Mage #3'},result:{cells:shared.cells,dice:shared.dice,damage:shared.damage},
  }]);
});
