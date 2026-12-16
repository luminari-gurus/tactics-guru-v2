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
