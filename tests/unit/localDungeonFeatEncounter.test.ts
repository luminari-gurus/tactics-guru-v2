import { afterEach, assert, expect, it, vi } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { HERO_PROGRESSION } from '../../src/content/progression';
import type { ContentCatalog } from '../../src/content/types';
import { runEnemyTurn } from '../../src/domain/ai';
import { admitClassFeatCombatOption } from '../../src/domain/classFeatBattle';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { CLASS_FEAT_PROGRESSION_VERSION, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { clearedDungeonSlots, dungeonSeed } from '../../src/domain/dungeon';
import { decodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot, type LocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { progressHero } from '../../src/domain/progression';
import { dispatch } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { createDungeonStorage, createIsolatedDungeonProvisioningStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { localDungeonFeatAuthority, provisionLocalDungeonFeatTestRun } from '../../src/persistence/localDungeonFeatAuthority';
import { openLocalDungeonFeatTestEncounter } from '../../src/persistence/localDungeonFeatEncounter';
import { walkWitness } from '../helpers/dungeonFixtures';
import { playerDecision, rangerDecision } from '../helpers/playerPolicy';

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

function approach(snapshot: LocalDungeonFeatSnapshot) {
  const path: number[] = [];
  const entry = walkWitness({ ...snapshot.world, party: snapshot.party.map(hero =>
    progressHero(hero.heroId, hero.xp, hero.hp, dungeonContent.catalog)) }, destination => path.push(destination));
  return { path, entry };
}

type Encounter = NonNullable<ReturnType<typeof openLocalDungeonFeatTestEncounter>>;
function play(encounter: Encounter, decide: (state: BattleState, catalog: ContentCatalog, finishTargets: boolean) => Command = playerDecision) {
  const { catalog } = encounter;
  let state = encounter.initial;
  const commands: Command[] = [];
  for (let i=0; i<160 && state.outcome==='ongoing';i++) {
    const active = state.units.find(unit=>unit.id===state.initiative[state.activeIndex])!;
    if (active.side==='enemy') {
      const ai = runEnemyTurn(state,active.id,catalog); assert(ai.ok); state = ai.state;
    } else {
      const command=decide(state,catalog,true);
      const result=dispatch(state,command,catalog); assert(result.ok);
      commands.push(command); state = result.state;
    }
  }
  expect(state.outcome).not.toBe('ongoing');
  return {commands,state};
}

async function provision(dungeonSeed = seed) {
  const target=createIsolatedDungeonProvisioningStorage();
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,dungeonSeed,()=>true)).toBe('committed');
  const authority = () => localDungeonFeatAuthority(target.storage,scope,{localOnly:()=>true,
    option:(context,hero,id,featText)=>admitClassFeatCombatOption(context,context,dungeonContent.catalog,hero,id,featText)});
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
  expect(await choose('mage','class-feat:mage:frost-snare',2)).toEqual({ok:false,reason:'optionNotActive'});
  expect(await choose('mage','class-feat:mage:shield',2)).toEqual({ok:false,reason:'optionNotActive'});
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
