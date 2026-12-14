import { FALSE_LIFE } from '../../src/domain/falseLife';
import { previewAbility } from '../../src/domain/combat';
import { playerDecision } from '../helpers/playerPolicy';
import { readFileSync } from 'node:fs';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { admitClassFeatCombatOption } from '../../src/domain/classFeatBattle';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { CLASS_FEAT_PROGRESSION_VERSION } from '../../src/domain/classFeatProgression';
import { hashCanonical } from '../../src/domain/contentIdentity';
import type { HeroId } from '../../src/content/types';
import { createIsolatedDungeonProvisioningStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { localDungeonFeatTestChoiceAuthority, localDungeonFeatTestRevisions, provisionLocalDungeonFeatTestRun }
  from '../../src/persistence/localDungeonFeatAuthority';
import type { LocalFeatTestGrant } from '../../src/persistence/localDungeonFeatAuthority';
import { openLocalDungeonFeatL10EarnTestEncounter, openLocalDungeonFeatTestEncounter } from '../../src/persistence/localDungeonFeatEncounter';
import { approachLocalFeatEncounter, descendLocalFeatJourney, playLocalFeatEncounter } from '../helpers/localDungeonFeatJourney';

afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'dev-party-test'} as const;

it('replays the real XP-zero receipt to the ordinary cap and continues natural encounters only in the separate DEV witness',async()=>{
  vi.stubGlobal('navigator',{locks:{request:async(name:string,_:unknown,fn:(lock:object)=>unknown)=>await fn({name})}});
  const receipt=JSON.parse(readFileSync('tests/fixtures/encounters/mage-l8-seed73.json','utf8')) as {
    seed:number;choices:{candidateId:string;revision:number}[];
    battles:{path:number[];commands:unknown;seed:number;kind:string;revision:number;digest:string}[];
  };
  const grant:LocalFeatTestGrant=(expected,seed)=>expected.runId===scope.runId && seed===receipt.seed;
  const {storage,inspectBytes}=createIsolatedDungeonProvisioningStorage();
  expect(await provisionLocalDungeonFeatTestRun(storage,scope,receipt.seed,grant)).toBe('committed');
  const writer=localDungeonFeatTestRevisions(storage,scope), authority=localDungeonFeatTestChoiceAuthority(storage,scope,{
    localOnly:()=>true,option:(context,hero,id,text)=>admitClassFeatCombatOption(context,context,dungeonContent.catalog,hero,id,text),
  });
  assert(writer && authority);
  expect(writer.read()?.state.party.map(hero=>hero.xp)).toEqual([0,0,0]);
  for (const row of receipt.battles) {
    const prior=writer.read();assert(prior);
    const encounter=openLocalDungeonFeatTestEncounter(storage,scope,prior.checkpoint,row.path,grant);assert(encounter);
    expect([encounter.initial.seed,encounter.kind]).toEqual([row.seed,row.kind]);
    expect(await encounter.finish(row.commands)).toBe('committed');
    expect(hashCanonical(inspectBytes().get(DUNGEON_KEYS.primary)!)).toBe(row.digest);
    for (const {candidateId,revision} of receipt.choices) {
      if (revision!==writer.read()?.revision) continue;
      const heroId=candidateId.split(':')[1] as HeroId;
      const earnedTier=({shield:2,'false-life':4,'mark-target':2,'point-blank-shot':4,manyshot:6} as Record<string,2|4|6>)[candidateId.split(':')[2]];
      expect((await commitClassFeatChoice(authority,{mode:scope.mode,runId:scope.runId,heroId,revision,candidateId,earnedTier})).ok).toBe(true);
    }
  }
  const prior=writer.read();assert(prior);
  expect(prior.state.world.depth).toBe(6);
  expect(prior.state.party.map(hero=>hero.xp)).toEqual([0,1400,1400]);
  const descending=descendLocalFeatJourney(prior.state);
  const {path,entry}=approachLocalFeatEncounter(descending.snapshot);
  const route=[...descending.path,...path], bytes=[...inspectBytes()];
  expect(openLocalDungeonFeatTestEncounter(storage,scope,prior.checkpoint,route,grant)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(storage,scope,'stale',route,grant)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(storage,scope,prior.checkpoint,route,()=>false)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(createIsolatedDungeonProvisioningStorage().storage,scope,prior.checkpoint,route,grant)).toBeNull();
  vi.stubEnv('DEV',false);
  expect(openLocalDungeonFeatL10EarnTestEncounter(storage,scope,prior.checkpoint,route,grant)).toBeNull();
  vi.stubEnv('DEV',true);
  const next=openLocalDungeonFeatL10EarnTestEncounter(storage,scope,prior.checkpoint,route,grant);assert(next);
  expect(entry.depth).toBe(7);
  expect(next.initial.seed).toBe(entry.activeBattle?.seed);
  expect([...inspectBytes()]).toEqual(bytes);
  expect(await next.finish([])).toBe('invalidVictory');
  expect([...inspectBytes()]).toEqual(bytes);
  const won=playLocalFeatEncounter(next);
  expect(won.state.outcome).toBe('playerWin');
  expect(await next.finish(won.commands)).toBe('committed');
  expect(writer.read()?.state.world.depth).toBe(7);
  const nextBattles=[['normal',804506558,7],['boss',1767829335,7],['normal',3725186671,8],
    ['vault',2542770248,8],['elite',3517218053,8],['boss',2140101868,8]] as const;
  for (const [kind,seed,depth] of nextBattles) {
    const read=writer.read();assert(read);
    const floor=read.state.world.floors.at(-1)!;
    const descending=floor.completed===3 && read.state.world.depth===7 ? descendLocalFeatJourney(read.state) :
      {path:[],snapshot:read.state};
    const route=[...descending.path,...approachLocalFeatEncounter(descending.snapshot).path];
    const battle=openLocalDungeonFeatL10EarnTestEncounter(storage,scope,read.checkpoint,route,grant);assert(battle);
    expect([battle.kind,battle.initial.seed,descending.snapshot.world.depth]).toEqual([kind,seed,depth]);
    let used=false;
    const played=playLocalFeatEncounter(battle,(state,catalog,finish)=>{
      const unit=state.units.find(u=>u.id===state.initiative[state.activeIndex])!;
      if(!used && unit.defId==='mage' && unit.hp<25) {
        const command={type:'useAbility',abilityId:FALSE_LIFE.id,unitId:unit.id,target:{unitId:unit.id}} as const;
        if(previewAbility(state,command,catalog).ok){used=true;return command;}
      }
      return playerDecision(state,catalog,finish);
    });
    expect(played.state.outcome).toBe('playerWin');
    expect(await battle.finish(played.commands)).toBe('committed');
  }
  const final=writer.read();assert(final);
  expect(final.state.world.depth).toBe(8);
  expect(final.state.party.map(hero=>[hero.xp,hero.hp])).toEqual([[0,0],[1820,57],[1820,47]]);
  const afterL10=descendLocalFeatJourney(final.state);
  expect(afterL10.snapshot.world.depth).toBe(9);
  const contact=approachLocalFeatEncounter(afterL10.snapshot);
  const postPickRoute=[...afterL10.path,...contact.path], finalBytes=[...inspectBytes()];
  expect(openLocalDungeonFeatTestEncounter(storage,scope,final.checkpoint,postPickRoute,grant)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(storage,scope,final.checkpoint,postPickRoute,grant)).toBeNull();
  expect([...inspectBytes()]).toEqual(finalBytes);
},20_000);
