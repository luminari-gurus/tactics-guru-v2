import { afterEach, assert, expect, it, vi } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { HERO_PROGRESSION } from '../../src/content/progression';
import { readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption } from '../../src/domain/classFeatBattle';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { CLASS_FEAT_PROGRESSION_VERSION, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { resolveBattlefield } from '../../src/domain/battlefield';
import { clearedDungeonSlots, dungeonSeed, floorMap, stepDungeon } from '../../src/domain/dungeon';
import { dungeonBiome, encounterBattleCatalog, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, selectDungeonEncounter } from '../../src/domain/dungeonEncounters';
import { neighbors, visit } from '../../src/domain/exploration';
import { progressHero } from '../../src/domain/progression';
import { decodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE, scopedMageShieldProfile } from '../../src/domain/mageShield';
import { previewAbility } from '../../src/domain/combat';
import { createDungeonStorage, createIsolatedDungeonProvisioningStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { localDungeonFeatTestChoiceAuthority, localDungeonFeatTestRevisions, provisionLocalDungeonFeatTestRun } from '../../src/persistence/localDungeonFeatAuthority';
import { openLocalDungeonFeatTestEncounter } from '../../src/persistence/localDungeonFeatEncounter';
import { approachLocalFeatEncounter as approach, descendLocalFeatJourney, playLocalFeatEncounter as play } from '../helpers/localDungeonFeatJourney';
import { mageDecision, playerDecision, rangerDecision } from '../helpers/playerPolicy';

const scope = { mode:'local-dungeon', policy:CLASS_FEAT_PROGRESSION_VERSION, runId:'earned-local-feats' } as const;
const seed = 34;
const { primary,backup } = DUNGEON_KEYS;
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});

function locks(atPrimary: () => void = () => {}) {
  const requests: string[] = [];
  vi.stubGlobal('navigator',{locks:{
    async request(name:string,options:unknown,invoke:(lock:object)=>unknown) {
      expect(options).toEqual({ifAvailable:true});
      requests.push(name);
      if (name===primary) atPrimary();
      return await invoke({name});
    },
  }});
  return requests;
}

async function provision(dungeonSeed = seed, choiceBase = () => dungeonContent.catalog) {
  const target=createIsolatedDungeonProvisioningStorage();
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,dungeonSeed,()=>true)).toBe('committed');
  const authority = () => {
    const choice=localDungeonFeatTestChoiceAuthority(target.storage,scope,{localOnly:()=>true,
      option:(context,hero,id,featText)=>admitClassFeatCombatOption({...scope,revision:context.revision},context,choiceBase(),hero,id,featText)});
    assert(choice);return choice;
  };
  async function read() {
    const text = target.inspectBytes().get(primary); assert(text);
    const loaded = decodeLocalDungeonFeatSnapshot(text,scope); assert(loaded);
    const source = await authority().read(); assert(source);
    const ledgers = decodeClassFeatSave(source.featText,source.context); assert(ledgers.ok);
    return {...loaded, source, ledgers:ledgers.ledgers, text};
  }
  return {target, read, authority};
}

it('earns resting XP and only selectable feats through real seeded wins from revision zero',async()=>{
  locks();
  const {target,read,authority}=await provision();
  for (let i=0;i<2;i++) {
    const before=await read(), {path,entry}=approach(before.snapshot);
    const encounter=openLocalDungeonFeatTestEncounter(target.storage,scope,before.source.checkpoint,path,()=>true); assert(encounter);
    const slot=entry.encounterEntry!.slot;
    expect(encounter.initial.seed).toBe(dungeonSeed(seed,1,'battle',slot));
    expect(encounter.initial.versions.content).not.toBe(entry.activeBattle!.versions.content);
    expect(encounter.catalog.abilities['ability:guarded_strike']).toBeDefined();
    expect(encounter.catalog.abilities['ability:high_shot']).toBeDefined();
    expect(encounter.catalog.abilities['ability:magic_missile']).toBeDefined();
    expect(encounter.catalog.abilities['ability:second_wind']).toBeUndefined();
    expect(encounter.catalog.abilities['ability:frost_snare']).toBeUndefined();
    const victory=play(encounter);
    expect(encounter.kind).toBe(i===0?'elite':'normal');
    expect(victory.state.outcome).toBe('playerWin');
    expect(target.inspectBytes().get(primary)).toBe(before.text);
    expect(await Promise.all([encounter.finish(victory.commands),encounter.finish(victory.commands)])).toEqual(['committed','stale']);
    const earned=await read();
    expect(target.inspectBytes().get(backup)).toBe(before.text);
    expect(decodeDungeon(earned.text).ok).toBe(false);
    expect(earned.snapshot.world).toMatchObject({revision:i+1,phase:'ready',activeBattle:null,battlefield:null,offer:null,
      stats:{movesTaken:entry.stats!.movesTaken}});
    const floor=earned.snapshot.world.floors[0];
    expect(clearedDungeonSlots(floor)).toContain(slot);
    expect(floor.loot!.at(-1)).toMatchObject({slot,cell:entry.encounterEntry!.contact,remaining:1});
    const xp=HERO_PROGRESSION.awards[encounter.kind];
    expect(earned.heroes.map(({heroId,hp,xp:total,maxHp,level},index)=>{
      const finalHp=victory.state.units.find(unit=>unit.defId===heroId)?.hp??0;
      return [total,hp, finalHp>0 ? before.heroes[index].xp+xp : before.heroes[index].xp,
        finalHp===0?0:level>before.heroes[index].level?maxHp:finalHp+Math.ceil((maxHp-finalHp)/4)];
    }).every(([xp,hp,expectedXp,expectedHp])=>xp===expectedXp && hp===expectedHp)).toBe(true);
    expect(earned.ledgers.every(ledger=>ledger.picks.length===0)).toBe(true);
    if (!i) expect(earned.ledgers.map(nextClassFeatOffer)).toEqual([null,null,null]);
    expect(await encounter.finish(victory.commands)).toBe('stale');
  }
  const earned=await read();
  expect(earned.ledgers.map(ledger=>nextClassFeatOffer(ledger)?.earnedTier)).toEqual([2,2,2]);
  const choose=(heroId:'fighter'|'ranger'|'mage',candidateId:string,revision:number)=>
    commitClassFeatChoice(authority(),{mode:scope.mode,runId:scope.runId,revision,heroId,earnedTier:2,candidateId});
  expect(await choose('mage','class-feat:mage:forged',2)).toEqual({ok:false,reason:'unknownCandidate'});
  expect(await choose('fighter','class-feat:fighter:second-wind',2)).toEqual({ok:true,revision:3});
  expect(await choose('ranger','class-feat:ranger:pinning-shot',2)).toEqual({ok:false,reason:'stale'});
  expect(await choose('ranger','class-feat:ranger:pinning-shot',3)).toEqual({ok:true,revision:4});
  const chosen=await read();
  expect(chosen.ledgers.map(ledger=>ledger.picks.map(pick=>pick.candidateId))).toEqual([
    ['class-feat:fighter:second-wind'],['class-feat:ranger:pinning-shot'],[],
  ]);
  expect(chosen.snapshot.party).toEqual(earned.snapshot.party);
  const next=openLocalDungeonFeatTestEncounter(target.storage,scope,chosen.source.checkpoint,approach(chosen.snapshot).path,()=>true);
  assert(next);
  expect(next.catalog.abilities['ability:second_wind']).toBeDefined();
  expect(next.catalog.abilities['ability:pinning_shot']).toBeDefined();
  expect(next.catalog.abilities['ability:taunt']).toBeUndefined();
  expect(next.catalog.abilities['ability:mark_target']).toBeUndefined();
  expect(next.catalog.abilities['ability:frost_snare']).toBeUndefined();
  let triedPin=false;
  const boss=play(next,(state,catalog)=>{
    const command=rangerDecision(state,catalog,{mark:true,pin:triedPin});
    triedPin ||= command.type==='useAbility' && command.abilityId==='ability:pinning_shot';
    return command;
  });
  expect(next.kind).toBe('boss');
  expect(boss.state.outcome).toBe('playerWin');
  expect(boss.commands.some(command=>command.type==='useAbility' && command.abilityId==='ability:pinning_shot')).toBe(true);
  expect(await next.finish(boss.commands)).toBe('committed');
  const afterBoss=await read();
  expect(afterBoss.snapshot.world.revision).toBe(5);
  expect(afterBoss.ledgers.map(ledger=>ledger.picks)).toEqual(chosen.ledgers.map(ledger=>ledger.picks));
  expect(afterBoss.ledgers[0].xp).toBe(175);
});

const magePair = [['class-feat:mage:frost-snare','ability:frost_snare'],[MAGE_SHIELD_CANDIDATE,MAGE_SHIELD.id]] as const;

it.each(magePair)('earns, saves and uses only %s from the actual isolated Dungeon authority',async(candidateId,abilityId)=>{
  let catalogForChoice=dungeonContent.catalog, onLock=()=>{};
  locks(()=>onLock());
  const {target,read,authority}=await provision(seed,()=>catalogForChoice);
  async function next() {
    const resting=await read();
    const path=approach(resting.snapshot).path;
    const battle=openLocalDungeonFeatTestEncounter(target.storage,scope,resting.source.checkpoint,path,()=>true);
    assert(battle);
    return battle;
  }
  const choice={mode:scope.mode,runId:scope.runId,heroId:'mage',earnedTier:2,candidateId} as const;
  expect(await commitClassFeatChoice(authority(),{...choice,revision:0})).toEqual({ok:false,reason:'noPendingPick'});
  for (const kind of ['elite','normal']) {
    const battle=await next();
    expect(battle.kind).toBe(kind);
    expect(battle.catalog.abilities['ability:frost_snare']).toBeUndefined();
    expect(battle.catalog.abilities[MAGE_SHIELD.id]).toBeUndefined();
    const victory=play(battle);expect(victory.state.outcome).toBe('playerWin');
    expect(await battle.finish(victory.commands)).toBe('committed');
  }
  const earned=await read(), context=earned.source.context;
  const catalog=dungeonContent.catalog;
  const missing={...catalog,abilities:{...catalog.abilities}};
  delete missing.abilities['ability:frost_snare'];
  const collision={...catalog,abilities:{...catalog.abilities,[MAGE_SHIELD.id]:MAGE_SHIELD}};
  for (const [id] of magePair) {
    expect(admitClassFeatCombatOption(context,context,catalog,'mage',id,earned.source.featText)).toBe('admitted');
    for(const incomplete of [missing,collision])
      expect(admitClassFeatCombatOption(context,context,incomplete,'mage',id,earned.source.featText)).toBe('unimplemented');
    expect(admitClassFeatCombatOption({...context,runId:'foreign'},context,catalog,'mage',id,earned.source.featText)).toBe('inactive');
  }
  expect(await commitClassFeatChoice(authority(),{...choice,revision:1})).toEqual({ok:false,reason:'stale'});
  expect(await commitClassFeatChoice(authority(),{...choice,runId:'foreign',revision:2})).toEqual({ok:false,reason:'scopeMismatch'});
  const beforeWrite=target.inspectBytes();
  onLock=()=>{catalogForChoice=candidateId===MAGE_SHIELD_CANDIDATE?missing:collision;};
  expect(await commitClassFeatChoice(authority(),{...choice,revision:2})).toEqual({ok:false,reason:'writeFailed'});
  expect(target.inspectBytes()).toEqual(beforeWrite);
  catalogForChoice=catalog;onLock=()=>{};
  expect(await commitClassFeatChoice(authority(),{...choice,revision:2})).toEqual({ok:true,revision:3});
  const chosen=await read();
  const other=magePair.find(([id])=>id!==candidateId)!;
  expect(await commitClassFeatChoice(authority(),{...choice,candidateId:other[0],revision:3})).toEqual({ok:false,reason:'noPendingPick'});
  expect(chosen.ledgers[2].picks).toEqual([{earnedTier:2,candidateId}]);
  expect(chosen.snapshot.party).toEqual(earned.snapshot.party);
  expect(target.inspectBytes().get(backup)).toBe(earned.text);

  const boss=await next();
  expect(boss.catalog.abilities[abilityId]?.requiredLevel).toBe(2);
  expect(boss.catalog.abilities[other[1]]).toBeUndefined();
  expect(boss.catalog.abilities['ability:magic_missile']).toMatchObject({casterLevel:2,rangeMin:1,rangeMax:5});
  if(abilityId===MAGE_SHIELD.id) {
    expect(scopedMageShieldProfile(boss.catalog)).toBe(MAGE_SHIELD);
    expect(readBattleState(boss.initial,{...boss.catalog}).ok).toBe(false);
    expect(Object.isFrozen(boss.catalog.maps[boss.initial.mapId].cells[0])).toBe(true);
    expect(Reflect.set(boss.catalog.heroes.mage.stats,'armorClass',0)).toBe(false);
  }
  let used=false;
  const victory=play(boss,(state,scoped)=>{
    if (abilityId===MAGE_SHIELD.id && !used) {
      const unitId=state.initiative[state.activeIndex];
      const cast={type:'useAbility',unitId,abilityId,target:{unitId}} as const;
      if(previewAbility(state,cast,scoped).ok) {used=true;return cast;}
    }
    const command=abilityId==='ability:frost_snare'?mageDecision(state,scoped,used):playerDecision(state,scoped,true);
    used ||= command.type==='useAbility' && command.abilityId===abilityId;
    return command;
  });
  expect(used).toBe(true);
  expect(victory.state.outcome).toBe('playerWin');
  expect(await boss.finish(victory.commands)).toBe('committed');
  const finished=await read();
  expect(finished.snapshot.world.revision).toBe(4);
  expect(finished.ledgers[2].picks).toEqual(chosen.ledgers[2].picks);
});

it('cannot mint XP from unbound storage, forged commands, loss, stale scope, or revoked admission',async()=>{
  const requests=locks(), {target,read}=await provision(17), start=await read();
  const { path }=approach(start.snapshot);
  const open=(grant?:()=>boolean)=>openLocalDungeonFeatTestEncounter(target.storage,scope,start.source.checkpoint,path,grant);
  expect(open()).toBeNull();
  expect(open(()=>false)).toBeNull();
  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,'wrong',path,()=>true)).toBeNull();
  expect(openLocalDungeonFeatTestEncounter(target.storage,{...scope,runId:'foreign'},start.source.checkpoint,path,()=>true)).toBeNull();
  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,start.source.checkpoint,[Number.NaN],()=>true)).toBeNull();
  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,start.source.checkpoint,path.slice(0,-1),()=>true)).toBeNull();
  const seeded=createIsolatedDungeonProvisioningStorage(target.inspectBytes());
  expect(openLocalDungeonFeatTestEncounter(seeded.storage,scope,start.source.checkpoint,path,()=>true)).toBeNull();
  const initialized=createIsolatedDungeonProvisioningStorage();
  const generic=initialized.storage.encodedRevisions(text=>text===start.text?{
    id:scope.runId, seed:17, revision:0, state:start.snapshot,
  }:null);
  expect(await generic.initialize(start.text,()=>true)).toBe('committed');
  expect(generic.read()?.checkpoint).toBe(start.source.checkpoint);
  expect(openLocalDungeonFeatTestEncounter(initialized.storage,scope,start.source.checkpoint,path,()=>true)).toBeNull();
  const getItem=vi.fn(()=>start.text);
  const ordinary=createDungeonStorage(()=>({getItem,setItem:vi.fn(),removeItem:vi.fn()}));
  expect(openLocalDungeonFeatTestEncounter(ordinary,scope,start.source.checkpoint,path,()=>true)).toBeNull();
  expect(getItem).not.toHaveBeenCalled();

  let approved=true;
  const encounter=open(()=>approved); assert(encounter);
  vi.stubEnv('DEV',false);
  expect(open(()=>true)).toBeNull();
  expect(await encounter.finish([])).toBe('notAdmitted');
  vi.unstubAllEnvs();
  const plan=play(encounter);
  expect(plan.state.outcome).toBe('playerWin');
  expect(plan.state.units.find(unit=>unit.defId==='mage')?.hp).toBe(0);
  expect(await encounter.finish({...plan.state})).toBe('invalidVictory');
  expect(await encounter.finish(plan.commands.slice(0,-1))).toBe('invalidVictory');
  expect(await encounter.finish([...plan.commands,plan.commands[0]])).toBe('invalidVictory');
  const loss=play(encounter,state=>({type:'endTurn',unitId:state.initiative[state.activeIndex]}));
  expect(loss.state.outcome).toBe('playerLoss');
  expect(await encounter.finish(loss.commands)).toBe('invalidVictory');
  expect(requests).toEqual([primary+':writer',primary,primary+':writer',primary]);
  const revokedRequests=locks(()=>{approved=false;});
  expect(await encounter.finish(plan.commands)).toBe('failed');
  expect(revokedRequests).toEqual([primary+':writer',primary]);
  expect(target.inspectBytes()).toEqual(new Map([[primary,start.text]]));
  approved=true;
  locks();
  Reflect.set(encounter.initial.units[0],'hp',0); // A caller's preview cannot rewrite private adjudication state.
  Reflect.set(encounter.catalog.abilities,'ability:magic_missile',undefined);
  expect(await encounter.finish(plan.commands)).toBe('committed');
  expect((await read()).snapshot.party.find(hero=>hero.heroId==='mage')).toMatchObject({hp:0,xp:0});
});

it('does not open a newly generated floor that repeats a valid saved source biome',async()=>{
  const requests=locks(), {target,read}=await provision(), start=await read();
  const writer=localDungeonFeatTestRevisions(target.storage,scope); assert(writer);
  const floor=start.snapshot.world.floors[0], policy=OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY;
  const nextBiome=dungeonBiome(seed,2,policy), map=floorMap(floor.descriptor);
  const origin=neighbors(floor.descriptor.downstairs,map.width,map.height).find(cell=>map.cells[cell]); assert(origin!==undefined);
  const cleared=floor.descriptor.encounters.map((_,slot)=>slot);
  const ready={...floor,position:origin,completed:cleared.length,
    exploration:visit({...floor.exploration,cleared},origin,map)};

  // The reader accepts saved encounter definitions, not a fresh reroll.
  const selectionSeed=Array.from({length:100},(_,candidate)=>candidate)
    .find(candidate=>dungeonBiome(candidate,1,policy)===nextBiome);
  assert(selectionSeed!==undefined);
  const encounters=cleared.map(slot=>{
    const selection=selectDungeonEncounter(selectionSeed,1,slot,policy);
    const result=resolveBattlefield(selection.encounter,dungeonSeed(seed,1,'battle',slot),encounterBattleCatalog(selection));
    assert(result.ok);
    return {selection,battlefield:result.descriptor};
  });
  const repeated={...ready,descriptor:{...ready.descriptor,biome:`${nextBiome}-v1` as const,encounters}};
  expect(ready.descriptor.biome).not.toBe(repeated.descriptor.biome);

  const revision=1, feats=encodeClassFeatSave(start.ledgers,{...start.source.context,revision}); assert(feats.ok);
  const world={...start.snapshot.world,floors:[repeated],revision};
  const candidate=encodeLocalDungeonFeatSnapshot({...start.snapshot,world,featText:feats.text},scope); assert(candidate);
  expect(await writer.commit(start.source.checkpoint,()=>candidate,()=>true)).toBe('committed');
  const stored=await read(), savedBytes=target.inspectBytes(), beforeRequests=requests.length;
  expect(stored.snapshot.world.floors[0].descriptor.biome).toBe(repeated.descriptor.biome);
  const ordinary={...stored.snapshot.world,party:stored.snapshot.party.map(row=>progressHero(row.heroId,row.xp,row.hp,dungeonContent.catalog))};
  expect(stepDungeon(ordinary,{id:ordinary.id,depth:1,revision,destination:floor.descriptor.downstairs}))
    .toEqual({ok:false,reason:'invalidBiomeProgression'});

  const valid={...stored.snapshot,world:{...stored.snapshot.world,floors:[ready]}};
  const stairs=descendLocalFeatJourney(valid), path=[...stairs.path,...approach(stairs.snapshot).path];
  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,stored.source.checkpoint,path,()=>true)).toBeNull();
  expect(requests).toHaveLength(beforeRequests);
  expect(target.inspectBytes()).toEqual(savedBytes);
});
