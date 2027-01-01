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
  // Stage each current active source from a legal prefix starting at the
  // exact contact above. Only the last command and terminal state are
  // durably written in each branch of the witness.
  let defeatedBackup;
  // Race the victory, then replay it with the other tab writing first.
  let otherWinner;
  for(const phase of ['ready','ready','defeat']) {
    const terminalProof=await first.evaluate(async ({request,primary,contactText,phase})=>{
      const module=await import('/tests/helpers/issue726DurableContact.ts');
      const {recordFixtureVictory,recordFixtureDefeat}=await import('/tests/helpers/issue726VictoryRoute.ts');
      const {id,seed,steps,command}=request;
      const frame=await module.planFixtureContact(module.planFixtureReadyApproach(id,seed,steps),command);
      if(frame.text!==contactText) throw Error('Terminal fixture must use the exact earlier contact');
      const tape=await (phase==='defeat'?recordFixtureDefeat:recordFixtureVictory)(frame);
      const before=await module.planFixtureTerminalSource(frame,tape.commands);
      const after=await (phase==='defeat'?module.planFixtureDefeat:module.planFixtureVictory)(frame,before.text,tape.command);
      localStorage.setItem(primary,before.text);
      return {before:{revision:before.revision,digest:before.digest},after:{revision:after.revision,digest:after.digest},
        command:tape.command};
    },{request:entry,primary,contactText:afterContact[primary],phase});
    assert.equal(terminalProof.after.revision,terminalProof.before.revision+1);
    for(const page of [first,second]) assert.equal((await activeReview(page,terminalProof.before))?.state.outcome,'ongoing');
    const commitTerminal=(page,enabled=true,copy=false)=>page.evaluate(async ({command,enabled,copy,phase})=>{
      const module=await import('/tests/helpers/issue726DurableContact.ts');
      const owner=globalThis.fixtureActiveOwner;
      const commit=phase==='defeat'?module.commitDisposableDefeat:module.commitDisposableVictory;
      return commit(enabled,copy?{...owner}:owner,command);
    },{command:terminalProof.command,enabled,copy,phase});
    const preTerminal=await keys(first);
    assert.equal(await commitTerminal(first,false),'closed');
    assert.equal(await commitTerminal(first,true,true),'closed');
    await second.evaluate(name=>new Promise(resolve=>{
      navigator.locks.request(name,()=>new Promise(release=>{
        globalThis.releaseFixtureLock=release;resolve();
      }));
    }),primary);
    assert.equal(await commitTerminal(first),'unavailable');
    await second.evaluate(()=>globalThis.releaseFixtureLock());
    await second.evaluate(name=>navigator.locks.request(name,()=>{}),primary);
    assert.deepEqual(await keys(first),preTerminal);
    let terminalDisplay;
    if (phase==='ready' && otherWinner) {
      assert.equal(await commitTerminal(otherWinner),'committed');
      terminalDisplay=otherWinner;
    } else {
      const writes=await Promise.all([commitTerminal(first),commitTerminal(second)]);
      assert.equal(writes.filter(status=>status==='committed').length,1);
      terminalDisplay=writes[0]==='committed'?first:second;
    }
    const terminalLoser=terminalDisplay===first?second:first;
    if (phase==='ready') otherWinner=terminalLoser;
    assert.equal(await commitTerminal(terminalLoser),'stale');
    assert.equal(await commitTerminal(terminalDisplay),'closed');
    const afterTerminal=await keys(terminalDisplay);
    assert.deepEqual(Object.keys(afterTerminal),[primary]);
    await terminalDisplay.reload();
    const viewTerminal=page=>page.evaluate(async ({id,expected,phase})=>{
      const module=await import('/tests/helpers/issue726DurableContact.ts');
      return (phase==='defeat'?module.inspectDisposableDefeat:module.inspectDisposableVictory)(id,expected);
    },{id,expected:terminalProof.after,phase});
    const restored=await viewTerminal(terminalDisplay);
    assert.equal(restored?.world.revision,terminalProof.after.revision);
    assert.equal(restored?.world.phase,phase);
    const floor=restored.world.floors[0];
    if(phase==='defeat') {
      assert.equal(restored.world.id,id);
      assert.equal(restored.world.seed,seed);
      defeatedBackup={label:'tagged defeat',text:afterTerminal[primary],expected:{runId:id,seed,...terminalProof.after}};
      assert.deepEqual(restored.party.map(hero=>[hero.xp,hero.hp]),[[0,0],[0,0],[0,0]]);
      assert.deepEqual(floor.exploration.cleared,[]);
      assert.equal(floor.loot,undefined);
    } else {
      assert.deepEqual(restored.party.map(hero=>hero.xp),[70,0,0]);
      const [loot]=floor.loot;
      assert.deepEqual([floor.loot.length,loot.cell,loot.slot,loot.quantity,loot.remaining],[1,66,3,1,1]);
    }
    assert.equal(await activeReview(terminalDisplay,terminalProof.before),null);
    assert.deepEqual(await keys(terminalDisplay),afterTerminal);
    if (phase==='ready') {
      const expected=terminalProof.after;
      const choose=(page,option,boundary=expected)=>page.evaluate(async({id,option,boundary})=>{
        const {confirmDisposableChoice}=await import('/tests/helpers/issue726DurableContact.ts');
        return confirmDisposableChoice(boundary,{mode:'local-dungeon',runId:id,revision:boundary.revision,
          heroId:'fighter',earnedTier:2,candidateId:'class-feat:fighter:'+option});
      },{id,option,boundary});
      assert.deepEqual(await viewTerminal(terminalLoser),restored);
      assert.equal(await choose(first,'cleave'),'invalid');
      assert.equal(await choose(first,'taunt',{...expected,digest:'wrong'}),'stale');
      assert.deepEqual(await keys(first),afterTerminal);
      for (const name of [primary+':writer',primary]) {
        await second.evaluate(name=>new Promise(resolve=>{
          navigator.locks.request(name,()=>new Promise(release=>{
            globalThis.releaseFixtureLock=release;resolve();
          }));
        }),name);
        assert.equal(await choose(first,'taunt'),'unavailable');
        await second.evaluate(()=>globalThis.releaseFixtureLock());
        await second.evaluate(name=>navigator.locks.request(name,()=>{}),name);
        assert.deepEqual(await keys(first),afterTerminal);
      }
      const results=await Promise.all([choose(first,'second-wind'),choose(second,'taunt')]);
      assert.equal(results.filter(result=>result==='committed').length,1);
      assert(results.every(result=>['committed','stale','unavailable'].includes(result)));
      const picked=results[0]==='committed'?'second-wind':'taunt';
      // Keep the losing document and its active owner alive for the legacy writes below.
      await terminalDisplay.reload();
      const once=await keys(terminalDisplay);
      assert.equal(await choose(terminalDisplay,picked),'stale');
      assert.deepEqual(await keys(terminalDisplay),once);
      // Derive expected bytes independently from the prior reviewed victory.
      const continuation=await terminalDisplay.evaluate(async({id,primary,text,expected,picked})=>{
        const module=await import('/tests/helpers/issue726DurableContact.ts');
        const {decodeClassFeatL10PlaytestActive}=await import('/src/domain/classFeatL10PlaytestActive.ts');
        const {runEnemyTurn}=await import('/src/domain/ai.ts');
        const selected=await module.planFixtureChoice({text,revision:expected.revision},{mode:'local-dungeon',
          runId:id,revision:expected.revision,heroId:'fighter',earnedTier:2,candidateId:'class-feat:fighter:'+picked});
        if (!selected || localStorage.getItem(primary)!==selected.text) throw Error('Wrong choice after reload');
        // Stage the next legal contact and first enemy turn on the disposable page.
        const approach=module.planFixtureApproachFrom(selected,[66,86]);
        const frame=await module.planFixtureContact(approach,{id,revision:approach.revision,depth:1,destination:85});
        const active=await decodeClassFeatL10PlaytestActive(frame.value.active,frame.descriptor);
        const {state,catalog}=active;
        const turn=runEnemyTurn(state,state.initiative[state.activeIndex],catalog);
        if (!turn.ok || !turn.commands.length) throw Error('Expected a legal opening enemy turn');
        let saved=frame;
        for(const command of turn.commands) saved=await module.planFixtureActiveCommand(frame,saved.text,command);
        localStorage.setItem(primary,saved.text);
        return {descriptor:frame.descriptor,state:turn.state,commands:turn.commands,revision:selected.revision};
      },{id,primary,text:afterTerminal[primary],expected,picked});
      assert.equal(continuation.revision,expected.revision+1);
      await terminalDisplay.reload();
      const resumed=await terminalDisplay.evaluate(async({primary,descriptor})=>{
        const {decodeClassFeatL10PlaytestActive}=await import('/src/domain/classFeatL10PlaytestActive.ts');
        const {active}=JSON.parse(localStorage.getItem(primary));
        const {state,catalog,commands}=await decodeClassFeatL10PlaytestActive(active,descriptor);
        return {state,commands,skills:['ability:second_wind','ability:taunt'].filter(id=>Object.hasOwn(catalog.abilities,id))};
      },{primary,descriptor:continuation.descriptor});
      assert.deepEqual(resumed.state,continuation.state);
      assert.deepEqual(resumed.commands,continuation.commands);
      assert.deepEqual(resumed.skills,[picked==='taunt'?'ability:taunt':'ability:second_wind']);
      // Simulate a lost acknowledgement on the same independently replayed victory.
      await terminalDisplay.evaluate(({primary,text})=>{
        localStorage.setItem(primary,text);
        const write=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,value) {
          write.call(this,key,value);
          if (key===primary) throw Error('Lost acknowledgement');
        };
      },{primary,text:afterTerminal[primary]});
      assert.equal(await choose(terminalDisplay,picked),'uncertain');
      await terminalDisplay.reload();
      assert.deepEqual(await keys(terminalDisplay),once);
      assert.equal(await choose(terminalDisplay,picked),'stale');
      assert.deepEqual(await keys(terminalDisplay),once);
      process.stdout.write('Competing picks committed once. The selected skill and first enemy turn survived reload.\n');
    }
    for(const old of [fixtureBytes('legacy-capped-active-dungeon.json'),fixtureBytes('class-feats-local-dungeon-v1.json')]) {
      await terminalLoser.evaluate(({primary,old})=>localStorage.setItem(primary,old),{primary,old});
      assert.equal(await commitTerminal(terminalLoser),'stale');
      assert.equal(await viewTerminal(terminalLoser),null);
      assert.deepEqual(await keys(terminalLoser),{[primary]:old});
    }
    const outcome=phase==='defeat'?'defeat':'victory';
    const rewards=phase==='defeat'?'no XP, loot, or encounter completion':'one survivor XP grant and one loot record';
    process.stdout.write('Disposable Chromium '+outcome+' witness passed: one terminal publication, revision '+
      terminalProof.before.revision+'→'+terminalProof.after.revision+', '+rewards+' after reload.\n');
  }

  // Neither the tagged contract nor the disposable owner authorizes a
  // backup promotion. Use the existing keys and locks to prove the fence.
  const backup='tactics-guru:phaser:dungeon:backup:v1';
  const receipt='tactics-guru:dungeon:ended:v1:'+id;
  const candidates=await first.evaluate(async ({id,seed,steps})=>{
    const {planFreshReady}=await import('/tests/helpers/issue726DurableReady.ts');
    const {planFixtureReadyApproach}=await import('/tests/helpers/issue726DurableContact.ts');
    const {planIncompatibleReadyBackups}=await import('/tests/helpers/issue726DurableBackup.ts');
    const {text,...expected}=planFreshReady(id,seed);
    const newer=planFixtureReadyApproach(id,seed,steps);
    if(newer.revision<=expected.revision) throw Error('Need a newer canonical primary');
    return {older:text,newer:newer.text,expected,incompatible:planIncompatibleReadyBackups(id,seed)};
  },entry);
  const stage=async records=>first.evaluate(records=>{
    localStorage.clear();
    for(const [key,text] of Object.entries(records)) localStorage.setItem(key,text);
  },records);
  const reviewBackup=(page,expected=candidates.expected)=>page.evaluate(async expected=>{
    const module=await import('/tests/helpers/issue726DurableBackup.ts');
    globalThis.fixtureBackupOwner=await module.reviewDisposableBackup(expected);
    return globalThis.fixtureBackupOwner!==null;
  },expected);
  const tryBackup=(page,enabled=true,copy=false)=>page.evaluate(async ({enabled,copy})=>{
    const module=await import('/tests/helpers/issue726DurableBackup.ts');
    const owner=globalThis.fixtureBackupOwner;
    return module.attemptDisposableBackupRecovery(enabled,copy?{...owner}:owner);
  },{enabled,copy});
  const protectedPair={[primary]:candidates.newer,[backup]:candidates.older};
  await stage(protectedPair);
  assert.equal(await reviewBackup(first),true);
  assert.equal(await tryBackup(first),'primary-protected');
  assert.deepEqual(await keys(first),protectedPair);

  const ownedBackup={[backup]:candidates.older};
  await stage(ownedBackup);
  assert.equal(await reviewBackup(first),true);
  assert.equal(await tryBackup(first,false),'closed');
  assert.equal(await tryBackup(first,true,true),'closed');
  for(const name of [primary+':writer',primary]){
    await second.evaluate(name=>new Promise(resolve=>{
      navigator.locks.request(name,()=>new Promise(release=>{
        globalThis.releaseFixtureLock=release;resolve();
      }));
    }),name);
    assert.equal(await tryBackup(first),'unavailable');
    assert.deepEqual(await keys(first),ownedBackup);
    await second.evaluate(()=>globalThis.releaseFixtureLock());
    await second.evaluate(name=>navigator.locks.request(name,()=>{}),name);
  }
  assert.equal(await tryBackup(first),'unsupported');
  assert.deepEqual(await keys(first),ownedBackup);
  for(const changed of [protectedPair,{[backup]:candidates.older+' '}]){
    await stage(changed);
    assert.equal(await tryBackup(first),'stale');
    assert.deepEqual(await keys(first),changed);
  }
  for(const sidecar of ['tactics-guru:phaser:dungeon:backup-sight:v1',
    'tactics-guru:phaser:dungeon:backup-recent:v1',backup+':pending-playtime']){
    const withSidecar={...ownedBackup,[sidecar]:'pending'};
    await stage(withSidecar);
    assert.equal(await tryBackup(first),'stale');
    assert.equal(await reviewBackup(second),false);
    assert.deepEqual(await keys(first),withSidecar);
  }
  const ended={...ownedBackup,[receipt]:'1'};
  await stage(ended);
  assert.equal(await tryBackup(first),'ended'); // Receipt appeared after review.
  assert.equal(await reviewBackup(second),false);
  assert.deepEqual(await keys(first),ended);
  // Both incompatible ready saves pass their own complete slot readers with
  // matching identity/revision/digest. The real tagged defeat also passes
  // the tagged reader, but review must reject its phase.
  assert(defeatedBackup);
  assert.deepEqual(candidates.incompatible.map(candidate=>candidate.label),['ordinary ready','DEV format-1 ready']);
  for(const candidate of [...candidates.incompatible,defeatedBackup]){
    const records={[backup]:candidate.text};
    await stage(records);
    assert.equal(await reviewBackup(first,candidate.expected),false,candidate.label);
    assert.equal(await tryBackup(first),'closed',candidate.label);
    assert.deepEqual(await keys(first),records,candidate.label);
  }
  // Preserve the original foreign active and isolated ledger cases.
  for(const old of [fixtureBytes('legacy-capped-active-dungeon.json'),fixtureBytes('class-feats-local-dungeon-v1.json')]){
    await stage({[backup]:old});
    const digest=await first.evaluate(async old=>(await import('/src/domain/contentIdentity.ts')).hashCanonical(old),old);
    assert.equal(await reviewBackup(second,{...candidates.expected,digest}),false);
    assert.equal(await tryBackup(second),'closed');
    assert.deepEqual(await keys(first),{[backup]:old});
  }
  process.stdout.write('Disposable Chromium backup witness passed: newer primary protected, stale/ended/lock/ordinary/DEV/non-ready denied, exact tagged backup-only remains unpromoted.\n');

} finally {
  await browser?.close();
  await server.close();
}
