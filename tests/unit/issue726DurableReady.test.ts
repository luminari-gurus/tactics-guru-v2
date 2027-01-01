import { assert, expect, it } from 'vitest';
import { planFreshReady, enrollDisposableReady } from '../helpers/issue726DurableReady';
import { decodeClassFeatL10PlaytestSave } from '../../src/domain/classFeatL10PlaytestSave';

it('plans only a canonical fresh world with a durable revision and no imported progress',async()=>{
  const plan=planFreshReady('durable-ready-fixture',73);assert(plan);
  const read=decodeClassFeatL10PlaytestSave(plan.text);assert(read);
  expect(read.world).toMatchObject({phase:'ready',seed:73,revision:0,depth:1,activeBattle:null});
  expect(read.party.map(hero=>hero.xp)).toEqual([0,0,0]);
  expect(planFreshReady('durable-ready-fixture',73)).toEqual(plan);
  expect(planFreshReady('durable-ready-fixture',74)?.digest).not.toBe(plan.digest);
  expect(planFreshReady('durable-ready-fixture',-1)).toBeNull();
  expect(planFreshReady('!invalid',73)).toBeNull();
  expect(await enrollDisposableReady(true,'durable-ready-fixture',73)).toBe('closed');
});

it('derives canonical slot-three contact after three genuine legal steps',async()=>{
  const {planFixtureReadyApproach,planFixtureContact}=await import('../helpers/issue726DurableContact');
  const id='durable-ready-fixture', seed=73, steps=[25,26,46];
  const ready=planFixtureReadyApproach(id,seed,steps);assert(ready);
  expect(ready.revision).toBe(3);
  const read=decodeClassFeatL10PlaytestSave(ready.text);assert(read);
  expect(read.world.floors[0].position).toBe(46);
  expect(read.party.map(hero=>hero.xp)).toEqual([0,0,0]);
  const contact={id,depth:1,revision:3,destination:66};
  const active=await planFixtureContact(ready,contact);assert(active);
  expect(active.value).toMatchObject({originRevision:3,revision:4,entry:{origin:46,contact:66,slot:3}});
  expect(active.initial).toMatchObject({outcome:'ongoing',commandCount:0});
  expect(await planFixtureContact(ready,contact)).toEqual(active);
  for(const wrong of [{...contact,id:'wrong'},{...contact,depth:2},{...contact,revision:2},{...contact,destination:86}])
    expect(await planFixtureContact(ready,wrong)).toBeNull();
  expect(planFixtureReadyApproach(id,seed,[...steps,66])).toBeNull();
});

it('persists exactly one legal nonterminal command and excludes a legal terminal command',async()=>{
  const {planFixtureReadyApproach,planFixtureContact,planFixtureActiveCommand,planFixtureVictory}=await import('../helpers/issue726DurableContact');
  const {decodeClassFeatL10PlaytestActive,encodeClassFeatL10PlaytestActive}=await import('../../src/domain/classFeatL10PlaytestActive');
  const {canonical}=await import('../../src/domain/contentIdentity');
  const {dispatch}=await import('../../src/domain/turns');
  const {runEnemyTurn}=await import('../../src/domain/ai');
  const {previewMovement}=await import('../../src/domain/grid');
  const id='durable-ready-fixture';
  const ready=planFixtureReadyApproach(id,73,[25,26,46]);assert(ready);
  const frame=await planFixtureContact(ready,{id,depth:1,revision:3,destination:66});assert(frame);
  const {value,origin,descriptor}=frame;
  const start=await decodeClassFeatL10PlaytestActive(value.active,descriptor);assert(start);
  const unitId=start.state.initiative[start.state.activeIndex];
  const reach=previewMovement(start.state,unitId,start.catalog);assert(reach.ok);
  const move=reach.cells.find(cell=>cell.cost>0);assert(move);
  const command={type:'move',unitId,to:move.cell} as const;
  const planned=await planFixtureActiveCommand(frame,frame.text,command);assert(planned);
  const stored=JSON.parse(planned.text);
  expect(stored).toMatchObject({originRevision:3,revision:5});
  const restored=await decodeClassFeatL10PlaytestActive(stored.active,descriptor);assert(restored);
  expect(restored.commands).toEqual([command]);
  expect(restored.state).toMatchObject({rng:start.state.rng,commandCount:1});
  expect(restored.state.units.find(unit=>unit.id===unitId)?.cell).toEqual(move.cell);
  expect(await planFixtureActiveCommand(frame,canonical({...stored,revision:6}),command)).toBeNull();
  expect(await planFixtureActiveCommand(frame,canonical({...stored,originRevision:4}),command)).toBeNull();
  expect(await planFixtureActiveCommand(frame,planned.text,command)).toBeNull();

  const {slot,mapId,seed}=descriptor;
  let state=start.state, rolled=false;
  const commands:import('../../src/domain/types').Command[]=[];
  for(let i=0;i<200;i++) {
    const actor=state.units.find(u=>u.id===state.initiative[state.activeIndex])!;
    const wait={type:'endTurn',unitId:actor.id} as const;
    const turn=actor.side==='enemy'?runEnemyTurn(state,actor.id,start.catalog):{ok:true,commands:[wait]};
    assert(turn.ok);
    for(const next of turn.commands) {
      const result=dispatch(state,next,start.catalog);assert(result.ok);
      if(result.state.outcome!=='ongoing') {
        expect(result.state.outcome).toBe('playerLoss');
        expect(rolled).toBe(true);
        const active=await encodeClassFeatL10PlaytestActive({origin,encounter:{slot,mapId,seed},commands,active:state},descriptor);assert(active);
        const terminalSource=canonical({...value,revision:value.revision+commands.length,active});
        expect(await planFixtureActiveCommand(frame,terminalSource,next)).toBeNull();
        expect(await planFixtureVictory(frame,terminalSource,next)).toBeNull();
        return;
      }
      if(!rolled && result.state.rng.cursor>state.rng.cursor) {
        const active=await encodeClassFeatL10PlaytestActive({origin,encounter:{slot,mapId,seed},commands,active:state},descriptor);assert(active);
        const source=canonical({...value,revision:value.revision+commands.length,active});
        const advanced=await planFixtureActiveCommand(frame,source,next);assert(advanced);
        const persisted=await decodeClassFeatL10PlaytestActive(JSON.parse(advanced.text).active,descriptor);assert(persisted);
        expect(persisted.state.rng).toEqual(result.state.rng);
        expect(persisted.commands).toEqual([...commands,next]);
        rolled=true;
      }
      state=result.state;commands.push(next);
    }
  }
  throw Error('Fixture no longer reaches a legal terminal command');
});

it('projects one real contact victory as tagged XP, one ground loot record and one new revision',async()=>{
  const {planFixtureReadyApproach,planFixtureContact,planFixtureTerminalSource,planFixtureVictory}=await import('../helpers/issue726DurableContact');
  const {recordFixtureVictory}=await import('../helpers/issue726VictoryRoute');
  const {HERO_PROGRESSION}=await import('../../src/content/progression');
  const id='durable-ready-fixture';
  const ready=planFixtureReadyApproach(id,73,[25,26,46]);assert(ready);
  const frame=await planFixtureContact(ready,{id,depth:1,revision:3,destination:66});assert(frame);
  const recorded=await recordFixtureVictory(frame);assert(recorded);
  const active=await planFixtureTerminalSource(frame,recorded.commands);assert(active);
  expect(active.revision).toBe(4+recorded.commands.length);
  const victory=await planFixtureVictory(frame,active.text,recorded.command);assert(victory);
  expect(victory.revision).toBe(active.revision+1);
  const settled=decodeClassFeatL10PlaytestSave(victory.text);assert(settled);
  expect(settled.party.map(hero=>hero.xp)).toEqual([HERO_PROGRESSION.awards.vault,0,0]);
  expect(settled.party.map(hero=>hero.hp)).toEqual([24,0,0]);
  expect(settled.world).toMatchObject({id,phase:'ready',revision:victory.revision,activeBattle:null});
  const floor=settled.world.floors[0];
  expect(floor.exploration.cleared).toEqual([3]);
  expect(floor.loot).toEqual([expect.objectContaining({slot:3,cell:66,quantity:1,remaining:1})]);
  const {planFixtureChoice,planFixtureApproachFrom}=await import('../helpers/issue726DurableContact');
  const {approachLocalFeatEncounter}=await import('../helpers/localDungeonFeatJourney');
  const {decodeClassFeatL10PlaytestActive}=await import('../../src/domain/classFeatL10PlaytestActive');
  const request={mode:'local-dungeon',runId:id,revision:victory.revision,heroId:'fighter',earnedTier:2,candidateId:'class-feat:fighter:taunt'};
  for (const change of [{heroId:'mage'},{earnedTier:4},{revision:0},{runId:'wrong'},{candidateId:'class-feat:fighter:cleave'}])
    expect(await planFixtureChoice(victory,{...request,...change})).toBeNull();
  expect(await planFixtureChoice(active,request)).toBeNull();
  for(const option of ['taunt','second-wind']){
    const chosen=await planFixtureChoice(victory,{...request,candidateId:'class-feat:fighter:'+option});assert(chosen);
    const snapshot=decodeClassFeatL10PlaytestSave(chosen.text);assert(snapshot);
    expect(snapshot.world).toEqual({...settled.world,revision:victory.revision+1});
    expect(snapshot.party).toEqual(settled.party);
    expect(await planFixtureChoice(chosen,{...request,revision:chosen.revision})).toBeNull();
    assert(snapshot.world.phase==='ready');
    const {path}=approachLocalFeatEncounter({...snapshot,world:{...snapshot.world,phase:snapshot.world.phase}});
    const approach=planFixtureApproachFrom(chosen,path.slice(0,-1));assert(approach);
    const contact=await planFixtureContact(approach,{id,revision:approach.revision,depth:1,destination:path.at(-1)!});assert(contact);
    const resumed=await decodeClassFeatL10PlaytestActive(contact.value.active,contact.descriptor);assert(resumed);
    expect(path).toEqual([66,86,85]);
    expect(Object.hasOwn(resumed.catalog.abilities,'ability:taunt')).toBe(option==='taunt');
    expect(Object.hasOwn(resumed.catalog.abilities,'ability:second_wind')).toBe(option==='second-wind');
    expect(resumed.state).toEqual(contact.initial);
  }
  expect(await planFixtureVictory(frame,active.text,recorded.command)).toEqual(victory);
  expect(await planFixtureVictory(frame,victory.text,recorded.command)).toBeNull();
  expect(await planFixtureVictory(frame,frame.text,recorded.commands[0])).toBeNull();
});

it('encodes one legal defeat with no XP, loot or encounter completion',async()=>{
  const {planFixtureReadyApproach,planFixtureContact,planFixtureTerminalSource,planFixtureDefeat,planFixtureVictory}
    =await import('../helpers/issue726DurableContact');
  const {recordFixtureDefeat}=await import('../helpers/issue726VictoryRoute');
  const id='durable-ready-fixture';
  const ready=planFixtureReadyApproach(id,73,[25,26,46]);assert(ready);
  const frame=await planFixtureContact(ready,{id,depth:1,revision:3,destination:66});assert(frame);
  const recorded=await recordFixtureDefeat(frame);assert(recorded);
  const active=await planFixtureTerminalSource(frame,recorded.commands);assert(active);
  const defeated=await planFixtureDefeat(frame,active.text,recorded.command);assert(defeated);
  expect(defeated.revision).toBe(active.revision+1);
  const settled=decodeClassFeatL10PlaytestSave(defeated.text);assert(settled);
  const prior=decodeClassFeatL10PlaytestSave(ready.text);assert(prior);
  expect(settled.party).toEqual(prior.party.map(hero=>({...hero,hp:0})));
  expect(settled.world).toMatchObject({id,seed:73,phase:'defeat',revision:defeated.revision,activeBattle:null,battlefield:null,offer:null});
  const {validateFixtureBackup}=await import('../helpers/issue726DurableBackup');
  const {hashCanonical}=await import('../../src/domain/contentIdentity');
  // The actual tagged defeat is valid and independently pinned, but not ready.
  expect(hashCanonical(defeated.text)).toBe(defeated.digest);
  expect(validateFixtureBackup(defeated.text,{runId:id,seed:73,revision:defeated.revision,digest:defeated.digest})).toBe(false);
  expect(settled.world.floors).toEqual(prior.world.floors);
  expect(await planFixtureDefeat(frame,active.text,recorded.command)).toEqual(defeated);
  expect(await planFixtureDefeat(frame,defeated.text,recorded.command)).toBeNull();
  expect(await planFixtureVictory(frame,active.text,recorded.command)).toBeNull();
});

it('validates only exact tagged ready evidence for the deny-only backup witness',async()=>{
  const {readFileSync}=await import('node:fs');
  const {hashCanonical}=await import('../../src/domain/contentIdentity');
  const {validateFixtureBackup,attemptDisposableBackupRecovery,planIncompatibleReadyBackups}=await import('../helpers/issue726DurableBackup');
  const ready=planFreshReady('durable-ready-fixture',73);assert(ready);
  const {runId,seed,revision,digest}=ready, expected={runId,seed,revision,digest};
  expect(validateFixtureBackup(ready.text,expected)).toBe(true);
  for(const mismatch of [{...expected,runId:'foreign'},{...expected,seed:74},{...expected,revision:1},{...expected,digest:'wrong'}])
    expect(validateFixtureBackup(ready.text,mismatch)).toBe(false);
  const incompatible=planIncompatibleReadyBackups(runId,seed);
  expect(incompatible.map(candidate=>candidate.label)).toEqual(['ordinary ready','DEV format-1 ready']);
  for(const candidate of incompatible){
    expect(candidate.expected).toEqual({runId,seed,revision,digest:hashCanonical(candidate.text)});
    expect(validateFixtureBackup(candidate.text,candidate.expected),candidate.label).toBe(false);
  }
  // Retain the historical active-save and isolated ledger negatives as well.
  for(const name of ['legacy-capped-active-dungeon.json','class-feats-local-dungeon-v1.json']){
    const old=readFileSync('tests/fixtures/saves/issue-726/'+name,'utf8');
    expect(validateFixtureBackup(old,{...expected,digest:hashCanonical(old)})).toBe(false);
  }
  expect(await attemptDisposableBackupRecovery(true,expected)).toBe('closed');
});
