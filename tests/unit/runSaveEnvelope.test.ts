import { combatStats } from '../../src/domain/effects';
import { progressHero } from '../../src/domain/progression';
import { createRunBattle, completeRunBattle, replayRunBattle } from '../../src/domain/runBattle';
import { assert, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { activeSnapshot, preparedSnapshot, rewardSnapshot, runContext } from '../helpers/runItemFixtures';
import { decodeRunSave, encodeRunSave, readRunSnapshot, runBattleCatalog, resolveRunBattlefield, RUN_SAVE_MAX_CODE_UNITS } from '../../src/domain/runSaveEnvelope';
import { createBattle, dispatch } from '../../src/domain/turns';
import { nextUint32 } from '../../src/domain/rng';
import { contentVersion } from '../../src/domain/battle';
import { createRun, deriveRunSeed, transitionRun, runBoundaryId } from '../../src/domain/run';
import { emptyItemOwnership } from '../../src/domain/items';
import { previewSupportAbility } from '../../src/domain/combat';
import { DRAUGHT_REPLAY_FORMAT_VERSION } from '../../src/domain/constants';
import { RunItemSession } from '../../src/app/RunItemSession';
import { freshRunStats } from '../../src/domain/runStats';
import { hashJson } from '../../src/domain/contentIdentity';

it('reads literal counter-only format 10 without inventing complete playtime, then writes timed format 11', () => {
  const raw=readFileSync('tests/fixtures/saves/issue-270/counter-run-v1.json','utf8'),old=JSON.parse(raw);
  expect(old).toMatchObject({format:10,payload:{stats:{version:1,coverage:'whole-run',activeMs:0}}});
  const read=decodeRunSave(raw,runContext);assert(read.ok);
  expect(read.state).toEqual({...old.payload,stats:{...old.payload.stats,version:2,timeCoverage:'since-upgrade'}});
  const encoded=encodeRunSave(read.state,runContext);assert(encoded.ok);expect(JSON.parse(encoded.text).format).toBe(11);
  expect(decodeRunSave(encoded.text,runContext)).toEqual(read);
});

it('roundtrips timed stats in format 11, preserving partial coverage, and refuses malformed or downgraded stats', () => {
  const snapshot = { ...activeSnapshot(), stats: { ...freshRunStats('since-upgrade'), enemiesKilled: 2, movesTaken: 4, activeMs: 12345 } };
  const encoded = encodeRunSave(snapshot, runContext); assert(encoded.ok);
  expect(JSON.parse(encoded.text).format).toBe(11);
  expect(decodeRunSave(encoded.text, runContext)).toEqual({ ok: true, state: snapshot });
  const envelope = JSON.parse(encoded.text);
  for (const patch of [{ format: 8 }, { format: 9 }, { format: 10 }, { format: 12 },
    { payload: { ...snapshot, stats: { ...snapshot.stats, activeMs: -1 } } },
    { payload: { ...snapshot, stats: { ...snapshot.stats, version: 3 } } },
    { payload: activeSnapshot() }]) {
    const { digest: _, ...body } = { ...envelope, ...patch };
    expect(decodeRunSave(JSON.stringify({ ...body, digest: hashJson(body) }), runContext).ok).toBe(false);
  }
  expect(readRunSnapshot({ ...snapshot, stats: undefined }, runContext).ok).toBe(false);
});

it('loads the exact pre-consumable reward save, preserves its pending offer and migrates to format 8', () => {
  const text = readFileSync('tests/fixtures/saves/issue-172/run-reward.json', 'utf8');
  const previous = JSON.parse(text);
  expect(previous.format).toBe(7);
  const read = decodeRunSave(text, runContext); assert(read.ok);
  expect(read.state).toEqual(previous.payload);
  const current = encodeRunSave(read.state, runContext); assert(current.ok);
  expect(JSON.parse(current.text).format).toBe(8);
  expect(decodeRunSave(current.text, runContext)).toEqual(read);
  const run = new RunItemSession(read.state, runContext, null);
  const offer = run.snapshot.items.offer!; expect(offer.version).toBe(1);
  // The historical offer exposes warding_charm at option 1 — the ordinal the current catalog also
  // seeds for reward:0 at this run seed, so the claim stays legal under both item catalogs.
  const claimed = run.dispatch({ ...run.boundary(), type: 'claimReward', offerId: offer.id, itemId: offer.options[1].itemId });
  assert(claimed.ok); expect(claimed.state.run.phase).toBe('battle');
  expect(claimed.state.offer).toBeNull();
  expect(decodeRunSave(JSON.stringify({ ...previous, digest: `sha256:${'0'.repeat(64)}` }), runContext)).toEqual({ ok: false, reason: 'corrupt' });
});

it('rejects the illegal synthetic active save bytes but migrates a legal option:1 in-memory format-7 active save', () => {
  const text = readFileSync('tests/fixtures/saves/issue-172/run-active.json', 'utf8');
  const previous = JSON.parse(text);
  expect(previous.format).toBe(7);
  // The synthetic warding_charm at option:0 matches no seeded offer under either catalog, so
  // admission rejects the saved bytes with a valid digest.
  expect(decodeRunSave(text, runContext)).toEqual({ ok: false, reason: 'invalidState' });
  // Same bytes with the instance moved to the option:1 ordinal both catalogs seed for warding_charm.
  const payload = structuredClone(previous.payload);
  payload.items.ownership.equipment[0].instanceId = 'item-fixture:reward:0:option:1';
  const { digest: _digest, ...body } = previous;
  const legal = JSON.stringify({ ...body, payload, digest: hashJson({ ...body, payload }) });
  const read = decodeRunSave(legal, runContext); assert(read.ok);
  expect(read.state).toEqual(payload);
  const current = encodeRunSave(read.state, runContext); assert(current.ok);
  expect(JSON.parse(current.text).format).toBe(8);
  expect(decodeRunSave(current.text, runContext)).toEqual(read);
  expect(decodeRunSave(JSON.stringify({ ...JSON.parse(legal), digest: `sha256:${'0'.repeat(64)}` }), runContext)).toEqual({ ok: false, reason: 'corrupt' });
});

it('roundtrips enemy healing and active Weakened in a controlled run roster without relaxing hero-entry HP',()=>{
  const prepared=preparedSnapshot(),encounterId=prepared.items.run.encounters[prepared.items.run.encounterIndex];
  const context={...runContext,encounters:runContext.encounters.map(e=>e.id===encounterId?{...e,roster:e.roster.map(s=>
    s.id===6&&s.side==='enemies'?{...s,unitId:'goblin_shaman' as const}:s)}:e)};
  const created=createRunBattle(prepared.items,context);assert(created.ok);
  const source=created.state.units.find(u=>u.defId==='goblin_shaman')!;assert(source);
  const initial={...created.state,activeIndex:created.state.initiative.indexOf(source.id),units:created.state.units.map(u=>
    u.side==='enemy'&&u.id!==source.id?{...u,hp:1}:u.side==='player'?{...u,weakenedBy:source.id}:u)};
  const command=initial.units.filter(u=>u.side==='enemy'&&u.id!==source.id).map(u=>
    ({type:'useAbility' as const,unitId:source.id,abilityId:'ability:heal_goblin' as const,target:{unitId:u.id}}))
    .find(c=>previewSupportAbility(initial,c,created.catalog).ok);assert(command);
  const healed=dispatch(initial,command,created.catalog);assert(healed.ok);
  const snapshot={...prepared,activeBattle:healed.state,battlefield:created.battlefield};
  const encoded=encodeRunSave(snapshot,context);assert(encoded.ok);
  const decoded=decodeRunSave(encoded.text,context);assert(decoded.ok);expect(decoded.state).toEqual(snapshot);
  const capped = { ...snapshot, activeBattle: { ...healed.state, units: healed.state.units.map(unit => unit.id === source.id
    ? { ...unit, healGoblinRemaining: 1 } : unit) } };
  expect(encodeRunSave(capped, context)).toEqual({ ok: false, reason: 'invalidState' });
  const { digest: _, ...body } = { ...JSON.parse(encoded.text), payload: capped };
  expect(decodeRunSave(JSON.stringify({ ...body, digest: hashJson(body) }), context)).toEqual({ ok: false, reason: 'invalidState' });
  const target=healed.state.units.find(u=>u.side==='player')!,active={...healed.state,activeIndex:healed.state.initiative.indexOf(target.id)};
  const wait={type:'endTurn' as const,unitId:target.id};
  expect(dispatch({...decoded.state.activeBattle!,activeIndex:active.activeIndex},wait,created.catalog)).toEqual(dispatch(active,wait,created.catalog));
  expect(readRunSnapshot({...snapshot,activeBattle:{...healed.state,units:healed.state.units.map(u=>u.id===target.id?{...u,hp:u.hp+1}:u)}},context).ok).toBe(false);
  expect(healed.state.units.find(u=>u.id===source.id)?.secondWindUsed).toBeUndefined();
});

it('roundtrips active Mage Snare in progressed run state and expires identically after reload',()=>{
  const prepared=preparedSnapshot(),items={...prepared.items,run:{...prepared.items.run,encounterIndex:2,revision:4,party:prepared.items.run.party.map(h=>progressHero(h.heroId,180,2,runContext.catalog))}};
  const created=createRunBattle(items,runContext);assert(created.ok);const mage=created.state.units.find(u=>u.defId==='mage')!,target=created.state.units.find(u=>u.side==='enemy')!;
  const battle={...created.state,activeIndex:created.state.initiative.indexOf(target.id),units:created.state.units.map(u=>u.id===target.id?{...u,movementBlock:{sourceId:mage.id,abilityId:'ability:frost_snare' as const}}:u)},snapshot={items,activeBattle:battle,battlefield:created.battlefield};
  const encoded=encodeRunSave(snapshot,runContext);assert(encoded.ok);const decoded=decodeRunSave(encoded.text,runContext);assert(decoded.ok);expect(decoded.state).toEqual(snapshot);
  const wait={type:'endTurn',unitId:target.id} as const,ended=dispatch(decoded.state.activeBattle!,wait,created.catalog);assert(ended.ok);expect(ended).toEqual(dispatch(battle,wait,created.catalog));expect(ended.state.units.find(u=>u.id===target.id)?.movementBlock).toBeUndefined();
  for(const sourceId of [1,2,64])expect(readRunSnapshot({...snapshot,activeBattle:{...battle,units:battle.units.map(u=>u.id===target.id?{...u,movementBlock:{sourceId,abilityId:'ability:frost_snare'}}:u)}},runContext).ok).toBe(false);
});

it('retains Ranger effects in progressed run saves and rejects the immediately previous envelope',()=>{
  const prepared=preparedSnapshot(),items={...prepared.items,run:{...prepared.items.run,encounterIndex:2,revision:4,
    party:prepared.items.run.party.map(h=>progressHero(h.heroId,180,2,runContext.catalog))}};
  const created=createRunBattle(items,runContext);assert(created.ok);
  const ranger=created.state.units.find(u=>u.defId==='ranger')!,target=created.state.units.find(u=>u.side==='enemy')!;
  const battle={...created.state,units:created.state.units.map(u=>u.id===target.id?{...u,markedBy:ranger.id,movementBlock:{sourceId:ranger.id,abilityId:'ability:pinning_shot' as const}}:u)};
  const snapshot={items,activeBattle:battle,battlefield:created.battlefield},encoded=encodeRunSave(snapshot,runContext);assert(encoded.ok);
  const decoded=decodeRunSave(encoded.text,runContext);assert(decoded.ok);expect(decoded.state).toEqual(snapshot);
  expect(encodeRunSave(decoded.state,runContext)).toEqual(encoded);
  const wait={type:'endTurn',unitId:battle.initiative[battle.activeIndex]} as const;
  expect(dispatch(decoded.state.activeBattle!,wait,created.catalog)).toEqual(dispatch(battle,wait,created.catalog));
  for(const source of [1,3,64])expect(readRunSnapshot({...snapshot,activeBattle:{...battle,units:battle.units.map(u=>u.id===target.id?{...u,markedBy:source}:u)}},runContext).ok).toBe(false);
  expect(decodeRunSave(JSON.stringify({...JSON.parse(encoded.text),format:4}),runContext)).toEqual({ok:false,reason:'incompatible'});
  const won={...battle,outcome:'playerWin' as const,units:battle.units.map(u=>{const {markedBy,movementBlock,...rest}=u;return u.side==='enemy'?{...rest,hp:0}:u;})};
  const completed=completeRunBattle(snapshot,won,runContext);assert(completed.ok);
  expect(completed.state.items.run.party.every(h=>!Object.hasOwn(h,'markedBy')&&!Object.hasOwn(h,'movementBlock'))).toBe(true);
});

it('admits only spent bounded Second Wind healing and carries it through run completion',()=>{
  const prepared=preparedSnapshot();
  const items={...prepared.items,run:{...prepared.items.run,encounterIndex:2,revision:4,
    party:prepared.items.run.party.map(h=>progressHero(h.heroId,180,h.heroId==='mage'?0:2,runContext.catalog))}};
  const created=createRunBattle(items,runContext);assert(created.ok);
  const start={...created.state,activeIndex:created.state.initiative.indexOf(1)};
  const command={type:'useAbility',unitId:1,abilityId:'ability:second_wind',target:{unitId:1}} as const;
  const used=dispatch(start,command,created.catalog);assert(used.ok);
  const snapshot={items,activeBattle:used.state,battlefield:created.battlefield};
  const encoded=encodeRunSave(snapshot,runContext);assert(encoded.ok);
  expect(decodeRunSave(encoded.text,runContext)).toEqual({ok:true,state:snapshot});
  expect(used.state.units[0].hp).toBe(9);expect(used.state.rng).toEqual(start.rng);
  for(const [id,patch] of [[1,{hp:10}],[1,{secondWindUsed:false}],[2,{hp:3}],[2,{secondWindUsed:true}]] as const)
    expect(readRunSnapshot({...snapshot,activeBattle:{...used.state,units:used.state.units.map(u=>u.id===id?{...u,...patch}:u)}},runContext).ok).toBe(false);
  const won={...used.state,outcome:'playerWin' as const,units:used.state.units.map(u=>u.side==='enemy'?{...u,hp:0}:u)};
  const completion={type:'completeBattle',runId:items.run.id,revision:items.run.revision,encounterId:items.run.encounters[2],boundaryId:runBoundaryId(items.run),outcome:'victory',
    party:items.run.party.map(h=>({...h,hp:won.units.find(u=>u.side==='player'&&u.defId===h.heroId)?.hp??0}))};
  expect(transitionRun(items.run,completion,runContext.definition,runContext.catalog).ok).toBe(false);
  for(const secondWindUsed of [false,0,2,undefined])expect(transitionRun(items.run,{...completion,secondWindUsed},runContext.definition,runContext.catalog).ok).toBe(false);
  expect(transitionRun(items.run,{...completion,secondWindUsed:true},runContext.definition,runContext.catalog).ok).toBe(true);
  const completed=completeRunBattle(snapshot,won,runContext);assert(completed.ok);
  expect(completed.state.items.run.party[0].hp).toBe(9);expect(completed.state.items.run.party[2].hp).toBe(0);
  expect(completed.state.items.run.party[0]).not.toHaveProperty('secondWindUsed');
  let nextTurn=used.state;
  do {
    const advance=dispatch(nextTurn,{type:'endTurn',unitId:nextTurn.initiative[nextTurn.activeIndex]},created.catalog);
    assert(advance.ok);nextTurn=advance.state;
  } while(nextTurn.initiative[nextTurn.activeIndex]!==1);
  const combined=dispatch(nextTurn,{type:'drinkDraught',unitId:1},created.catalog);assert(combined.ok);
  const both={...snapshot,activeBattle:combined.state};
  expect(readRunSnapshot(both,runContext).ok).toBe(true);
  expect(combined.state.units[0]).toMatchObject({hp:15,secondWindUsed:true});
  const {draughts:_,...withoutSpend}=combined.state;
  expect(readRunSnapshot({...both,activeBattle:withoutSpend},runContext).ok).toBe(false);
  const old=JSON.stringify({...JSON.parse(encoded.text),format:3});expect(decodeRunSave(old,runContext)).toEqual({ok:false,reason:'incompatible'});
  // Canonical entry replay follows legal turn ends to the Fighter before healing.
  let live=created.state;const commands:import('../../src/domain/types').Command[]=[];const events:import('../../src/domain/types').BattleEvent[]=[];
  while(live.initiative[live.activeIndex]!==1){const c={type:'endTurn',unitId:live.initiative[live.activeIndex]} as const;const r=dispatch(live,c,created.catalog);assert(r.ok);commands.push(c);events.push(...r.events);live=r.state;}
  const r=dispatch(live,command,created.catalog);assert(r.ok);commands.push(command);events.push(...r.events);
  const replay=replayRunBattle({format:DRAUGHT_REPLAY_FORMAT_VERSION,versions:live.versions,initial:created.state,commands,battlefield:created.battlefield},items,runContext);assert(replay.ok);
  expect(replay.state).toEqual(r.state);expect(replay.events).toEqual(events);
});

it('round trips reward, entry, active and terminal states with owned copies', () => {
  const fresh = createRun('fresh', 1, runContext.definition, runContext.catalog); assert(fresh.ok);
  const entry = { items: { run: fresh.state, ownership: emptyItemOwnership(), offer: null, itemRevision: 0 }, activeBattle: null, battlefield:null };
  const defeat: any = rewardSnapshot();
  defeat.items = { ...defeat.items, offer: null, run: { ...defeat.items.run, phase: 'defeat', pendingReward: null,
    party: defeat.items.run.party.map((h: any) => ({ ...h, hp: 0 })) } };
  const victory: any = preparedSnapshot();
  victory.items = { ...victory.items, run: { ...victory.items.run, phase: 'victory', encounterIndex: 2, revision: 5, pendingReward: null } };
  for (const snapshot of [entry, rewardSnapshot(), preparedSnapshot(), activeSnapshot(), defeat, victory]) {
    const encoded = encodeRunSave(snapshot, runContext); assert(encoded.ok);
    expect(encoded.text.length).toBeLessThan(RUN_SAVE_MAX_CODE_UNITS);
    const decoded = decodeRunSave(encoded.text, runContext); assert(decoded.ok);
    expect(decoded.state).toEqual(snapshot);
    expect(decoded.state.items).not.toBe(snapshot.items);
    expect(encodeRunSave(decoded.state, runContext)).toEqual(encoded);
  }
});
it('restores equipped projection and active next command/RNG exactly once', () => {
  const snapshot: any = activeSnapshot();
  snapshot.items.ownership = { ...snapshot.items.ownership, assignments: [
    { instanceId: snapshot.items.ownership.equipment[0].instanceId, heroId: 'fighter', slot: 'charm' }] };
  const catalog = runBattleCatalog(snapshot.items, runContext)!;
  snapshot.activeBattle = { ...snapshot.activeBattle!, versions: { ...snapshot.activeBattle!.versions, content: contentVersion(catalog) } };
  const encoded = encodeRunSave(snapshot, runContext); assert(encoded.ok);
  const restored = decodeRunSave(encoded.text, runContext); assert(restored.ok && restored.state.activeBattle);
  const restoredCatalog = runBattleCatalog(restored.state.items, runContext)!;
  expect(restoredCatalog.heroes.fighter.stats.armorClass).toBe(runContext.catalog.heroes.fighter.stats.armorClass + 1);
  const command = { type: 'endTurn', unitId: snapshot.activeBattle.initiative[snapshot.activeBattle.activeIndex] };
  expect(dispatch(restored.state.activeBattle, command, restoredCatalog)).toEqual(dispatch(snapshot.activeBattle, command, catalog));
  expect(nextUint32(restored.state.activeBattle.rng)).toEqual(nextUint32(snapshot.activeBattle.rng));
});
it('rejects malformed, oversized, incompatible and corrupt envelopes before hydration', () => {
  const encoded = encodeRunSave(rewardSnapshot(), runContext); assert(encoded.ok);
  const envelope = JSON.parse(encoded.text);
  for (const [text, reason] of [
    ['{', 'invalidJson'], [' '.repeat(RUN_SAVE_MAX_CODE_UNITS + 1), 'tooLarge'], ['{}', 'invalidEnvelope'],
    [JSON.stringify({ ...envelope, format: 1 }), 'incompatible'],
    [JSON.stringify({ ...envelope, identity: { ...envelope.identity, items: 'future' } }), 'incompatible'],
    [JSON.stringify({ ...envelope, digest: 'sha256:' + '0'.repeat(64) }), 'corrupt'],
  ]) expect(decodeRunSave(text, runContext)).toEqual({ ok: false, reason });
  const changed = { ...runContext, items: { ...runContext.items, 'item:healing_draught': {
    ...runContext.items['item:healing_draught'], label: 'Changed' } } };
  expect(decodeRunSave(encoded.text, changed)).toEqual({ ok: false, reason: 'incompatible' });
});
it('rejects mismatched roster, map, seed, stats, HP, phase, offer and owned data', () => {
  const mutations: ((s: any) => void)[] = [
    s => { s.activeBattle.seed++; }, s => { s.activeBattle.mapId = 'map:forest_ruins'; },
    s => { s.activeBattle.units[0].hp = 18; }, s => { s.activeBattle.units.pop(); },
    s => { s.items.run.phase = 'reward'; }, s => { s.items.ownership.consumables[0].quantity = 10; },
    s => { s.items.itemRevision = Number.MAX_SAFE_INTEGER + 1; }, s => { s.extra = true; },
    s => { s.items.ownership.assignments = [{ heroId: 'fighter', slot: 'charm', instanceId: s.items.ownership.equipment[0].instanceId }]; },
  ];
  for (const mutate of mutations) {
    const snapshot = activeSnapshot(); mutate(snapshot);
    expect(readRunSnapshot(snapshot, runContext).ok).toBe(false);
  }
  const reward = rewardSnapshot(); (reward.items.offer!.options[0] as any).itemId = 'item:missing';
  expect(encodeRunSave(reward, runContext).ok).toBe(false);
  const accessor = Object.defineProperty({}, 'items', { enumerable: true, get() { throw Error('getter'); } });
  expect(readRunSnapshot(accessor, runContext).ok).toBe(false);
});
it('keeps the authored catalog maximum roster, inventory and numeric widths inside the bound', () => {
  const snapshot: any = preparedSnapshot();
  snapshot.items.run = { ...snapshot.items.run, encounterIndex: 2, revision: 4, party: snapshot.items.run.party.map((h: any) =>
    ({ ...h, hp: runContext.catalog.heroes[h.heroId as keyof typeof runContext.catalog.heroes].stats.maxHp })) };
  snapshot.items.itemRevision = Number.MAX_SAFE_INTEGER;
  snapshot.items.ownership = { consumables: [{ itemId: 'item:healing_draught', quantity: 9 }],
    equipment: [{ instanceId: 'item-fixture:reward:0:option:1', itemId: 'item:warding_charm' },
      { instanceId: 'item-fixture:reward:1:option:0', itemId: 'item:aiming_charm' }],
    assignments: [{ heroId: 'fighter', slot: 'charm', instanceId: 'item-fixture:reward:0:option:1' },
      { heroId: 'ranger', slot: 'charm', instanceId: 'item-fixture:reward:1:option:0' }] };
  const catalog = runBattleCatalog(snapshot.items, runContext)!;
  const made = createBattle('map:ruined_approach', deriveRunSeed(snapshot.items.run.seed, 'encounter', 2), catalog); assert(made.ok);
  snapshot.battlefield = resolveRunBattlefield(snapshot.items,runContext)!.ok ? (resolveRunBattlefield(snapshot.items,runContext) as any).descriptor : null;
  snapshot.activeBattle = { ...made.state, commandCount: 10000, round: Number.MAX_SAFE_INTEGER };
  const encoded = encodeRunSave(snapshot, runContext); assert(encoded.ok);
  expect(encoded.text.length).toBeLessThan(5000);
  expect(decodeRunSave(encoded.text, runContext).ok).toBe(true);
  console.log(`Authored run stress snapshot: ${encoded.text.length} / ${RUN_SAVE_MAX_CODE_UNITS} code units`);
});

it.each(['seed','hash','source','encounter','version','extra','long','missing'])('rejects active battlefield descriptor mismatch: %s',problem=>{
 const snapshot:any=structuredClone(activeSnapshot());
 if(problem==='seed')snapshot.battlefield.layoutSeed++;
 if(problem==='hash')snapshot.battlefield.mapHash='sha256:'+'0'.repeat(64);
 if(problem==='source')snapshot.battlefield.kind='authored';
 if(problem==='encounter')snapshot.battlefield.encounterId='encounter:ruined_approach';
 if(problem==='version')snapshot.battlefield.generatorVersion=2;
 if(problem==='extra')snapshot.battlefield.attempt=0;
 if(problem==='long')snapshot.battlefield.mapId='map:'+'a'.repeat(1000);
 if(problem==='missing')delete snapshot.battlefield;
 expect(readRunSnapshot(snapshot,runContext).ok).toBe(false);
});

it('preserves equipped Guarded and historical defeated guard bytes, rejecting unsupported effect resources', () => {
  const original: any = activeSnapshot();
  original.items.ownership.assignments = [{ instanceId: original.items.ownership.equipment[0].instanceId, heroId: 'fighter', slot: 'charm' }];
  const catalog = runBattleCatalog(original.items, runContext)!;
  original.activeBattle = { ...original.activeBattle, versions: { ...original.activeBattle.versions, content: contentVersion(catalog) },
    units: original.activeBattle.units.map((u: any) => u.defId === 'fighter' ? { ...u, guarded: true } : u) };
  for (const defeated of [false, true]) {
    const snapshot = structuredClone(original);
    if (defeated) {
      snapshot.activeBattle.units[0].hp = 0;
      snapshot.activeBattle.activeIndex = snapshot.activeBattle.initiative.findIndex((id: number) => id !== 1);
    }
    const saved = encodeRunSave(snapshot, runContext); assert(saved.ok);
    const read = decodeRunSave(saved.text, runContext); assert(read.ok && read.state.activeBattle);
    expect(read.state).toEqual(snapshot); expect(encodeRunSave(read.state, runContext)).toEqual(saved);
    const fighter = read.state.activeBattle.units.find(u => u.defId === 'fighter')!;
    expect(combatStats(fighter, catalog).armorClass).toBe(catalog.heroes.fighter.stats.armorClass + (defeated ? 0 : 2));
    let live = snapshot.activeBattle, resumed = read.state.activeBattle;
    for (let i = 0; i < live.units.length; i++) {
      const command = { type: 'endTurn', unitId: live.initiative[live.activeIndex] };
      const a = dispatch(live, command, catalog), b = dispatch(resumed, command, catalog); expect(a).toEqual(b); assert(a.ok && b.ok);
      live = a.state; resumed = b.state;
    }
    expect(live.units.find((u: any) => u.defId === 'fighter').guarded).toBeUndefined();
    for (const field of ['statuses', 'resources']) {
      const bad = structuredClone(snapshot); bad.activeBattle.units[0][field] = [];
      expect(readRunSnapshot(bad, runContext).ok).toBe(false);
    }
  }
});
