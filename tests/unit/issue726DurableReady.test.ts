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
