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
  const contactDisplay=loser===first?second:first;
  await contactDisplay.reload();
  const reloaded=await reloadContact(contactDisplay);
  assert.equal(reloaded?.value.originRevision,3);
  assert.equal(reloaded?.value.revision,4);
  assert.deepEqual(reloaded?.value.entry,{origin:46,contact:66,slot:3});
  assert.equal(reloaded?.initial.commandCount,0);
  assert.equal(reloaded?.text,afterContact[primary]);
  assert.equal(await reloadContact(first,{...entry,command:{...command,id:'foreign'}}),null);
  assert.equal(await reloadContact(first,{...entry,command:{...command,revision:2}}),null);
  assert.deepEqual(await keys(first),afterContact);
  const moveProof=await contactDisplay.evaluate(async ({id,seed,steps,command})=>{
    const module=await import('/tests/helpers/issue726DurableContact.ts');
    const {hashCanonical}=await import('/src/domain/contentIdentity.ts');
    const {previewMovement}=await import('/src/domain/grid.ts');
    const {decodeClassFeatL10PlaytestActive}=await import('/src/domain/classFeatL10PlaytestActive.ts');
    const frame=await module.planFixtureContact(module.planFixtureReadyApproach(id,seed,steps),command);
    const restored=await decodeClassFeatL10PlaytestActive(frame.value.active,frame.descriptor);
    const unitId=restored.state.initiative[restored.state.activeIndex];
    const target=previewMovement(restored.state,unitId,restored.catalog).cells.find(cell=>cell.cost>0);
    const intent={type:'move',unitId,to:target.cell};
    const planned=await module.planFixtureActiveCommand(frame,frame.text,intent);
    return {before:{digest:hashCanonical(frame.text),revision:frame.value.revision},
      after:{digest:planned.digest,revision:planned.revision},intent};
  },entry);
  const activeReview=(page,expected)=>page.evaluate(async ({request,expected})=>{
    const module=await import('/tests/helpers/issue726DurableContact.ts');
    const loaded=await module.inspectDisposableActive({runId:request.id,seed:request.seed,steps:request.steps,contact:request.command,expected});
    globalThis.fixtureActiveOwner=loaded?.owner;
    return loaded && {state:loaded.state,commands:loaded.commands};
  },{request:entry,expected});
  for(const page of [first,second]) assert.equal((await activeReview(page,moveProof.before))?.state.commandCount,0);
  const commitMove=(page,enabled=true,copy=false)=>page.evaluate(async ({intent,enabled,copy})=>{
    const module=await import('/tests/helpers/issue726DurableContact.ts');
    const owner=globalThis.fixtureActiveOwner;
    return module.commitDisposableActiveCommand(enabled,copy?{...owner}:owner,intent);
  },{intent:moveProof.intent,enabled,copy});
  assert.equal(await commitMove(first,false),'closed');
  assert.equal(await commitMove(first,true,true),'closed');
  await second.evaluate(name=>new Promise(resolve=>{
    navigator.locks.request(name,()=>new Promise(release=>{
      globalThis.releaseFixtureLock=release;resolve();
    }));
  }),primary+':writer');
  assert.equal(await commitMove(first),'unavailable');
  await second.evaluate(()=>globalThis.releaseFixtureLock());
  await second.evaluate(name=>navigator.locks.request(name,()=>{}),primary+':writer');
  assert.deepEqual(await keys(first),afterContact);
  const moves=await Promise.all([commitMove(first),commitMove(second)]);
  assert.equal(moves.filter(status=>status==='committed').length,1);
  const moveLoser=moves[0]==='committed'?second:first, moveDisplay=moveLoser===first?second:first;
  assert.equal(await commitMove(moveLoser),'stale');
  const postMove=await keys(moveDisplay);
  assert.deepEqual(Object.keys(postMove),[primary]);
  assert.equal(JSON.parse(postMove[primary]).originRevision,3);
  assert.equal(JSON.parse(postMove[primary]).revision,5);
  await moveDisplay.reload();
  assert.equal(await activeReview(moveDisplay,moveProof.before),null);
  const resumed=await activeReview(moveDisplay,moveProof.after);
  assert.equal(resumed?.state.commandCount,1);
  assert.deepEqual(resumed?.commands,[moveProof.intent]);
  assert.deepEqual(resumed?.state.rng,reloaded.initial.rng);
  assert.deepEqual(resumed?.state.units.find(unit=>unit.id===moveProof.intent.unitId).cell,moveProof.intent.to);
  assert.deepEqual(await keys(moveDisplay),postMove);
  process.stdout.write('Disposable Chromium command witness passed: one legal move, two tabs one revision, exact reload history/RNG.\n');
  for(const legacy of [fixtureBytes('legacy-capped-active-dungeon.json'),fixtureBytes('class-feats-local-dungeon-v1.json')]) {
    await loser.evaluate(({primary,legacy})=>localStorage.setItem(primary,legacy),{primary,legacy});
    assert.equal(await commitMove(moveLoser),'stale');
    assert.equal(await reloadContact(loser),null);
    assert.deepEqual(await keys(loser),{[primary]:legacy});
  }
  process.stdout.write('Disposable Chromium contact witness passed: legal slot-three contact, two tabs one transition, revision 3→4 and exact active reload.\n');
  // Stage the current active source by replaying an independently recorded,
  // legal prefix from the exact contact above. Only the last command and its
  // reward stage are a durable write in this part of the witness.
  const victoryProof=await first.evaluate(async ({request,primary,contactText})=>{
    const module=await import('/tests/helpers/issue726DurableContact.ts');
    const {recordFixtureVictory}=await import('/tests/helpers/issue726VictoryRoute.ts');
    const {id,seed,steps,command}=request;
    const frame=await module.planFixtureContact(module.planFixtureReadyApproach(id,seed,steps),command);
    if(frame.text!==contactText) throw Error('Victory fixture must use the exact earlier contact');
    const tape=await recordFixtureVictory(frame);
    const before=await module.planFixtureVictorySource(frame,tape.commands);
    const after=await module.planFixtureVictory(frame,before.text,tape.command);
    localStorage.setItem(primary,before.text);
    return {before:{revision:before.revision,digest:before.digest},after:{revision:after.revision,digest:after.digest},
      command:tape.command};
  },{request:entry,primary,contactText:afterContact[primary]});
  assert.equal(victoryProof.after.revision,victoryProof.before.revision+1);
  for(const page of [first,second]) assert.equal((await activeReview(page,victoryProof.before))?.state.outcome,'ongoing');
  const commitVictory=(page,enabled=true,copy=false)=>page.evaluate(async ({command,enabled,copy})=>{
    const module=await import('/tests/helpers/issue726DurableContact.ts');
    const owner=globalThis.fixtureActiveOwner;
    return module.commitDisposableVictory(enabled,copy?{...owner}:owner,command);
  },{command:victoryProof.command,enabled,copy});
  const preVictory=await keys(first);
  assert.equal(await commitVictory(first,false),'closed');
  assert.equal(await commitVictory(first,true,true),'closed');
  await second.evaluate(name=>new Promise(resolve=>{
    navigator.locks.request(name,()=>new Promise(release=>{
      globalThis.releaseFixtureLock=release;resolve();
    }));
  }),primary);
  assert.equal(await commitVictory(first),'unavailable');
  await second.evaluate(()=>globalThis.releaseFixtureLock());
  await second.evaluate(name=>navigator.locks.request(name,()=>{}),primary);
  assert.deepEqual(await keys(first),preVictory);
  const wins=await Promise.all([commitVictory(first),commitVictory(second)]);
  assert.equal(wins.filter(status=>status==='committed').length,1);
  const victoryLoser=wins[0]==='committed'?second:first, victoryDisplay=victoryLoser===first?second:first;
  assert.equal(await commitVictory(victoryLoser),'stale');
  assert.equal(await commitVictory(victoryDisplay),'closed');
  const afterWin=await keys(victoryDisplay);
  assert.deepEqual(Object.keys(afterWin),[primary]);
  await victoryDisplay.reload();
  const viewVictory=page=>page.evaluate(async ({id,expected})=>
    (await import('/tests/helpers/issue726DurableContact.ts')).inspectDisposableVictory(id,expected),{id,expected:victoryProof.after});
  const won=await viewVictory(victoryDisplay);
  assert.equal(won?.world.revision,victoryProof.after.revision);
  assert.deepEqual(won?.party.map(hero=>hero.xp),[70,0,0]);
  const [loot]=won.world.floors[0].loot;
  assert.deepEqual([won.world.floors[0].loot.length,loot.cell,loot.slot,loot.quantity,loot.remaining],[1,66,3,1,1]);
  assert.equal(await activeReview(victoryDisplay,victoryProof.before),null);
  assert.deepEqual(await keys(victoryDisplay),afterWin);
  for(const old of [fixtureBytes('legacy-capped-active-dungeon.json'),fixtureBytes('class-feats-local-dungeon-v1.json')]) {
    await victoryLoser.evaluate(({primary,old})=>localStorage.setItem(primary,old),{primary,old});
    assert.equal(await commitVictory(victoryLoser),'stale');
    assert.equal(await viewVictory(victoryLoser),null);
    assert.deepEqual(await keys(victoryLoser),{[primary]:old});
  }
  process.stdout.write('Disposable Chromium victory witness passed: one terminal publication, revision '+victoryProof.before.revision+'→'+victoryProof.after.revision+', exact one survivor XP grant and one loot record after reload.\n');


} finally {
  await browser?.close();
  await server.close();
}
