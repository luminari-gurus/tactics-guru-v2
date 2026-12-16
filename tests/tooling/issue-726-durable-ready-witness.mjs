// Run explicitly: node tests/tooling/issue-726-durable-ready-witness.mjs
// Uses a fresh browser context and an ephemeral loopback Vite server.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const server=await createServer({configFile:false,define:{__TG_DURABLE_READY_FIXTURE__:'true'},server:{host:'127.0.0.1',port:0}});
let browser;
try {
  await server.listen();
  const address=server.httpServer.address();
  assert(address && typeof address==='object');
  const origin='http://127.0.0.1:'+address.port;
  const fixture=origin+'/tests/fixtures/saves/issue-726/durable-ready.html';
  browser=await chromium.launch();
  const context=await browser.newContext();
  const first=await context.newPage(), second=await context.newPage();
  await Promise.all([first.goto(fixture), second.goto(fixture)]);
  const id='durable-ready-fixture', seed=73;
  const primary='tactics-guru:phaser:dungeon:primary:v1';
  const keys=page=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)));
  const start=(page,enabled=true)=>page.evaluate(async ({enabled,id,seed})=>
    (await import('/tests/helpers/issue726DurableReady.ts')).enrollDisposableReady(enabled,id,seed),{enabled,id,seed});
  const inspect=(page,expectedSeed=seed)=>page.evaluate(async ({id,seed})=>
    (await import('/tests/helpers/issue726DurableReady.ts')).inspectDisposableReady(id,seed),{id,seed:expectedSeed});

  assert.equal(await start(first,false),'closed');
  assert.deepEqual(await keys(first),{});
  for (const name of [primary+':writer',primary]) {
    await second.evaluate(name=>new Promise(resolve=>{
      navigator.locks.request(name,()=>new Promise(release=>{
        globalThis.releaseFixtureLock=release;
        resolve();
      }));
    }),name);
    assert.equal(await start(first),'unavailable');
    assert.deepEqual(await keys(first),{});
    await second.evaluate(()=>globalThis.releaseFixtureLock());
    // Wait for actual release, not timing.
    await second.evaluate(name=>navigator.locks.request(name,()=>{}),name);
  }

  const raced=await Promise.all([start(first),start(second)]);
  assert.equal(raced.filter(status=>status==='committed').length,1);
  assert(raced.some(status=>status==='occupied' || status==='unavailable'));
  const before=await keys(first);
  assert.deepEqual(Object.keys(before),[primary]);
  await first.reload();
  const read=await inspect(first);
  assert.equal(read?.runId,id);
  assert.equal(read?.seed,seed);
  assert.equal(read?.revision,0);
  assert.equal(read?.text,before[primary]);
  assert.equal(await inspect(first,seed+1),null);
  assert.equal(await start(first),'occupied');
  assert.deepEqual(await keys(first),before);

  const fixtureBytes=name=>readFileSync(new URL('../fixtures/saves/issue-726/'+name,import.meta.url),'utf8');
  for (const [key,value] of [
    [primary,fixtureBytes('legacy-capped-active-dungeon.json')],
    [primary,fixtureBytes('class-feats-local-dungeon-v1.json')],
    [primary,before[primary]+' '],
    ['tactics-guru:phaser:dungeon:backup:v1',before[primary]],
    [primary+':pending-playtime','pending'],
    ['tactics-guru:dungeon:ended:v1:'+id,'1'],
    ['tactics-guru:dungeon:replacement:v1:'+id,'pending'],
  ]) {
    await first.evaluate(({key,value})=>{localStorage.clear();localStorage.setItem(key,value);},{key,value});
    assert.equal(await start(first),'occupied');
    assert.equal(await inspect(first),null);
    assert.deepEqual(await keys(first),{[key]:value});
  }
  process.stdout.write('Disposable Chromium ready-slot witness passed: default off, both lock denials, two-tab claim, strict reload revision and byte preservation.\n');
  // Stage a reachable ready checkpoint after three real legal walk plans.
  // Only contact below is a durable runtime transition in this witness.
  await first.evaluate(()=>localStorage.clear());
  assert.equal(await start(first),'committed');
  const steps=[25,26,46], command={id,depth:1,revision:3,destination:66};
  const entry={id,seed,steps,command};
  await first.evaluate(async ({id,seed,steps,primary})=>{
    const module=await import('/tests/helpers/issue726DurableContact.ts');
    const ready=module.planFixtureReadyApproach(id,seed,steps);
    localStorage.setItem(primary,ready.text);
  },{...entry,primary});
  const beforeContact=await keys(first);
  const review=page=>page.evaluate(async ({id,seed,steps})=>{
    const module=await import('/tests/helpers/issue726DurableContact.ts');
    globalThis.fixtureContactOwner=await module.reviewDisposableContactOwner(id,seed,steps);
    return globalThis.fixtureContactOwner?.revision;
  },entry);
  for(const page of [first,second]) assert.equal(await review(page),3);
  const enter=(page,enabled=true,copy=false,command=entry.command)=>page.evaluate(async ({enabled,copy,command})=>{
    const module=await import('/tests/helpers/issue726DurableContact.ts');
    const owner=globalThis.fixtureContactOwner;
    return module.enterDisposableContact(enabled,copy?{...owner}:owner,command);
  },{enabled,copy,command});
  const reloadContact=(page,request=entry)=>page.evaluate(async ({id,seed,steps,command})=>
    (await import('/tests/helpers/issue726DurableContact.ts')).inspectDisposableContact(id,seed,steps,command),request);
  assert.equal(await enter(first,false),'closed');
  assert.equal(await enter(first,true,true),'closed');
  assert.equal(await enter(first,true,false,{...command,destination:86}),'invalid');
  await second.evaluate(name=>new Promise(resolve=>{
    navigator.locks.request(name,()=>new Promise(release=>{
      globalThis.releaseFixtureLock=release;resolve();
    }));
  }),primary);
  assert.equal(await enter(first),'unavailable');
  assert.deepEqual(await keys(first),beforeContact);
  await second.evaluate(()=>globalThis.releaseFixtureLock());
  await second.evaluate(name=>navigator.locks.request(name,()=>{}),primary);
  const contacts=await Promise.all([enter(first),enter(second)]);
  assert.equal(contacts.filter(status=>status==='committed').length,1);
  const loser=contacts[0]==='committed'?second:first;
  assert.equal(await enter(loser),'stale');
  const afterContact=await keys(first);
  assert.deepEqual(Object.keys(afterContact),[primary]);
  await first.reload();
  const reloaded=await reloadContact(first);
  assert.equal(reloaded?.value.originRevision,3);
  assert.equal(reloaded?.value.revision,4);
  assert.deepEqual(reloaded?.value.entry,{origin:46,contact:66,slot:3});
  assert.equal(reloaded?.initial.commandCount,0);
  assert.equal(reloaded?.text,afterContact[primary]);
  assert.equal(await reloadContact(first,{...entry,command:{...command,id:'foreign'}}),null);
  assert.equal(await reloadContact(first,{...entry,command:{...command,revision:2}}),null);
  assert.deepEqual(await keys(first),afterContact);
  for(const legacy of [fixtureBytes('legacy-capped-active-dungeon.json'),fixtureBytes('class-feats-local-dungeon-v1.json')]) {
    await loser.evaluate(({primary,legacy})=>localStorage.setItem(primary,legacy),{primary,legacy});
    assert.equal(await enter(loser),'stale');
    assert.equal(await reloadContact(loser),null);
    assert.deepEqual(await keys(loser),{[primary]:legacy});
  }
  process.stdout.write('Disposable Chromium contact witness passed: legal slot-three contact, two tabs one transition, revision 3→4 and exact active reload.\n');

} finally {
  await browser?.close();
  await server.close();
}
