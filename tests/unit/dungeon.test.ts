import { format20Dungeon, atEncounter, atDownstairs, atStairApproach, atCell, dungeonContactApproach, withLegacySight } from '../helpers/dungeonFixtures';
import { freshExploration, movableExploration, neighbors, poiCell } from '../../src/domain/exploration';
import { generateMap } from '../../src/map/generate';
import { applyBiome } from '../../src/map/biomes';
import { DEFAULT_BEHAVIORS, stepMovement } from '../../src/map/movement';
import { HERO_PROGRESSION } from '../../src/content/progression';
import { assert, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { dungeonCapacityFixture, dungeonVictoryBoundary, walkWitness } from '../helpers/dungeonFixtures';
import { DUNGEON_VICTORY_RECOVERY, dungeonStairStatus, clearedDungeonSlots, freshDungeon, freshLocalDungeon, newDungeonSeed, stepDungeon, dungeonBattle, dungeonOffer, floorDescriptor, floorMap, FloorCache, dungeonSeed, readDungeon, travelDungeon, startDungeonBattle, acceptDungeonBattle, dungeonItem, dungeonBoundary, type DungeonState, type DungeonResult } from '../../src/domain/dungeon';
import { encodeDungeon, decodeDungeon, encodeDungeonRollback, utf8Bytes } from '../../src/domain/dungeonSaveEnvelope';
import { dungeonContent, dungeonIdentity, previousDungeonIdentity } from '../../src/content/dungeon';
import { bothDungeonSlotsMissing, createDungeonStorage, resumableDungeonSlot, serializeBrowserDungeonWrite, DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_KEYS, DUNGEON_RECENT_BACKUP_KEY } from '../../src/persistence/dungeonStorage';
import { DungeonSession } from '../../src/app/DungeonSession';
import { LEGACY_ENCOUNTER_POLICY, encounterBattleCatalog, selectDungeonEncounter } from '../../src/domain/dungeonEncounters';
import { coldDungeonHistory, priorDungeonEnvelope } from '../helpers/dungeonFixtures';
import { dispatch } from '../../src/domain/turns';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { dungeonEncounterCatalog } from '../../src/content/dungeonEncounters';
import { resolveBattlefield } from '../../src/domain/battlefield';
import { RunHistory } from '../../src/app/RunHistory';
import { createRunRecordsStorage, RUN_RECORD_KEYS, selectedRunRecords } from '../../src/persistence/runRecordsStorage';
import * as battlefields from '../../src/domain/battlefield';
import { freshRunStats } from '../../src/domain/runStats';

it.each([
  { behavior: 'chase', slot: 1, expected: { x: 4, y: 7 } },
  { behavior: 'block', slot: 2, expected: { x: 5, y: 8 } },
])('saves the $behavior enemy at the correct cell after a dungeon step', ({ slot, expected }) => {
  const base = freshDungeon('pursuit', 0);
  const floor = base.floors[0];
  const exploration = movableExploration(floor.exploration, floor.descriptor.seed, 0, 'ready');
  // The player walks south from (6,7) to (6,8), two columns east of the pursuing enemy.
  const pois = exploration.pois.map((poi, index) => ({
    ...poi, ...(index === slot ? { x: 4, y: 8 } : index === 0 ? { x: 14, y: 12 } : { x: 13, y: 13 }),
  }));
  const width = floorMap(floor.descriptor).width;
  const state = atCell({ ...base, floors: [{ ...floor, exploration: { ...exploration, pois } }] }, 7 * width + 6);
  const result = stepDungeon(state, { id: state.id, revision: state.revision, depth: 1, destination: 8 * width + 6 });
  assert(result.ok);
  expect(result.state.floors[0].exploration.pois[slot]).toMatchObject(expected);
  const save = encodeDungeon(result.state);
  assert(save.ok);
  expect(decodeDungeon(save.text)).toEqual({ ok: true, state: result.state });
});

it('projects stair eligibility for both exploration versions without changing state or travel rejections', () => {
  const base = freshDungeon('stair-status', 1), descriptor = floorDescriptor(base.seed, 2);
  for (const depth of [1, 2]) for (const completed of [0, 1, 2, 3]) {
    for (const phase of ['ready', 'reward', 'battle', 'defeat'] as const) {
      for (const modern of [false, true]) {
        const floor = depth === 1 ? base.floors[0] : {
          descriptor, position: descriptor.upstairs,
          exploration: freshExploration(descriptor.seed, descriptor.upstairs, floorMap(descriptor)), completed: 0,
        };
        const exploration = modern ? movableExploration(floor.exploration, floor.descriptor.seed, completed, phase) : floor.exploration;
        const state: DungeonState = { ...base, depth, phase, floors: depth === 1
          ? [{ ...floor, completed, exploration }] : [base.floors[0], { ...floor, completed, exploration }] };
        const before = canonical(state);
        for (const direction of ['ascend', 'descend'] as const) {
          const expected = direction === 'ascend' && depth === 1 ? 'floorOne'
            : phase !== 'ready' ? phase : direction === 'descend' && completed < 3 ? 'encounters' : 'available';
          expect(dungeonStairStatus(state, direction)).toBe(expected);
          expect(travelDungeon(state, direction, state.revision - 1)).toEqual({ok:false,reason:'staleBoundary'});
          if (expected !== 'available') expect(travelDungeon(state, direction, state.revision)).toEqual({ok:false,reason:'lockedStairs'});
        }
        expect(canonical(state)).toBe(before);
      }
    }
  }
});

it('reads literal counter-only format 12 while retaining whole kills/moves and partial time', () => {
  const raw=readFileSync('tests/fixtures/saves/issue-270/counter-dungeon-v1.json','utf8'),old=JSON.parse(raw);
  expect(old).toMatchObject({format:12,payload:{stats:{version:1,coverage:'whole-run',activeMs:0}}});
  const read=decodeDungeon(raw);assert(read.ok);
  expect(read.state).toEqual({...old.payload,stats:{...old.payload.stats,version:2,timeCoverage:'since-upgrade'}});
  const encoded=encodeDungeon(read.state);assert(encoded.ok);expect(JSON.parse(encoded.text).format).toBe(13);
  expect(decodeDungeon(encoded.text)).toEqual(read);
});

it('checkpoints eligible exploration time without counting paused or closed sessions', async () => {
  const m = memory(), storage = createDungeonStorage(() => m); let now = 0;
  const initial = freshDungeon('dungeon-clock', 13, undefined, true);
  let owner = new DungeonSession(initial, storage, null, () => now);
  owner.setPlaytimeActive(true); now = 500; (await owner.flushPlaytime());
  expect(owner.snapshot.stats?.activeMs).toBe(0); // Startup is not admitted play.
  owner.playUnsaved(); owner.setPlaytimeActive(true); now = 1000; (await owner.flushPlaytime());
  expect(owner.snapshot.stats?.activeMs).toBe(500);
  now = 5000; (await owner.flushPlaytime()); expect(owner.snapshot.stats?.activeMs).toBe(500);
  const review = owner.inspect(); assert((await owner.retry(review))); owner.dispose();
  now = 100000; owner = new DungeonSession(initial, storage, null, () => now);
  assert(owner.continue(owner.inspect())); owner.setPlaytimeActive(true); now += 250;
  (await owner.flushPlaytime()); expect(owner.snapshot.stats?.activeMs).toBe(750);
});

it('starts legacy reward playtime at the first exploration checkpoint after decline', async () => {
  let now = 0;
  const initial = dungeonCapacityFixture(), data = memory(), storage = createDungeonStorage(() => data);
  assert(storage.save(initial).ok);
  const session = new DungeonSession(initial, storage, null, () => now);
  assert(session.continue(session.inspect()));
  assert(await session.dispatch({ ...dungeonBoundary(initial), type: 'declineReward', offerId: initial.offer!.id }));
  const declined = session.snapshot;
  expect(declined).toMatchObject({ phase: 'ready', offer: null, ownership: initial.ownership });
  expect(declined.revision).toBe(initial.revision + 1);
  expect(declined.stats).toBeUndefined();
  session.setPlaytimeActive(true);
  now = 250;
  await session.flushPlaytime();
  const saved = storage.inspect().primary; assert(saved.status === 'valid');
  expect(saved.state).toEqual({ ...declined, stats: { ...freshRunStats('since-upgrade'), activeMs: 250 } });
  session.dispose();
  const resumed = new DungeonSession(initial, storage, null, () => now);
  assert(resumed.continue(resumed.inspect()));
  expect(resumed.snapshot).toEqual(saved.state);
  const entered = walkWitness(resumed.snapshot);
  expect(entered.phase).toBe('battle');
  expect(entered.activeBattle?.outcome).toBe('ongoing');
  resumed.dispose();
});

it('clears an unsaved status when a later clock checkpoint recovers storage', async () => {
  const m=memory(),storage=createDungeonStorage(()=>m);let now=0;
  const owner=new DungeonSession(freshDungeon('clock-recovery',13,undefined,true),storage,null,()=>now);
  assert((await owner.save()));assert(owner.continue(owner.inspect()));owner.setPlaytimeActive(true);
  const write=m.setItem;m.setItem=()=>{throw Error('denied');};now=500;owner.setPlaytimeActive(true);
  expect(owner.hasUnsavedProgress).toBe(true);expect(owner.status).toContain('Progress unsaved');
  expect(owner.savesProgress).toBe(true);
  m.setItem=write;now=1000;owner.setPlaytimeActive(true);
  expect(owner.hasUnsavedProgress).toBe(false);expect(owner.status).toBe('Dungeon saved on this device');
});

it('checkpoints time with published steps and retains elapsed time without a ghost move on write refusal', async () => {
  const m=memory(),storage=createDungeonStorage(()=>m);let now=0;
  const initial=freshDungeon('step-clock',13,undefined,true),owner=new DungeonSession(initial,storage,null,()=>now);
  assert((await owner.save()));assert(owner.continue(owner.inspect()));owner.setPlaytimeActive(true);
  const floor=initial.floors[0],map=floorMap(floor.descriptor),destination=neighbors(floor.position,map.width,map.height)
    .find(cell=>map.cells[cell]&&!floor.exploration.pois.some(poi=>poiCell(poi,map.width)===cell))!;
  now=1000;assert((await owner.step({...owner.spatialBoundary,destination})));
  expect(owner.snapshot.stats).toMatchObject({activeMs:1000,movesTaken:1});
  const accepted=storage.inspect().primary;assert(accepted.status==='valid');expect(accepted.state.stats).toEqual(owner.snapshot.stats);
  const write=m.setItem;m.setItem=()=>{throw Error('denied');};now=2000;
  expect((await owner.step({...owner.spatialBoundary,destination:floor.position}))).toBe(false);
  expect(owner.snapshot.stats).toMatchObject({activeMs:2000,movesTaken:1});expect(owner.hasUnsavedProgress).toBe(true);
  expect(owner.snapshot.floors[0].position).toBe(destination);
  m.setItem=write;assert((await owner.retry(owner.inspect())));now=2500;
  assert((await owner.step({...owner.spatialBoundary,destination:floor.position})));
  expect(owner.snapshot.stats).toMatchObject({activeMs:2500,movesTaken:2});
});

it('roundtrips versioned stats and rejects malformed, downgraded and future dungeon payloads', async () => {
  const tracked = { ...freshDungeon('stats-save', 13), stats: { ...freshRunStats('since-upgrade'), movesTaken: 5, activeMs: 1234 } };
  const encoded = encodeDungeon(tracked); assert(encoded.ok);
  expect(JSON.parse(encoded.text).format).toBe(17); expect(decodeDungeon(encoded.text)).toEqual({ ok: true, state: tracked });
  for (const patch of [{ format: 10 }, { format: 11 }, { format: 12 }, { format: 14 },
    { payload: { ...tracked, stats: { ...tracked.stats, movesTaken: -1 } } },
    { payload: { ...tracked, stats: { ...tracked.stats, version: 3 } } },
    { payload: freshDungeon('stats-save', 13) }]) {
    const { digest: _, ...body } = { ...JSON.parse(encoded.text), ...patch };
    expect(decodeDungeon(JSON.stringify({ ...body, digest: hashJson(body) })).ok).toBe(false);
  }
});

it('binds the local recovery rule to its save format in both directions', () => {
  const local = format20Dungeon('new-local-envelope', 13);
  const { victoryRecovery: _, ...prior } = local;
  const survivorOnly = { ...prior, victoryRecovery: 'quarter-missing-hp-v1' } as const;
  const encoded = encodeDungeon(local), legacy = encodeDungeon(prior), oldLocal = encodeDungeon(survivorOnly);
  assert(encoded.ok && legacy.ok && oldLocal.ok);
  const { digest: _digest, ...body } = JSON.parse(encoded.text);
  const { digest: _legacyDigest, ...legacyBody } = JSON.parse(legacy.text);
  const { digest: _oldDigest, ...oldBody } = JSON.parse(oldLocal.text);
  const signed = (value: typeof body) => canonical({ ...value, digest: hashJson(value) });
  expect(body).toMatchObject({ format: 20, payload: { victoryRecovery: DUNGEON_VICTORY_RECOVERY } });
  expect(oldBody).toMatchObject({ format: 20, identity: 'sha256:f768d33099c1b88f23ccc5f6af6d912e910a77bc2fdef4c1e8770ca178ec6b0e' });
  expect(decodeDungeon(oldLocal.text)).toEqual({ ok: true, state: survivorOnly });
  expect(decodeDungeon(encoded.text)).toEqual({ ok: true, state: local });
  expect(decodeDungeon(legacy.text)).toEqual({ ok: true, state: prior });
  for (const input of [
    { ...legacyBody, payload: local },
    { ...body, payload: prior },
    { ...body, identity: legacyBody.identity },
    { ...body, payload: survivorOnly },
    { ...oldBody, payload: local },
    { ...body, payload: { ...local, victoryRecovery: 'future' } },
    { ...body, payload: { ...local, victoryRecovery: null } },
  ]) expect(decodeDungeon(signed(input)).ok).toBe(false);
});

it('keeps the selected recovery rule on local creation and both saved Continue paths', async () => {
  const data = memory(), storage = createDungeonStorage(() => data);
  const previous = freshDungeon('pre-feature', 13);
  assert(storage.save(previous).ok);
  const session = new DungeonSession(freshLocalDungeon('local-startup', 14), storage);
  session.playUnsaved();
  expect(session.snapshot.victoryRecovery).toBe(DUNGEON_VICTORY_RECOVERY);
  const previousReview = session.inspect();
  assert(session.continue(previousReview, 'primary'));
  expect(session.snapshot).toEqual(previous);

  assert(await session.replace(session.inspect(), 'new-local-save', 14));
  const local = session.snapshot;
  expect(local.victoryRecovery).toBe(DUNGEON_VICTORY_RECOVERY);
  const floor = local.floors[0], map = floorMap(floor.descriptor);
  const destination = neighbors(floor.position, map.width, map.height)
    .find(cell => map.cells[cell] && !floor.exploration.pois.some(poi => poiCell(poi, map.width) === cell));
  assert(destination !== undefined);
  assert(await session.step({ ...session.spatialBoundary, destination }));
  const saved = session.snapshot;
  for (const [slot, state] of [['primary', saved], ['backup', local]] as const) {
    const next = new DungeonSession(freshDungeon('continue-local', 15), storage);
    assert(next.continue(next.inspect(), slot));
    expect(next.snapshot).toEqual(state);
  }
});

it('counts published exploration exactly once across reload and preserves counters on failed writes', async () => {
  const m = memory(), storage = createDungeonStorage(() => m), initial = freshDungeon('stats-step', 13, undefined, true);
  let owner = new DungeonSession(initial, storage); assert((await owner.save()));
  const f = initial.floors[0], map = floorMap(f.descriptor), destination = neighbors(f.position, map.width, map.height)
    .find(cell => map.cells[cell] && !f.exploration.pois.some(poi => poiCell(poi, map.width) === cell))!;
  const command = { ...owner.spatialBoundary, destination };
  expect((await owner.step(command))).toBe(true); expect(owner.snapshot.stats?.movesTaken).toBe(1);
  expect((await owner.step(command))).toBe(false); expect(owner.snapshot.stats?.movesTaken).toBe(1);
  const saved = owner.snapshot; owner.dispose(); owner = new DungeonSession(initial, storage);
  assert(owner.continue(owner.inspect())); expect(owner.snapshot).toEqual(saved);
  const write = m.setItem; m.setItem = () => { throw Error('denied'); };
  expect((await owner.step({ ...owner.spatialBoundary, destination: f.position }))).toBe(false);
  expect(owner.snapshot).toEqual(saved); m.setItem = write;
  expect((await owner.step({ ...owner.spatialBoundary, destination: f.position }))).toBe(true);
  expect(owner.snapshot.stats?.movesTaken).toBe(2);
  const testing = new DungeonSession(initial, null); expect(testing.snapshot.stats).toBeUndefined();
  expect((await testing.step(command))).toBe(true); expect(testing.snapshot.stats).toBeUndefined();
});
const good = (r: DungeonResult) => { expect(r.ok).toBe(true); if (!r.ok) throw Error(r.reason); return r.state; };
const fresh = () => freshDungeon('test-dungeon', 13);
// These histories share a seed. Cache only the durable descriptor and give each fixture its own copy.
const historyDescriptors = new Map<string, ReturnType<typeof floorDescriptor>>();
function historicalFloor(seed: number, depth: number, stair: 'upstairs' | 'downstairs', completed: number) {
  const cache = new FloorCache(1);
  const key = `${seed}:${depth}`;
  let saved = historyDescriptors.get(key);
  if (!saved) {
    saved = floorDescriptor(seed, depth, cache);
    historyDescriptors.set(key, saved);
  }
  const descriptor = structuredClone(saved);
  const position = descriptor[stair];
  return { descriptor, position, completed, exploration: freshExploration(descriptor.seed, position, floorMap(descriptor, cache)) };
}
it.each(['issue-165/dungeon.json','issue-166/dungeon.json','issue-166/dungeon-main8.json'])('retains exact %s previous-format dungeon bytes for recovery/export without migration',fixture=>{
  const raw=readFileSync(`tests/fixtures/saves/${fixture}`,'utf8'),primary = ' ' + raw, backup = raw + '\n', data=new Map([[DUNGEON_KEYS.primary,primary],[DUNGEON_KEYS.backup,backup]]);
  const storage={getItem:(key:string)=>data.get(key as typeof DUNGEON_KEYS.primary)??null,setItem:(key:string,value:string)=>{throw Error(`Unexpected write ${key} ${value.length}`);},removeItem:()=>{throw Error('Unexpected removal');}};
  const store=createDungeonStorage(()=>storage),review=store.inspect();expect(review.primary).toEqual({status:'invalid',text:primary,reason:'incompatible'});
  expect(review.backup).toEqual({status:'invalid',text:backup,reason:'incompatible'});
  expect(store.save(fresh())).toEqual({ok:false,reason:'recoveryRequired'});expect(new DungeonSession(fresh(),store).exports(review)).toEqual([
    { label: 'primary save', text: primary }, { label: 'backup save', text: backup },
  ]);
});
it.each(['active', 'reward'])('loads the exact pre-consumable dungeon %s save and preserves its pending offer or battle', phase => {
  const text = readFileSync(`tests/fixtures/saves/issue-172/dungeon-${phase}.json`, 'utf8');
  const previous = JSON.parse(text);
  expect(previous.format).toBe(9);
  const read = decodeDungeon(text); assert(read.ok);
  expect(read.state).toEqual(previous.payload);
  const current = encodeDungeon(read.state); assert(current.ok);
  expect(JSON.parse(current.text).format).toBe(10);
  expect(decodeDungeon(current.text)).toEqual(read);
  if (phase === 'reward') {
    const offer = read.state.offer!; expect(offer.version).toBe(1);
    const claimed = dungeonItem(read.state, { ...dungeonBoundary(read.state), type: 'claimReward',
      offerId: offer.id, itemId: offer.options[0].itemId });
    assert(claimed.ok); expect(claimed.state.phase).toBe('ready');
    expect(claimed.state.offer).toBeNull();
  }
  expect(decodeDungeon(JSON.stringify({ ...previous, digest: `sha256:${'0'.repeat(64)}` }))).toEqual({ ok: false, reason: 'digest' });
});
it('labels wall-aware saves and rejects signed payloads with the wrong sight format', () => {
  const state = fresh();
  const rewrap = (text: string, format: number) => {
    const { kind, identity, payload } = JSON.parse(text);
    const body = { kind, format, identity, payload };
    return canonical({ ...body, digest: hashJson(body) });
  };
  const wallAware = encodeDungeon(state); assert(wallAware.ok);
  expect(JSON.parse(wallAware.text).format).toBe(14);
  expect(decodeDungeon(wallAware.text)).toEqual({ ok: true, state });
  expect(decodeDungeon(rewrap(wallAware.text, 10))).toEqual({ ok: false, reason: 'incompatible' });
  expect(decodeDungeon(rewrap(wallAware.text, 12))).toEqual({ ok: true, state });
  expect(decodeDungeon(rewrap(wallAware.text, 15))).toEqual({ ok: false, reason: 'invalidState' });
  const legacy = withLegacySight(state), old = encodeDungeon(legacy); assert(old.ok);
  expect(JSON.parse(old.text).format).toBe(10);
  expect(decodeDungeon(old.text)).toEqual({ ok: true, state: legacy });
  expect(decodeDungeon(rewrap(old.text, 14))).toEqual({ ok: false, reason: 'incompatible' });
});
it.each([false, true])('keeps a pre-fog backup after repeated writes (migrated: %s)', migrated => {
  const initial = migrated ? withLegacySight(fresh()) : fresh();
  const data = memory(), storage = createDungeonStorage(() => data);
  expect(storage.save(initial).ok).toBe(true);
  const original = storage.inspect().primary.text;
  const step = (s: DungeonState) => {
    const floor = s.floors[0], map = floorMap(floor.descriptor);
    const destination = neighbors(floor.position, map.width, map.height).find(cell => map.cells[cell])!;
    return good(stepDungeon(s, { id: s.id, depth: s.depth, revision: s.revision, destination }));
  };
  const first = step(initial);
  expect(storage.save(first, original).ok).toBe(true);
  if (migrated) expect(storage.inspect().backup.text).toBe(original);
  const second = step(first);
  expect(storage.save(second, storage.inspect().primary.text).ok).toBe(true);
  const saved = storage.inspect();
  assert(saved.primary.status === 'valid' && saved.backup.status === 'valid');
  expect(JSON.parse(saved.primary.text).format).toBe(14);
  expect(saved.primary.state).toEqual(second);
  expect(JSON.parse(saved.backup.text).format).toBe(10);
  const rollback = decodeDungeon(saved.backup.text); assert(rollback.ok);
  expect(rollback.state.floors[0].exploration.sightVersion).toBeUndefined();
  expect(rollback.state.floors[0].exploration.revealed).toEqual(expect.arrayContaining([...first.floors[0].exploration.revealed]));
  expect(saved.backup.state).toEqual(first);
  data.setItem(DUNGEON_KEYS.primary, '{broken');
  const restartedStorage = createDungeonStorage(() => data);
  const session = new DungeonSession(initial, restartedStorage), review = session.inspect();
  const exports = session.exports(review);
  expect(exports.find(entry => entry.label === 'pre-fog backup save')?.text).toBe(saved.backup.text);
  expect(decodeDungeon(exports.find(entry => entry.label === 'backup save')!.text)).toEqual({ ok: true, state: first });
  expect(session.continue(review)).toBe(true);
  expect(session.snapshot).toEqual(first);

  const reviewed = session.inspect();
  const replacement = encodeDungeonRollback(second); assert(replacement.ok);
  data.setItem(DUNGEON_KEYS.backup, replacement.text);
  expect(session.continue(reviewed, 'backup')).toBe(false);
  const changed = restartedStorage.inspect().backup; assert(changed.status === 'valid');
  expect(changed.checkpoint).toBeUndefined();
  expect(changed.state.floors[0].exploration.sightVersion).toBeUndefined();
});

it('keeps the previous exact checkpoint when a backup rotation is interrupted', async () => {
  const initial = fresh(), data = memory(), storage = createDungeonStorage(() => data);
  expect(storage.save(initial).ok).toBe(true);
  const floor = initial.floors[0], map = floorMap(floor.descriptor);
  const next = good(stepDungeon(initial, { id: initial.id, depth: initial.depth, revision: initial.revision,
    destination: neighbors(floor.position, map.width, map.height).find(cell => map.cells[cell])! }));
  expect(storage.save(next).ok).toBe(true);
  const write = data.setItem;
  data.setItem = (key, value) => {
    if (key === DUNGEON_KEYS.backup) throw Object.assign(Error('denied'), { name: 'SecurityError' });
    write(key, value);
  };
  expect(storage.save(next)).toEqual({ ok: false, reason: 'security' });
  const currentStorage = createDungeonStorage(() => data);
  const backup = currentStorage.inspect().backup; assert(backup.status === 'valid');
  expect(backup.state).toEqual(initial);
  const session = new DungeonSession(next, currentStorage), reviewed = session.inspect();
  const continued = new DungeonSession(next, currentStorage);
  assert(continued.continue(continued.inspect(), 'backup'));
  write(DUNGEON_BACKUP_CHECKPOINT_KEY, 'corrupt');
  expect(await continued.save()).toBe(false);
  expect(continued.status).toContain('changed');
  expect(session.continue(reviewed, 'backup')).toBe(false);
  const fallback = currentStorage.inspect().backup; assert(fallback.status === 'valid');
  expect(fallback.state.floors[0].exploration.sightVersion).toBeUndefined();
  expect(currentStorage.remove('backup', fallback.text, null).ok).toBe(true);
  expect(data.getItem(DUNGEON_BACKUP_CHECKPOINT_KEY)).toBeNull();
});

it.each(['backup', 'primary'] as const)('refuses to acknowledge a save if another tab removes its checkpoint during the %s write', writeSlot => {
  const initial = fresh(), data = memory(), writer = createDungeonStorage(() => data);
  const remover = createDungeonStorage(() => data);
  expect(writer.save(initial).ok).toBe(true);
  const floor = initial.floors[0], map = floorMap(floor.descriptor);
  const next = good(stepDungeon(initial, { id: initial.id, depth: initial.depth, revision: initial.revision,
    destination: neighbors(floor.position, map.width, map.height).find(cell => map.cells[cell])! }));
  expect(writer.save(next).ok).toBe(true);
  const reviewed = remover.inspect().backup, previousPrimary = writer.lastSavedText();
  assert(reviewed.status === 'valid' && reviewed.checkpoint);
  const write = data.setItem;
  data.setItem = (key, value) => {
    if (key === DUNGEON_KEYS[writeSlot]) {
      const backup = writeSlot === 'backup' ? reviewed : remover.inspect().backup;
      assert(backup.status === 'valid' && backup.checkpoint);
      expect(remover.remove('backup', backup.text, backup.checkpoint)).toEqual({ ok: true });
    }
    write(key, value);
  };
  const candidate = { ...next, revision: next.revision + 1 };
  expect(writer.save(candidate, previousPrimary)).toEqual({ ok: false, reason: 'uncertainWrite' });
  expect(writer.lastSavedText()).toBe(previousPrimary);
  expect(writer.save(candidate)).toEqual({ ok: false, reason: 'uncertainWrite' });
  const primary = writer.inspect().primary; assert(primary.status === 'valid');
  expect(primary.state).toEqual(writeSlot === 'backup' ? next : candidate);

  data.setItem = write;
  const recovery = writer.inspect();
  expect(writer.acknowledge(recovery)).toBe(true);
  expect(writer.save(candidate, recovery.primary.text)).toEqual({ ok: true });
  const restored = writer.inspect().backup; assert(restored.status === 'valid');
  expect(restored.state).toEqual(primary.state);
});

function win(s: DungeonState) {
  s = good(startDungeonBattle(atEncounter(s)));
  const b = s.activeBattle!;
  return good(acceptDungeonBattle(s, { ...b, outcome: 'playerWin', units: b.units.map(u => u.side === 'enemy' ? { ...u, hp: 0 } : u) }));
}

it('commits level-up healing and victory statistics once when presentation completion is repeated', async () => {
  const fixture = dungeonVictoryBoundary(1, 1); assert(fixture);
  const data = memory(), storage = createDungeonStorage(() => data);
  assert(storage.save(fixture.snapshot).ok);
  const dungeon = new DungeonSession(fixture.snapshot, storage);
  assert(dungeon.continue(dungeon.inspect()));
  const battle = await dungeon.startEncounter(); assert(battle);
  battle.prepare(fixture.command);
  const step = battle.confirm(); assert(step);
  const committed = dungeon.snapshot;
  const expected = good(acceptDungeonBattle(fixture.snapshot, battle.state));
  expect(committed).toEqual({ ...expected, stats: expect.objectContaining({
    coverage: 'since-upgrade', enemiesKilled: 1, movesTaken: 0,
    boundary: { battle: 1, command: battle.state.commandCount },
  }) });
  const leveled = committed.party.filter((hero, i) => hero.level > fixture.snapshot.party[i].level);
  expect(leveled.length).toBeGreaterThan(0);
  for (const hero of leveled) expect(hero.hp).toBe(hero.maxHp);
  expect(committed.phase).toBe('reward');
  battle.finishPresentation(step.token);
  expect(battle.phase).toBe('ended');
  battle.finishPresentation(step.token);
  expect(dungeon.snapshot).toEqual(committed);
});

it('discards a pending victory presentation when replacing a saved dungeon', async () => {
  const fixture = dungeonVictoryBoundary(1, 0); assert(fixture);
  const data = memory();
  const storage = createDungeonStorage(() => data);
  assert(storage.save(fixture.snapshot).ok);
  const dungeon = new DungeonSession(fixture.snapshot, storage);
  assert(dungeon.continue(dungeon.inspect()));
  const battle = await dungeon.startEncounter(); assert(battle);
  battle.prepare(fixture.command);
  const step = battle.confirm(); assert(step);
  expect(battle.phase).toBe('presenting');
  expect(dungeon.completedBattle).toBeTruthy();

  assert(await dungeon.replace(dungeon.inspect(), 'replacement-dungeon', fixture.snapshot.seed + 1));
  const replacement = dungeon.snapshot;
  const saved = data.getItem(DUNGEON_KEYS.primary);
  expect(replacement.ownership).toEqual({ consumables: [], equipment: [], assignments: [] });
  battle.finishPresentation(step.token);
  expect(battle.phase).toBe('disposed');
  expect(dungeon.completedBattle).toBeNull();
  expect(dungeon.snapshot).toEqual(replacement);
  expect(data.getItem(DUNGEON_KEYS.primary)).toBe(saved);
});

it.each([false, true])('versions final reward saves and keeps a rollback checkpoint (tracked: %s)', tracked => {
  const fixture = dungeonVictoryBoundary(5, 2); assert(fixture);
  const entry = tracked ? { ...fixture.snapshot, stats: freshRunStats() } : fixture.snapshot;
  const resolved = dispatch(entry.activeBattle!, fixture.command, dungeonBattle(entry)!.catalog);
  assert(resolved.ok);
  const pending = good(acceptDungeonBattle(entry, resolved.state));
  const offer = pending.offer; assert(offer);
  const charm = offer.options.find(({ itemId }) => dungeonContent.items[itemId].kind === 'equipment'); assert(charm);
  const claimed = good(dungeonItem(pending, {
    ...dungeonBoundary(pending), type: 'claimReward', offerId: offer.id, itemId: charm.itemId,
  }));
  expect(claimed.phase).toBe('ready');
  expect(claimed.offer).toBeNull();
  expect(claimed.ownership.equipment.map(item => item.itemId)).toEqual([
    ...pending.ownership.equipment.map(item => item.itemId), charm.itemId,
  ]);
  const declined = good(dungeonItem(pending, {
    ...dungeonBoundary(pending), type: 'declineReward', offerId: offer.id,
  }));

  const original = encodeDungeon(entry); assert(original.ok);
  const { format, identity } = JSON.parse(original.text);
  expect(format).toBe(tracked ? 17 : 15);
  expect(decodeDungeon(original.text)).toEqual({ ok: true, state: entry });
  for (const state of [pending, claimed]) {
    const saved = encodeDungeon(state); assert(saved.ok);
    const envelope = JSON.parse(saved.text);
    expect(envelope.format).toBe(tracked ? 17 : 14);
    expect(envelope.identity).not.toBe(identity);
    expect(decodeDungeon(saved.text)).toEqual({ ok: true, state });
    // The first PR preview used the old identity. Continue can still read those saves.
    const preview = { kind: envelope.kind, format: envelope.format, identity, payload: state };
    expect(decodeDungeon(canonical({ ...preview, digest: hashJson(preview) }))).toEqual({ ok: true, state });
  }
  const resolvedWithoutCharm = encodeDungeon(declined); assert(resolvedWithoutCharm.ok);
  expect(JSON.parse(resolvedWithoutCharm.text).identity).toBe(identity);
  expect(decodeDungeon(resolvedWithoutCharm.text)).toEqual({ ok: true, state: declined });

  const data = memory(), storage = createDungeonStorage(() => data);
  assert(storage.save(entry).ok);
  assert(storage.save(pending).ok);
  const checkpoint = storage.inspect().backup; assert(checkpoint.status === 'valid');
  expect(JSON.parse(checkpoint.text).identity).toBe(identity);
  expect(checkpoint.state.floors[0].completed).toBe(2);
  assert(storage.save(claimed).ok);
  const descended = good(travelDungeon(atDownstairs(claimed), 'descend', claimed.revision));
  assert(storage.save(descended).ok);
  const reopened = createDungeonStorage(() => data).inspect();
  expect(reopened.primary).toMatchObject({ status: 'valid', state: descended });
  expect(reopened.backup).toEqual(checkpoint);
});

it.each([false, true])('keeps rolling recovery and a pre-Hobgoblin rollback checkpoint (tracked: %s)', tracked => {
  const seed = Array.from({ length: 64 }, (_, index) => index)
    .find(index => selectDungeonEncounter(index, 2, 1).mapId === 'hobgoblin_formation');
  assert(seed !== undefined);
  const before = good(readDungeon(atDownstairs(clearFloor(freshDungeon('hobgoblin-rollback', seed, undefined, tracked)))));
  const data = memory(), store = createDungeonStorage(() => data);
  expect(store.save(before)).toEqual({ ok: true });

  const entered = good(travelDungeon(before, 'descend', before.revision));
  expect(store.save(entered)).toEqual({ ok: true });
  const checkpoint = store.inspect().backup;
  assert(checkpoint.status === 'valid');
  expect(checkpoint.state).toEqual(before);

  const finishedSecond = good(readDungeon(clearFloor(entered)));
  expect(store.save(finishedSecond)).toEqual({ ok: true });
  const third = good(travelDungeon(finishedSecond, 'descend', finishedSecond.revision));
  const reopened = createDungeonStorage(() => data);
  expect(reopened.save(third)).toEqual({ ok: true });
  expect(reopened.inspect()).toMatchObject({
    primary: { status: 'valid', state: third },
    backup: { status: 'valid', state: finishedSecond },
  });
  expect(data.getItem(DUNGEON_KEYS.backup)).toBe(checkpoint.text);

  // The previous build can save from the rollback checkpoint while leaving the newer key alone.
  const rolledBack = memory();
  for (const [key, text] of data.values) rolledBack.setItem(key, text);
  const previousBuildSave = encodeDungeon({ ...before, revision: before.revision + 1 });
  assert(previousBuildSave.ok);
  rolledBack.setItem(DUNGEON_KEYS.primary, previousBuildSave.text);
  const upgradedAgain = createDungeonStorage(() => rolledBack);
  expect(upgradedAgain.inspect().backup).toEqual(checkpoint);
  expect(upgradedAgain.remove('primary', previousBuildSave.text)).toEqual({ ok: true });
  expect(upgradedAgain.inspect().backup).toEqual(checkpoint);
  expect(rolledBack.getItem(DUNGEON_RECENT_BACKUP_KEY)).toBeNull();

  data.setItem(DUNGEON_KEYS.primary, 'corrupt');
  const recovery = createDungeonStorage(() => data);
  const recent = data.getItem(DUNGEON_RECENT_BACKUP_KEY);
  assert(recent);
  data.setItem(DUNGEON_RECENT_BACKUP_KEY, recent + '!');
  expect(recovery.inspect().backup).toEqual(checkpoint);
  data.setItem(DUNGEON_RECENT_BACKUP_KEY, recent);
  const session = new DungeonSession(before, recovery);
  const review = session.inspect();
  expect(resumableDungeonSlot(review)).toBe('backup');
  expect(session.continue(review)).toBe(true);
  expect(session.snapshot).toEqual(finishedSecond);
  expect(recovery.remove('primary', 'corrupt')).toEqual({ ok: true });
  expect(recovery.save(finishedSecond, null)).toEqual({ ok: true });
  const resumed = recovery.inspect().backup;
  assert(resumed.status === 'valid');
  expect(resumed.state).toEqual(finishedSecond);
  expect(data.getItem(DUNGEON_KEYS.backup)).toBe(checkpoint.text);
  expect(recovery.remove('backup', resumed.text, null)).toEqual({ ok: true });
  expect(data.getItem(DUNGEON_KEYS.backup)).toBeNull();
  expect(data.getItem(DUNGEON_RECENT_BACKUP_KEY)).toBeNull();
  session.dispose();
});

export function clearFloor(s: DungeonState) {
  for (let i = 0; i < 3; i++) {
    s = win(s);
    if (s.offer) s = good(dungeonItem(s, { ...dungeonBoundary(s), type: 'claimReward', offerId: s.offer.id, itemId: s.offer.options[0].itemId }));
  }
  return atDownstairs(s);
}
async function enterStairs(session: DungeonSession, direction: 'ascend' | 'descend' = 'descend') {
  const s = session.snapshot, f = s.floors[s.depth-1];
  return (await session.step({id:s.id,depth:s.depth,revision:s.revision,destination:direction === 'ascend' ? f.descriptor.upstairs : f.descriptor.downstairs}));
}
function memory() {
  const values = new Map<string,string>();
  return { values, getItem: (k: string) => values.get(k) ?? null, setItem: (k: string,v: string) => { values.set(k,v); }, removeItem: (k: string) => { values.delete(k); } };
}

describe('dungeon run history boundaries', () => {
  function fixture() {
    const m = memory(), storage = createDungeonStorage(() => m);
    const records = createRunRecordsStorage(() => m, async action => action());
    const history = new RunHistory('dungeon', records, () => 200);
    return { m, storage, records, history, rows: () => selectedRunRecords(records.inspect())?.records ?? [] };
  }
  it.each(['terminal', 'same run', 'different run'])('reconciles defeat and checks the %s backup without changing save bytes', async backupKind => {
    const f = fixture(), entry = good(startDungeonBattle(atEncounter(fresh()))), battle = entry.activeBattle!;
    const terminal = good(acceptDungeonBattle(entry, { ...battle, outcome: 'playerLoss',
      units: battle.units.map(unit => unit.side === 'player' ? { ...unit, hp: 0 } : unit) }));
    const backup = backupKind === 'different run' ? freshDungeon('different-run', 14) : entry;
    if (backupKind !== 'terminal') assert(f.storage.save(backup).ok);
    assert(f.storage.save(terminal).ok);
    const bytes = [f.m.getItem(DUNGEON_KEYS.primary), f.m.getItem(DUNGEON_KEYS.backup)];
    const session = new DungeonSession(freshDungeon('placeholder', 14), f.storage, f.history);
    expect(f.m.getItem(RUN_RECORD_KEYS.primary)).toBeNull();
    const review = session.inspect();
    expect(session.continue(review, 'primary')).toBe(false);
    await f.history.reconcileDungeonDefeat(review);
    expect(f.rows()).toMatchObject([{ id: terminal.id, outcome: 'defeat', recordedAt: 200, battlesWon: 0 }]);
    await f.history.reconcileDungeonDefeat(review);
    if (backupKind === 'same run') expect(await session.remove('primary', review)).toBe(false);
    const playableBackup = backupKind === 'different run';
    if (!playableBackup) expect(session.continue(review, 'backup')).toBe(false);
    expect(session.continue(review)).toBe(playableBackup);
    if (playableBackup) expect(session.snapshot).toEqual(backup);
    else expect(session.snapshot.id).toBe('placeholder');
    await f.history.whenIdle();
    expect(f.rows()).toHaveLength(1);
    expect([f.m.getItem(DUNGEON_KEYS.primary), f.m.getItem(DUNGEON_KEYS.backup)]).toEqual(bytes);
  });
  it.each(['primary', 'backup'] as const)('refuses stale Retry and records defeat from the %s slot', async slot => {
    const f = fixture(), entry = good(startDungeonBattle(atEncounter(fresh()))), battle = entry.activeBattle!;
    const defeated = good(acceptDungeonBattle(entry, { ...battle, outcome: 'playerLoss',
      units: battle.units.map(unit => unit.side === 'player' ? { ...unit, hp: 0 } : unit) }));
    assert(f.storage.save(entry).ok);
    const owner = new DungeonSession(entry, f.storage, f.history);
    assert(owner.continue(owner.inspect()));
    assert(f.storage.save(defeated).ok);
    if (slot === 'backup') {
      // A previous client may already have rotated the defeat out of primary.
      f.m.setItem(DUNGEON_KEYS.backup, f.m.getItem(DUNGEON_KEYS.primary)!);
      const saved = encodeDungeon(entry); assert(saved.ok);
      f.m.setItem(DUNGEON_KEYS.primary, saved.text);
    }
    const review = owner.inspect();
    expect(owner.retryWouldReplaceSave(review)).toBe(false);
    expect(await owner.retry(review)).toBe(false);
    expect(owner.status).toContain('defeat');
    expect(await owner.save()).toBe(false);
    expect(f.storage.inspect()).toEqual(review);
    expect(resumableDungeonSlot(review)).toBeNull();
    await f.history.reconcileDungeonDefeat(review);
    await f.history.reconcileDungeonDefeat(review);
    expect(f.rows()).toMatchObject([{ id: entry.id, outcome: 'defeat' }]);
  });
  it.each(['unsaved', 'changed', 'lock-denied'] as const)('records a legally accepted defeat independently of active saves %s', async mode => {
    const f = fixture(), initial = fresh(), injured = atEncounter({ ...initial,
      party: initial.party.map(hero => ({ ...hero, hp: hero.heroId === 'fighter' ? 1 : 0 })),
    });
    let denied=false;
    const session = new DungeonSession(injured, f.storage, f.history, undefined, (task,unavailable)=>denied?unavailable():task());
    if (mode === 'unsaved') session.playUnsaved();
    const battle = (await session.startEncounter()); assert(battle);
    if (mode === 'lock-denied') denied=true;
    if (mode === 'changed') {
      const other = createDungeonStorage(() => f.m);
      assert(other.save(freshDungeon('another-tab', 14)).ok);
    }
    const bytes = [f.m.getItem(DUNGEON_KEYS.primary), f.m.getItem(DUNGEON_KEYS.backup)];
    for (let count = 0; count < 1000 && battle.phase !== 'ended'; count++) {
      const step = battle.phase === 'enemy' ? battle.nextEnemy()
        : (battle.prepare({ type: 'endTurn', unitId: battle.active.id }), battle.confirm());
      assert(step); battle.finishPresentation(step.token);
    }
    expect(session.phase).toBe('defeat'); await f.history.whenIdle();
    expect(f.rows()).toMatchObject([{ id: injured.id, outcome: 'defeat', recordedAt: 200, battlesWon: 0 }]);
    expect([f.m.getItem(DUNGEON_KEYS.primary), f.m.getItem(DUNGEON_KEYS.backup)]).toEqual(bytes);
    session.dispose();
  });
  it('continues a counter-only save read-only and ranks only known statistics on replacement', async () => {
    const f = fixture();
    const raw = readFileSync('tests/fixtures/saves/issue-270/counter-dungeon-v1.json', 'utf8');
    const old = JSON.parse(raw).payload;
    f.m.setItem(DUNGEON_KEYS.primary, raw);
    f.m.setItem(DUNGEON_KEYS.backup, raw);
    const session = new DungeonSession(fresh(), f.storage, f.history);
    assert(session.continue(session.inspect()));
    await f.history.whenIdle();
    const stats = { version: 2, coverage: 'whole-run', timeCoverage: 'since-upgrade',
      enemiesKilled: old.stats.enemiesKilled, movesTaken: old.stats.movesTaken };
    expect(session.snapshot.stats).toMatchObject(stats);
    expect([f.m.getItem(DUNGEON_KEYS.primary), f.m.getItem(DUNGEON_KEYS.backup)]).toEqual([raw, raw]);

    assert(await session.replace(session.inspect(), 'timed-new-dungeon', 14));
    await f.history.whenIdle();
    const history = selectedRunRecords(f.records.inspect());
    assert(history);
    expect(history.records).toMatchObject([{ id: old.id, stats }]);
    expect(history.bests.dungeon.enemiesKilled?.id).toBe(old.id);
    expect(history.bests.dungeon.movesTaken?.id).toBe(old.id);
    expect(history.bests.dungeon.activeMs).toBeUndefined();
    const next = JSON.parse(f.m.getItem(DUNGEON_KEYS.primary)!);
    expect(next).toMatchObject({ format: 24, payload: {
      id: 'timed-new-dungeon', victoryRecovery: DUNGEON_VICTORY_RECOVERY,
      stats: { version: 2, coverage: 'whole-run', timeCoverage: 'whole-run' },
    } });
    session.dispose();
  });
  it('does not end a cleared floor or continued descent, and records the reviewed old journey rather than a placeholder', async () => {
    const f = fixture(), cleared = atStairApproach(clearFloor(fresh())); assert(f.storage.save(cleared).ok);
    const session = new DungeonSession(freshDungeon('placeholder', 14), f.storage, f.history);
    assert(session.continue(session.inspect())); await f.history.whenIdle(); expect(f.rows()).toEqual([]);
    assert((await enterStairs(session))); await f.history.whenIdle(); expect(session.snapshot.depth).toBe(2); expect(f.rows()).toEqual([]);
    const before = session.snapshot;
    assert(await session.replace(session.inspect(), 'dungeon-next', 15)); await f.history.whenIdle();
    expect(f.rows()).toMatchObject([{ id: before.id, outcome: 'abandoned', battlesWon: 3, floorsCleared: 1, deepestFloor: 2 }]);
    expect(session.snapshot.id).toBe('dungeon-next');
  });
  it.each(['stale', 'partial'])('refuses %s replacement without inventing abandonment', async failure => {
    const f = fixture(), initial = fresh(); assert(f.storage.save(initial).ok);
    const session = new DungeonSession(initial, f.storage, f.history); assert(session.continue(session.inspect())); await f.history.whenIdle();
    const review = session.inspect(), before = [f.m.getItem(DUNGEON_KEYS.primary), f.m.getItem(DUNGEON_KEYS.backup)];
    if (failure === 'stale') f.m.setItem(DUNGEON_KEYS.primary, 'changed while reviewing');
    else { const write = f.m.setItem; f.m.setItem = (key, text) => { if (key === DUNGEON_KEYS.primary) throw Error('denied'); write(key, text); }; }
    expect(await session.replace(review, 'dungeon-next', 14)).toBe(false); await f.history.whenIdle();
    expect(session.snapshot).toEqual(initial); expect(f.rows()).toEqual([]);
    expect(selectedRunRecords(f.records.inspect())?.receipts.dungeon?.kind).not.toBe('pending');
    expect(f.m.getItem(DUNGEON_KEYS.backup)).toBe(before[1]);
  });
  it('does not record the first New Game or acquire history for a testing dungeon', async () => {
    const f = fixture(), session = new DungeonSession(fresh(), f.storage, f.history);
    assert(await session.replace(session.inspect(), 'first-admitted', 14));
    expect(f.m.getItem(RUN_RECORD_KEYS.primary)).toBeNull();
    const testing = new DungeonSession(fresh(), null, new RunHistory('dungeon', createRunRecordsStorage(() => { throw Error('History acquired'); })));
    expect(testing.history).toBeNull(); expect(testing.restart('temporary', 14)).toBe(true);
    expect(testing.savesProgress).toBe(false); testing.playUnsaved(); expect(testing.savesProgress).toBe(false);
  });
  it('records replacement of an explicitly started unsaved dungeon before its first move', async () => {
    const f = fixture(), initial = fresh(), session = new DungeonSession(initial, f.storage, f.history);
    session.playUnsaved();
    assert(await session.replace(session.inspect(), 'after-unsaved-start', 14)); await f.history.whenIdle();
    expect(f.rows()).toMatchObject([{ id: initial.id, outcome: 'abandoned', battlesWon: 0 }]);
  });
  it.each(['accepted', 'stale', 'partial'] as const)('records the distinct saved and admitted unsaved dungeon only when replacement is %s', async result => {
    const f = fixture(), saved = { ...fresh(), stats: { ...freshRunStats(), movesTaken: 6, activeMs: 5000 } };
    const live = freshDungeon('unsaved-live-dungeon', 23, undefined, true);
    assert(f.storage.save(saved).ok);
    const session = new DungeonSession(live, f.storage, f.history);
    session.playUnsaved(); const before = session.snapshot, review = session.inspect();
    if (result === 'stale') f.m.setItem(DUNGEON_KEYS.primary, 'changed while reviewing');
    if (result === 'partial') { const write = f.m.setItem; f.m.setItem = (key, text) => {
      if (key === DUNGEON_KEYS.primary) throw Error('partial write'); write(key, text);
    }; }
    expect(await session.replace(review, 'after-distinct-dungeons', 24)).toBe(result === 'accepted');
    await f.history.whenIdle();
    if (result === 'accepted') {
      const rows = f.rows(); expect(rows).toHaveLength(2);
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: saved.id, outcome: 'abandoned', stats: expect.objectContaining({ movesTaken: 6, activeMs: 5000 }) }),
        expect.objectContaining({ id: live.id, outcome: 'abandoned', stats: expect.objectContaining({ movesTaken: 0 }) }),
      ]));
      expect(selectedRunRecords(f.records.inspect())?.bests.dungeon.movesTaken?.id).toBe(saved.id);
      assert(session.continue(session.inspect())); await f.history.whenIdle(); expect(f.rows()).toEqual(rows);
    } else { expect(f.rows()).toEqual([]); expect(session.snapshot).toEqual(before); }
  });
  it('allows an accepted new dungeon when history is unavailable, without claiming its old record survived', async () => {
    const f = fixture(), old = fresh(); assert(f.storage.save(old).ok);
    const denied = new RunHistory('dungeon', createRunRecordsStorage(() => null, async action => action()));
    const session = new DungeonSession(old, f.storage, denied);
    // Startup rendering inspects saves; a preparatory history warning must not invalidate its own review.
    session.onChange = () => { session.inspect(); };
    assert(await session.replace(session.inspect(), 'after-denial', 14));
    expect(session.snapshot.id).toBe('after-denial'); expect(session.status).toContain('history could not be confirmed');
    expect(f.storage.inspect().primary.status).toBe('valid');
  });
  it('preserves a newly accepted exploration step when replacement preparation races it', async () => {
    const f = fixture(), old = fresh(); assert(f.storage.save(old).ok);
    const session = new DungeonSession(old, f.storage, f.history); assert(session.continue(session.inspect())); await f.history.whenIdle();
    const replacing = session.replace(session.inspect(), 'after-race', 14), floor = old.floors[0], map = floorMap(floor.descriptor);
    const destination = neighbors(floor.position, map.width, map.height).find(cell => map.cells[cell]); assert(destination !== undefined);
    assert((await session.step({ ...session.spatialBoundary, destination }))); const moved = session.snapshot;
    expect(await replacing).toBe(false); expect(session.snapshot).toEqual(moved); expect(f.rows()).toEqual([]);
  });
});
describe('dungeon floors', () => {
  it('draws a colliding-safe uint32 seed from an injectable source', () => {
    expect(newDungeonSeed(() => 7)).toBe(7);
    expect(newDungeonSeed(() => 7, 7)).toBe(8);
    expect(newDungeonSeed(() => 5, 7)).toBe(5);
    expect(newDungeonSeed(() => 0xffffffff, 0xffffffff)).toBe(0);
    expect(newDungeonSeed(() => -1)).toBe(0xffffffff);
  });
  it.each([
    { draw: 7, previous: 7, scenario: 'replacement with repeated entropy' },
    { draw: 8, previous: undefined, scenario: 'independent fresh visit' },
  ])('generates a different first-floor layout for a $scenario', ({ draw, previous }) => {
    const first = freshDungeon('first', 7);
    const next = freshDungeon('next', newDungeonSeed(() => draw, previous));
    expect(floorMap(next.floors[0].descriptor).cells).not.toEqual(floorMap(first.floors[0].descriptor).cells);
  });
  it('builds a legal first floor for thousands of seeds', () => {
    const failed: { seed: number; message: string }[] = [];
    const seeds = new Set<number>([0, 13, 14, 0xffffffff]);
    let walk = 0x9e3779b9;
    while (seeds.size < 4096) { walk = (Math.imul(walk, 1664525) + 1013904223) >>> 0; seeds.add(walk); }
    const resolvedPairings = new Set<string>();
    let constructed = 0;
    for (const seed of seeds) {
      try {
        for (const depth of [1, 2]) for (const slot of [0, 1, 2]) {
          const selection = selectDungeonEncounter(seed, depth, slot);
          const pairing = canonical(selection.encounter);
          if (resolvedPairings.has(pairing)) continue;
          const resolved = resolveBattlefield(selection.encounter, dungeonSeed(seed, depth, 'battle', slot), encounterBattleCatalog(selection));
          if (!resolved.ok) throw Error('Invalid dungeon encounter pairing');
          resolvedPairings.add(pairing);
        }
        if (constructed < 64) {
          const dungeon = freshDungeon('seed-sweep', seed);
          if (dungeon.seed !== seed || dungeon.floors[0].descriptor.encounters.length !== 3) throw Error('invalid generated dungeon');
          constructed++;
        }
      } catch (error) {
        failed.push({ seed, message: error instanceof Error ? error.message : String(error) });
      }
    }
    expect(resolvedPairings.size).toBeGreaterThan(3);
    expect(failed).toEqual([]);
  }, 30_000); // Bounded 4096-seed sweep includes 64 complete dungeon constructions.
  it('uses stable separate purposes and safe numerical bounds', () => {
    expect(floorDescriptor(13, 1)).toEqual(floorDescriptor(13, 1));
    expect(new Set(['floor','battle','reward'].map(p => dungeonSeed(13, 10, p as 'floor'))).size).toBe(3);
    expect(dungeonSeed(13, Number.MAX_SAFE_INTEGER, 'floor')).toBeGreaterThanOrEqual(0);
    for (const depth of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1]) expect(() => dungeonSeed(13, depth, 'floor')).toThrow();
    expect(readDungeon({ ...fresh(), revision: Number.MAX_SAFE_INTEGER+1 }).ok).toBe(false);
  });
  it('reconstructs evicted maps and retains legal distinct stairs', () => {
    const cache = new FloorCache(), d = floorDescriptor(13, 1, cache), first = cache.resolve(d.seed);
    for (let depth=2;depth<6;depth++) floorDescriptor(13, depth, cache);
    expect(cache.size).toBe(3); expect(cache.resolve(d.seed)).toEqual(first);
    expect(first.cells[d.upstairs]).toBe(1); expect(first.cells[d.downstairs]).toBe(1); expect(d.upstairs).not.toBe(d.downstairs);
  });
  it('gates stairs, rejects duplicates and restores visited positions without rewards', () => {
    const initial = fresh(); expect(travelDungeon(initial,'invalid' as 'descend',0)).toEqual({ok:false,reason:'invalidCommand'}); expect(travelDungeon(initial,'descend',0).ok).toBe(false); expect(travelDungeon(initial,'ascend',0).ok).toBe(false);
    let s = win(initial); expect(travelDungeon(s,'descend',s.revision).ok).toBe(false);
    expect(acceptDungeonBattle(s, initial.activeBattle!).ok).toBe(false);
    const command = { ...dungeonBoundary(s), type: 'claimReward' as const, offerId: s.offer!.id, itemId: s.offer!.options[0].itemId };
    s = good(dungeonItem(s,command)); expect(dungeonItem(s,command).ok).toBe(false);
    for (let i=0;i<2;i++) { s=win(s); if(s.offer)s=good(dungeonItem(s,{...dungeonBoundary(s),type:'claimReward',offerId:s.offer.id,itemId:s.offer.options[0].itemId})); }
    const carried = s.party, owned = s.ownership;
    s=atDownstairs(s);const oldRevision=s.revision;s=good(travelDungeon(s,'descend',s.revision)); expect(travelDungeon(s,'descend',oldRevision)).toEqual({ok:false,reason:'staleBoundary'}); expect(s.depth).toBe(2); expect(s.phase).toBe('ready'); expect(s.party).toEqual(carried);
    const secondPosition=s.floors[1].position;
    s=good(travelDungeon(s,'ascend',s.revision)); expect(s.floors[0].position).toBe(s.floors[0].descriptor.downstairs); expect(s.floors[0].completed).toBe(3); expect(s.ownership).toEqual(owned);
    expect(startDungeonBattle(atEncounter(s)).ok).toBe(false);
    s=good(travelDungeon(s,'descend',s.revision)); expect(s.floors[1].position).toBe(secondPosition); expect(s.ownership).toEqual(owned);
  });
  it('continues at multi-digit depth with checked resource bounds and no fixed victory', () => {
    const base=fresh();
    const floors=Array.from({length:10},(_,i)=>{const descriptor=floorDescriptor(base.seed,i+1);return {descriptor,position:descriptor.downstairs,exploration:freshExploration(descriptor.seed,descriptor.downstairs,floorMap(descriptor)),completed:3};});
    const s=good(readDungeon({...base,depth:10,floors,revision:100}));
    const next=good(travelDungeon(s,'descend',s.revision));expect(next.depth).toBe(11);expect(next.phase).toBe('ready');expect(next.floors).toHaveLength(11);
    expect(travelDungeon({...s,revision:Number.MAX_SAFE_INTEGER},'descend',Number.MAX_SAFE_INTEGER)).toEqual({ok:false,reason:'resourceLimit'});
    const id=`${s.id}:floor:10:reward:1:option:0`;
    const withItem=good(readDungeon({...s,ownership:{consumables:[],equipment:[{instanceId:id,itemId:'item:warding_charm'}],assignments:[]}}));
    expect(withItem.ownership.equipment[0].instanceId).toBe(id);
  });
  it('roundtrips battle, reward and travel boundaries and rejects malformed descriptors', () => {
    for (const s of [fresh(),good(startDungeonBattle(atEncounter(fresh()))),win(fresh()),(()=>{const s=clearFloor(fresh());return good(travelDungeon(s,'descend',s.revision));})()]) {
      const encoded=encodeDungeon(s); expect(encoded.ok).toBe(true); if(encoded.ok)expect(decodeDungeon(encoded.text)).toEqual({ok:true,state:s});
    }
    const s=fresh(); expect(readDungeon({...s,floors:[{...s.floors[0],descriptor:{...s.floors[0].descriptor,mapHash:'sha256:'+'0'.repeat(64)}}]}).ok).toBe(false);
    expect(readDungeon({...s,phase:'reward',offer:{}}).ok).toBe(false);
    expect(decodeDungeon('bad').ok).toBe(false); expect(decodeDungeon('x'.repeat(1024*1024+1)).ok).toBe(false); expect(utf8Bytes('aé🧙')).toBe(7);
  });
  it('atomically refuses a full six-charm reward without losing the pending offer', () => {
    const base=fresh(),floors=Array.from({length:4},(_,i)=>{const descriptor=floorDescriptor(base.seed,i+1);return {descriptor,position:descriptor.upstairs,exploration:freshExploration(descriptor.seed,descriptor.upstairs,floorMap(descriptor)),completed:i===3?1:3};});
    const equipment=Array.from({length:6},(_,i)=>({instanceId:`${base.id}:floor:${Math.floor(i/2)+1}:reward:${i%2}:option:0`,itemId:'item:warding_charm' as const}));
    const candidate={...base,depth:4,floors,phase:'reward' as const,ownership:{consumables:[],equipment,assignments:[]}};
    const s=good(readDungeon({...atEncounter(candidate,0),offer:dungeonOffer(candidate)}));
    const itemId=s.offer!.options.find(o=>dungeonContent.items[o.itemId].kind==='equipment')!.itemId;
    const before=JSON.stringify(s);expect(dungeonItem(s,{...dungeonBoundary(s),type:'claimReward',offerId:s.offer!.id,itemId})).toEqual({ok:false,reason:'capacity'});expect(JSON.stringify(s)).toBe(before);
  });
  it('can leave a saved reward boundary when both consumable stacks are full', () => {
    const consumables = (['item:healing_draught', 'item:revive_kit'] as const).map(itemId => ({itemId, quantity:9}));
    const reward = Array.from({length:24}, (_,seed)=>win(freshDungeon('capped-rewards',seed)))
      .find(state=>state.offer?.options.every(option=>consumables.some(stack=>stack.itemId===option.itemId)));
    assert(reward?.offer);
    const candidate = {...reward, ownership:{...reward.ownership,consumables}};
    const wire = encodeDungeon(candidate);
    assert(wire.ok);
    const state = good(decodeDungeon(wire.text));
    const boundary = dungeonBoundary(state), offerId = state.offer!.id;
    for(const {itemId} of state.offer!.options)
      expect(dungeonItem(state,{...boundary,type:'claimReward',offerId,itemId})).toEqual({ok:false,reason:'capacity'});
    const decline = {...boundary,type:'declineReward',offerId} as const;
    const next = good(dungeonItem(state,decline));
    expect(next).toMatchObject({phase:'ready',offer:null,ownership:state.ownership});
    expect(dungeonItem(next,decline)).toEqual({ok:false,reason:'staleBoundary'});
    expect(startDungeonBattle(atEncounter(next)).ok).toBe(true);
  });
  it('accepts either equipment option from one legacy reward but not both', () => {
    const won = win(freshDungeon('legacy', 28)), offer = won.offer; assert(offer);
    const claims = offer.options.map(({ itemId }) => good(dungeonItem(won, {
      ...dungeonBoundary(won), type: 'claimReward', offerId: offer.id, itemId,
    })));
    const pieces = claims.map(state => state.ownership.equipment[0]);
    expect(pieces.map(piece => piece.instanceId)).toEqual([0, 1].map(option => `legacy:floor:1:reward:0:option:${option}`));
    for (const state of claims) {
      const saved = encodeDungeon(state); assert(saved.ok);
      expect(decodeDungeon(saved.text)).toEqual({ ok: true, state });
    }

    const pair = { ...claims[0], ownership: { ...claims[0].ownership, equipment: pieces } };
    expect(readDungeon(pair)).toEqual({ ok: false, reason: 'invalidOwnership' });
    expect(encodeDungeon(pair)).toEqual({ ok: false, reason: 'invalidOwnership' });
    // The encoder refuses the pair, so an imported file has to be signed by hand.
    const single = encodeDungeon(claims[0]); assert(single.ok);
    const { kind, format, identity } = JSON.parse(single.text), body = { kind, format, identity, payload: pair };
    expect(decodeDungeon(canonical({ ...body, digest: hashJson(body) }))).toEqual({ ok: false, reason: 'invalidOwnership' });
  });
  it('owns saved reward data instead of retaining caller mutation aliases', () => {
    const original=win(fresh()),input=JSON.parse(JSON.stringify(original)),checked=good(readDungeon(input));
    input.offer.options[0].quantity=9;
    expect(checked.offer).toEqual(original.offer);expect(readDungeon(input).ok).toBe(false);
  });
  it('carries injured survivors and applies equipped charm once across reconstruction', () => {
    let s=win(freshDungeon('test-dungeon', 4)); const itemId=s.offer!.options.find(o=>dungeonContent.items[o.itemId].kind==='equipment')!.itemId;
    s=good(dungeonItem(s,{...dungeonBoundary(s),type:'claimReward',offerId:s.offer!.id,itemId}));
    s={...s,party:s.party.map((h,i)=>({...h,hp:i===2?0:Math.max(1,h.hp-2)}))};
    const instance=s.ownership.equipment[0], def=dungeonContent.items[instance.itemId];
    if(def.kind!=='equipment')throw Error('equipment expected'); const heroId=def.eligibleHeroes[0];
    s=good(dungeonItem(s,{...dungeonBoundary(s),type:'equipItem',instanceId:instance.instanceId,heroId,slot:'charm'}));
    const b=good(startDungeonBattle(atEncounter(s))); expect(b.activeBattle!.units.filter(u=>u.side==='player')).toHaveLength(2);
    expect(dungeonBattle(b)!.catalog.heroes[heroId].stats[def.effect.stat]).toBe(dungeonContent.catalog.heroes[heroId].stats[def.effect.stat]+def.effect.amount);
    expect(dungeonBattle(b)!.catalog.heroes[heroId].stats[def.effect.stat]).toBe(dungeonContent.catalog.heroes[heroId].stats[def.effect.stat]+def.effect.amount);
    expect(b.activeBattle!.units.filter(u=>u.side==='player').every(u=>u.hp===s.party.find(h=>h.heroId===u.defId)!.hp)).toBe(true);
    expect(readDungeon(b)).toEqual({ok:true,state:b});
  });
  it('claims a Revive Kit, restores a fallen hero into the next battle and rejects a party wipe', () => {
    const reward=win(fresh()), itemId='item:revive_kit';
    const claimed=good(dungeonItem(reward,{...dungeonBoundary(reward),type:'claimReward',offerId:reward.offer!.id,itemId}));
    const party=claimed.party.map(hero=>hero.heroId==='mage'?{...hero,hp:0}:hero);
    const ready={...claimed,party};
    const command={...dungeonBoundary(ready),type:'useItem',itemId,heroId:'mage'} as const;
    const revived=good(dungeonItem(ready,command));
    expect(revived.ownership.consumables).toEqual([]);
    expect(dungeonItem(revived,command)).toEqual({ok:false,reason:'staleBoundary'});
    const saved = encodeDungeon(revived);
    assert(saved.ok);
    const next = walkWitness(good(decodeDungeon(saved.text)));
    expect(next.activeBattle!.units.find(u=>u.defId==='mage')?.hp).toBe(3);
    const defeated={...claimed,phase:'defeat' as const,party:claimed.party.map(hero=>({...hero,hp:0}))};
    expect(dungeonItem(defeated,{...command,...dungeonBoundary(defeated)})).toEqual({ok:false,reason:'wrongContext'});
  });
});
describe('dungeon persistence', () => {
  it('automatically continues the backup when the primary is corrupt', () => {
    const data = memory(), storage = createDungeonStorage(() => data);
    const backup = freshDungeon('backup-to-continue', 13);
    const encoded = encodeDungeon(backup);
    assert(encoded.ok);
    data.setItem(DUNGEON_KEYS.primary, 'broken');
    data.setItem(DUNGEON_KEYS.backup, encoded.text);
    const session = new DungeonSession(fresh(), storage);
    assert(session.continue(session.inspect()));
    expect(session.snapshot).toEqual(backup);
    expect(session.status).toBe('Continued backup; some progress may be lost.');
    expect(data.getItem(DUNGEON_KEYS.primary)).toBe('broken');
    expect(data.getItem(DUNGEON_KEYS.backup)).toBe(encoded.text);
    session.dispose();
  });
  it('treats only both missing dungeon slots as empty', async () => {
    const missing={status:'missing' as const,text:null};
    const unavailable={status:'unavailable' as const,text:null};
    const invalid={status:'invalid' as const,text:'broken',reason:'corrupt'};
    const valid={status:'valid' as const,text:'backup-only',state:fresh()};
    expect(bothDungeonSlotsMissing({primary:missing,backup:missing})).toBe(true);
    expect(bothDungeonSlotsMissing({primary:unavailable,backup:missing})).toBe(false);
    expect(bothDungeonSlotsMissing({primary:missing,backup:unavailable})).toBe(false);
    expect(bothDungeonSlotsMissing({primary:unavailable,backup:unavailable})).toBe(false);
    expect(bothDungeonSlotsMissing({primary:missing,backup:valid})).toBe(false);
    expect(bothDungeonSlotsMissing({primary:invalid,backup:missing})).toBe(false);
  });
  it('preserves other namespaces, corrupt bytes, backup and compare-before-removal', async () => {
    const m=memory();m.setItem('tactics-guru:phaser:run:primary:v1','old-run');const store=createDungeonStorage(()=>m);
    expect(store.save(fresh()).ok).toBe(true);expect(store.inspect().primary.status).toBe('valid');
    m.setItem(DUNGEON_KEYS.primary,'corrupt');expect(store.save(fresh()).ok).toBe(false);expect(m.getItem(DUNGEON_KEYS.primary)).toBe('corrupt');
    expect(store.remove('primary','old').ok).toBe(false);expect(store.remove('primary','corrupt').ok).toBe(true);expect(store.inspect().backup.status).toBe('valid');
    expect(m.getItem('tactics-guru:phaser:run:primary:v1')).toBe('old-run');
  });
  it('does not share inspected state across cached reads and detects changed bytes', async () => {
    const m=memory(),store=createDungeonStorage(()=>m),state=fresh();expect(store.save(state).ok).toBe(true);
    const first=store.inspect().primary;if(first.status!=='valid')throw Error('Expected valid save');
    (first.state.party[0] as {hp:number}).hp=0;
    const again=store.inspect().primary;if(again.status!=='valid')throw Error('Expected valid save');
    expect(again.state).toEqual(state);
    m.setItem(DUNGEON_KEYS.primary,'corrupt');expect(store.inspect().primary.status).toBe('invalid');
    const replacement=encodeDungeon(freshDungeon('replacement',20));if(!replacement.ok)throw Error(replacement.reason);
    m.setItem(DUNGEON_KEYS.primary,replacement.text);const changed=store.inspect().primary;
    expect(changed.status).toBe('valid');if(changed.status==='valid')expect(changed.state.id).toBe('replacement');
  });
  it('does not publish travel on quota failure and can explicitly recover', async () => {
    const m=memory(),store=createDungeonStorage(()=>m),s=atStairApproach(clearFloor(fresh()));expect(store.save(s).ok).toBe(true);
    const session=new DungeonSession(s,store),before=session.snapshot;const write=m.setItem;
    m.setItem=()=>{throw Object.assign(Error('full'),{name:'QuotaExceededError'});};
    expect((await enterStairs(session))).toBe(false);expect(session.snapshot).toEqual(before);expect(store.inspect().primary.status).toBe('valid');
    m.setItem=write;expect((await session.retry(session.inspect()))).toBe(true);expect((await enterStairs(session))).toBe(true);expect(session.snapshot.depth).toBe(2);
  });
  it.each(['write throws after commit', 'readback fails'])('requires explicit travel recovery when the primary %s', async failure => {
    const m=memory(),store=createDungeonStorage(()=>m),s=atStairApproach(clearFloor(fresh()));
    expect(store.save(s).ok).toBe(true);
    const session=new DungeonSession(s,store),before=session.snapshot;
    const read=m.getItem,write=m.setItem;
    let failRead=false;
    m.setItem=(key,value)=>{
      write(key,value);
      if(key!==DUNGEON_KEYS.primary)return;
      if(failure==='write throws after commit')throw Error('uncertain travel write');
      failRead=true;
    };
    m.getItem=key=>{if(failRead&&key===DUNGEON_KEYS.primary)throw Error('readback');return read(key);};
    expect(await enterStairs(session)).toBe(false);
    expect(session.snapshot).toEqual(before);
    m.setItem=write;m.getItem=read;
    expect(await enterStairs(session)).toBe(false);
    expect(session.snapshot).toEqual(before);
    const review=session.inspect();
    assert(review.primary.status==='valid');
    expect(review.primary.state.depth).toBe(2);
    expect(session.continue(review)).toBe(true);
    expect(session.snapshot).toEqual(review.primary.state);
  });
  it('allows explicit unsaved battles but blocks travel and disposes stale sessions', async () => {
    const session=new DungeonSession(atStairApproach(clearFloor(fresh())),createDungeonStorage(()=>null));session.playUnsaved();
    expect((await enterStairs(session))).toBe(false);
    const playing=new DungeonSession(atEncounter(fresh()),createDungeonStorage(()=>memory())),battle=(await playing.startEncounter())!;playing.dispose();
    expect(battle.phase).toBe('disposed');expect((await playing.startEncounter())).toBe(null);
  });
});

describe('dungeon recovery limits', () => {
  it('preserves both durable slots through refused replacements and retains their exports after a successful retry', async () => {
    const data = memory(), storage = createDungeonStorage(() => data);
    const initial = freshDungeon('recovery-copies', 13, undefined, true);
    const session = new DungeonSession(initial, storage);
    assert(await session.save());
    assert(session.continue(session.inspect()));
    const before = session.inspect();
    assert(before.primary.status === 'valid' && before.backup.status === 'valid');

    const write = data.setItem;
    data.setItem = (key, text) => {
      if (key === DUNGEON_KEYS.primary) throw Error('denied');
      write(key, text);
    };

    expect(await session.replace(before, 'replacement-dungeon', 14)).toBe(false);
    expect(await session.replace(session.inspect(), 'replacement-dungeon', 14)).toBe(false);
    const after = session.inspect();
    expect(after).toEqual(before);
    expect(session.exports(after)).toEqual([
      { label: 'current progress', text: before.primary.text },
      { label: 'primary save', text: before.primary.text },
      { label: 'backup save', text: before.backup.text },
    ]);

    data.setItem = write;
    expect(await session.replace(session.inspect(), 'replacement-dungeon', 14)).toBe(true);
    const replaced = session.inspect();
    assert(replaced.primary.status === 'valid' && replaced.backup.status === 'valid');
    expect(replaced.primary.state.id).toBe('replacement-dungeon');
    expect(replaced.backup.text).not.toBe(before.backup.text);
    const exports = session.exports(replaced);
    expect(exports.filter(copy => copy.label === 'backup save').map(copy => copy.text)).toEqual([replaced.backup.text]);
    expect(exports.filter(copy => copy.label.startsWith('retained backup save')).map(copy => copy.text)).toEqual([before.backup.text]);
  });
  it('keeps primary recoverable on backup-write/security failures and changed reset slots',async()=>{
    const m=memory(),store=createDungeonStorage(()=>m),s=clearFloor(fresh());store.save(s);const original=m.getItem(DUNGEON_KEYS.primary);
    const write=m.setItem;m.setItem=(k,v)=>{if(k===DUNGEON_KEYS.backup)throw Object.assign(Error('denied'),{name:'SecurityError'});write(k,v);};
    expect(store.save(s)).toEqual({ok:false,reason:'security'});expect(m.getItem(DUNGEON_KEYS.primary)).toBe(original);
    m.setItem=write;const session=new DungeonSession(s,store),review=session.inspect();m.setItem(DUNGEON_KEYS.backup,'changed while reviewing');
    expect(await session.replace(review,'replacement-dungeon',14)).toBe(false);expect(session.snapshot).toEqual(s);expect(session.exports(session.inspect()).some(v=>v.text===original)).toBe(true);
    expect(m.getItem(DUNGEON_KEYS.backup)).toBe('changed while reviewing');expect(m.getItem(DUNGEON_KEYS.primary)).toBe(original);
  });
  it('rejects incompatible and tampered envelopes without replacing raw bytes', async () => {
    const encoded=encodeDungeon(fresh());if(!encoded.ok)throw Error(encoded.reason);
    const value=JSON.parse(encoded.text);expect(decodeDungeon(JSON.stringify({...value,format:99}))).toEqual({ok:false,reason:'incompatible'});
    expect(decodeDungeon(JSON.stringify({...value,digest:'sha256:'+'0'.repeat(64)}))).toEqual({ok:false,reason:'digest'});
  });
  it('preserves every visited floor until the byte budget explicitly refuses the candidate', async () => {
    const base = fresh();
    const floors = Array.from({ length: 400 }, (_, i) => historicalFloor(base.seed, i + 1, 'downstairs', 3));
    const s={...base,depth:400,floors,revision:4000};expect(readDungeon(s).ok).toBe(true);
    expect(encodeDungeon(s)).toEqual({ok:false,reason:'tooLarge'});expect(s.floors).toHaveLength(400);
    expect(s.phase).toBe('ready');expect(s.floors[0].descriptor).toEqual(base.floors[0].descriptor);
  },60000);
});

describe('pre-progression save preservation', () => {
  it.each([1,2,3] as const)('rejects old format %i without changing raw storage',format=>{
    const base=freshDungeon('old-progress',13,LEGACY_ENCOUNTER_POLICY);
    // Exact old format-3 wire shape: keep its policy/plans, strip only new hero fields.
    const oldBody={kind:'tactics-guru:dungeon',format:3,identity:dungeonIdentity,payload:{...base,party:base.party.map(({heroId,hp})=>({heroId,hp}))}};
    const raw=format===3?canonical({...oldBody,digest:hashJson(oldBody)}):priorDungeonEnvelope(base,format);
    expect(decodeDungeon(raw)).toEqual({ok:false,reason:'incompatible'});
    const m=memory();m.setItem(DUNGEON_KEYS.primary,raw);
    const review=createDungeonStorage(()=>m).inspect();
    expect(review.primary.status).toBe('invalid');
    expect(resumableDungeonSlot(review)).toBeNull();
    expect(m.getItem(DUNGEON_KEYS.primary)).toBe(raw);
  });
});
describe('durable encounter policies', () => {
  it('cold-decodes a bounded progression-format history by resolving only the current floor', async () => {
    const { state, text } = coldDungeonHistory();
    expect(utf8Bytes(text)).toBeLessThan(1024*1024);
    vi.resetModules();
    const coldFields=await import('../../src/domain/battlefield'),coldEnvelope=await import('../../src/domain/dungeonSaveEnvelope');
    const resolver=vi.spyOn(coldFields,'resolveBattlefield');
    try {
      const begin=performance.now(),decoded=coldEnvelope.decodeDungeon(text);
      console.info(JSON.stringify({format:JSON.parse(text).format,floors:250,bytes:utf8Bytes(text),decodeMs:performance.now()-begin,resolutions:resolver.mock.calls.length}));
      expect(decoded).toEqual({ok:true,state});expect(resolver).toHaveBeenCalledTimes(3);
      expect(encodeDungeon(decoded.ok?decoded.state:null)).toEqual({ ok: true, text });
    } finally {resolver.mockRestore();}
    if (process.env.COLD_DUNGEON_HISTORY_FILE) writeFileSync(process.env.COLD_DUNGEON_HISTORY_FILE, text);
  },60000);
  it('rejects historical source mismatches immediately and geometry tampering before travel is published', async () => {
    const base=freshDungeon('lazy-history',43),first=base.floors[0],descriptor=floorDescriptor(base.seed,2);
    const state={...base,depth:2,floors:[{...first,completed:3},{descriptor,completed:0,position:descriptor.upstairs,exploration:freshExploration(descriptor.seed,descriptor.upstairs,floorMap(descriptor))}]};
    for(const field of ['encounterId','mapId','layoutSeed']) {
      const bad=JSON.parse(JSON.stringify(state)),battlefield=bad.floors[0].descriptor.encounters[0].battlefield;
      expect(battlefield.kind).toBe('generated');
      if(field==='layoutSeed')battlefield.layoutSeed=(battlefield.layoutSeed+1)>>>0;
      else battlefield[field]=field==='mapId'?'map:unknown':'encounter:unknown';
      expect(readDungeon(bad).ok).toBe(false);
    }
    const historical=JSON.parse(JSON.stringify(state));historical.floors[0].descriptor.encounters[0].battlefield.mapHash='sha256:'+'0'.repeat(64);
    const checked=good(readDungeon(historical)),encoded=encodeDungeon(checked);if(!encoded.ok)throw Error(encoded.reason);
    const m=memory();m.setItem(DUNGEON_KEYS.primary,encoded.text);
    const session=new DungeonSession(atStairApproach(checked,'ascend'),createDungeonStorage(()=>m)),before=session.snapshot;
    expect((await enterStairs(session,'ascend'))).toBe(false);expect(session.snapshot).toEqual(before);
    expect(m.getItem(DUNGEON_KEYS.primary)).toBe(encoded.text);
  });

  it('reuses admitted facts across a long retained floor history', () => {
    const base = fresh();
    const floors = Array.from({ length: 44 }, (_, i) => historicalFloor(base.seed, i + 1, 'downstairs', 3));
    const state={...base,depth:44,floors};
    good(readDungeon(state));
    const resolver=vi.spyOn(battlefields,'resolveBattlefield');
    try {good(readDungeon(state));expect(resolver.mock.calls.length).toBeLessThan(10);}
    finally {resolver.mockRestore();}
  },15000);
  it('resolves saved admitted definitions without selecting a map again', () => {
    let base = freshDungeon('saved-choice', 0);
    for (let seed = 1; base.floors[0].descriptor.biome !== 'forest-v1'; seed++) base = freshDungeon('saved-choice', seed);
    const descriptor = base.floors[0].descriptor, original = descriptor.encounters[0].selection;
    if (original.policy === LEGACY_ENCOUNTER_POLICY) throw Error('Expected new policy');
    const map = dungeonEncounterCatalog.pools.find(p => p.id === 'forest')!.maps.find(m => m.id !== original.mapId)!;
    const composition = dungeonEncounterCatalog.compositions.find(c => c.id === map.compositionIds[0])!;
    const selection = { ...original, mapId: map.id, compositionId: composition.id, encounter: { id:`encounter:${map.id}` as const,source:map.source,roster:composition.roster } };
    const resolved = resolveBattlefield(selection.encounter,dungeonSeed(base.seed,1,'battle',0),encounterBattleCatalog(selection));if(!resolved.ok)throw Error('Pairing invalid');
    const saved = { ...base, floors:[{...base.floors[0],descriptor:{...descriptor,encounters:[{selection,battlefield:resolved.descriptor},...descriptor.encounters.slice(1)]}}] };
    const read = good(readDungeon(saved)); expect(read.floors[0].descriptor.encounters[0].selection).toEqual(selection);
    expect(dungeonBattle(read)!.state.mapId).toBe(resolved.map.id);
  });
  it('keeps fully resolved legacy-policy descriptors compatible with deferred legacy entry', () => {
    const base=freshDungeon('resolved-legacy',13,LEGACY_ENCOUNTER_POLICY),floor=base.floors[0];
    const encounters=floor.descriptor.encounters.map((plan,slot)=>{
      const resolved=resolveBattlefield(plan.selection.encounter,dungeonSeed(base.seed,1,'battle',slot),dungeonContent.catalog);
      if(!resolved.ok)throw Error('Invalid legacy pairing');return {...plan,battlefield:resolved.descriptor};
    });
    const state={...base,floors:[{...floor,descriptor:{...floor.descriptor,encounters}}]};
    const encoded=encodeDungeon(state);if(!encoded.ok)throw Error(encoded.reason);
    const decoded=good(decodeDungeon(encoded.text));expect(decoded).toEqual(state);
    expect(dungeonBattle(decoded)).toEqual(dungeonBattle(base));
    const corrupted=JSON.parse(JSON.stringify(state));corrupted.floors[0].descriptor.encounters[0].battlefield.mapHash='sha256:'+'0'.repeat(64);
    expect(readDungeon(corrupted).ok).toBe(false);
  });
  it.each(['policy', 'catalog', 'kind', 'depth', 'pool', 'composition', 'boss', 'roster', 'source', 'hash', 'version', 'deferred'])('rejects tampered %s facts and retains raw recovery bytes', field => {
    const encoded = encodeDungeon(fresh()); if (!encoded.ok) throw Error(encoded.reason);
    const envelope = JSON.parse(encoded.text), plan = envelope.payload.floors[0].descriptor.encounters[field === 'boss' ? 2 : 0], selection = plan.selection;
    if (field === 'policy') envelope.payload.encounterPolicy = 'future';
    if (field === 'catalog') selection.catalogIdentity = 'sha256:' + '0'.repeat(64);
    if (field === 'kind') selection.kind = 'vault';
    if (field === 'depth') selection.depth++;
    if (field === 'pool') selection.poolId = 'unknown';
    if (field === 'composition') selection.compositionId = 'unknown';
    if (field === 'boss') selection.bossId = null;
    if (field === 'roster') selection.encounter.roster[0].x++;
    if (field === 'source') selection.encounter.source = { kind: 'authored', mapId: 'map:unknown' };
    if (field === 'hash') plan.battlefield.mapHash = 'sha256:' + '0'.repeat(64);
    if (field === 'deferred') plan.battlefield = null;
    if (field === 'version') selection.scalingPolicy = 'enemy-depth-v2';
    const { digest, ...body } = envelope, raw = canonical({ ...body, digest: hashJson(body) });
    const m = memory(); m.setItem(DUNGEON_KEYS.primary, raw);
    const inspected = createDungeonStorage(() => m).inspect().primary;
    expect(inspected.status).toBe('invalid'); expect(inspected.text).toBe(raw); expect(m.getItem(DUNGEON_KEYS.primary)).toBe(raw);
  });


  it('retains all floor choices through travel, revisit and damage without compounding', () => {
    const first = clearFloor(fresh()), next = good(travelDungeon(first, 'descend', first.revision));
    expect(next.floors[1].descriptor.biome).not.toBe(first.floors[0].descriptor.biome);
    const started = good(startDungeonBattle(atEncounter(next))), built = dungeonBattle(started)!;
    expect(dungeonBattle(started)).toEqual(built);
    const enemy = built.state.units.find(u => u.side === 'enemy')!;
    const damaged = { ...started, activeBattle: { ...started.activeBattle!, units: started.activeBattle!.units.map(u => u.id === enemy.id ? { ...u, hp: u.hp - 1 } : u) } };
    const encoded = encodeDungeon(damaged); if (!encoded.ok) throw Error(encoded.reason);
    const resumed = good(decodeDungeon(encoded.text)); expect(resumed).toEqual(damaged);
    expect(dungeonBattle(resumed)!.catalog).toEqual(built.catalog);
    expect(resumed.activeBattle!.units.find(u => u.id === enemy.id)!.hp).toBe(enemy.hp - 1);
    const back = good(travelDungeon(next, 'ascend', next.revision)), revisit = good(travelDungeon(back, 'descend', back.revision));
    expect(revisit.floors).toEqual(next.floors); expect(revisit.ownership).toEqual(next.ownership);
  });

  it('requires the entire guardian roster, then saves one final reward before descent', () => {
    let state = fresh();
    for (let slot = 0; slot < 2; slot++) { state = win(state); state = good(dungeonItem(state, { ...dungeonBoundary(state), type: 'claimReward', offerId: state.offer!.id, itemId: state.offer!.options[0].itemId })); }
    state = good(startDungeonBattle(atEncounter(state)));
    const battle = state.activeBattle!, firstEnemy = battle.units.find(u => u.side === 'enemy')!;
    const partial = good(acceptDungeonBattle(state, { ...battle, units: battle.units.map(u => u.id === firstEnemy.id ? { ...u, hp: 0 } : u) }));
    expect(partial.floors[0].completed).toBe(2); expect(travelDungeon(partial, 'descend', partial.revision).ok).toBe(false);
    const victory = good(acceptDungeonBattle(partial, { ...partial.activeBattle!, outcome: 'playerWin', units: partial.activeBattle!.units.map(u => u.side === 'enemy' ? { ...u, hp: 0 } : u) }));
    expect(victory.floors[0].completed).toBe(3);
    expect(victory.floors[0].exploration.active).toBe(2);
    expect(victory.offer?.id).toBe(`${victory.id}:floor:1:reward:2`);
    expect(acceptDungeonBattle(victory, battle)).toEqual({ ok: false, reason: 'staleBoundary' });
    expect(travelDungeon(victory, 'descend', victory.revision)).toEqual({ ok: false, reason: 'lockedStairs' });
    const encoded = encodeDungeon(victory); assert(encoded.ok);
    const restored = good(decodeDungeon(encoded.text));
    expect(restored).toEqual(victory);

    const boundary = { ...dungeonBoundary(restored), offerId: restored.offer!.id };
    const decline = { ...boundary, type: 'declineReward' as const };
    const declined = good(dungeonItem(restored, decline));
    expect(declined).toMatchObject({ phase: 'ready', offer: null, ownership: restored.ownership });
    expect(declined.floors[0].exploration.active).toBeNull();
    expect(dungeonItem(declined, decline)).toEqual({ ok: false, reason: 'staleBoundary' });
    expect(good(travelDungeon(atDownstairs(declined), 'descend', declined.revision)).depth).toBe(2);
  });
});

describe('confirmed dungeon charm disposal', () => {
  it('frees equipped capacity once, preserves the offer/RNG and persists the separate reward claim', async () => {
    const original=dungeonCapacityFixture(),instanceId=original.ownership.equipment[0].instanceId;
    const command={...dungeonBoundary(original),type:'discardEquipment' as const,instanceId};
    const previousBattle=dungeonBattle(original)!;
    const discarded=good(dungeonItem(original,command));
    expect(discarded.ownership.equipment).toHaveLength(5);expect(discarded.ownership.assignments).toEqual([]);
    expect(discarded.ownership.equipment.some(e=>e.instanceId===instanceId)).toBe(false);
    expect(discarded.offer).toEqual(original.offer);expect(discarded.party).toEqual(original.party);expect(discarded.floors).toEqual(original.floors);
    expect(discarded.phase).toBe('reward');expect(discarded.revision).toBe(original.revision+1);
    const afterBattle=dungeonBattle(discarded)!;
    expect(afterBattle.state.rng).toEqual(previousBattle.state.rng);
    expect(afterBattle.catalog.heroes.fighter.stats.armorClass).toBe(dungeonContent.catalog.heroes.fighter.stats.armorClass);
    expect(dungeonItem(discarded,command)).toEqual({ok:false,reason:'staleBoundary'});
    const encoded=encodeDungeon(discarded);if(!encoded.ok)throw Error(encoded.reason);expect(decodeDungeon(encoded.text)).toEqual({ok:true,state:discarded});
    const claimed=good(dungeonItem(discarded,{...dungeonBoundary(discarded),type:'claimReward',offerId:discarded.offer!.id,itemId:discarded.offer!.options[0].itemId}));
    expect(claimed.ownership.equipment).toHaveLength(6);expect(claimed.phase).toBe('ready');expect(claimed.offer).toBeNull();expect(claimed.ownership.equipment.some(e=>e.instanceId===instanceId)).toBe(false);
    const stored=encodeDungeon(claimed);assert(stored.ok);
    expect(decodeDungeon(stored.text)).toEqual({ok:true,state:claimed});
  });
  it('rejects unowned/malformed/battle/defeat commands without mutation', async () => {
    const original=dungeonCapacityFixture(),instanceId=original.ownership.equipment[0].instanceId,command={...dungeonBoundary(original),type:'discardEquipment' as const,instanceId};
    const before=JSON.stringify(original);
    expect(dungeonItem(original,{...command,instanceId:'unowned'})).toEqual({ok:false,reason:'notOwned'});
    expect(dungeonItem(original,{...command,heroId:'fighter'} as unknown as typeof command)).toEqual({ok:false,reason:'invalidCommand'});
    expect(JSON.stringify(original)).toBe(before);
    const battle=good(startDungeonBattle(atEncounter({...original,phase:'ready',offer:null})));
    expect(dungeonItem(battle,{...command,...dungeonBoundary(battle)})).toEqual({ok:false,reason:'wrongContext'});
    const state=battle.activeBattle!,defeated=good(acceptDungeonBattle(battle,{...state,outcome:'playerLoss',units:state.units.map(u=>u.side==='player'?{...u,hp:0}:u)}));
    expect(dungeonItem(defeated,{...command,...dungeonBoundary(defeated)})).toEqual({ok:false,reason:'wrongContext'});
  });
  it('publishes confirmed disposal only after saving and retains ownership on failed writes', async () => {
    const m=memory(),store=createDungeonStorage(()=>m),initial=dungeonCapacityFixture();store.save(initial);
    const session=new DungeonSession(initial,store),command={...dungeonBoundary(initial),type:'discardEquipment' as const,instanceId:initial.ownership.equipment[0].instanceId};
    expect(await session.dispatch(command)).toBe(true);const primary=store.inspect().primary;if(primary.status!=='valid')throw Error('Save invalid');expect(primary.state).toEqual(session.snapshot);
    m.setItem=()=>{throw Object.assign(Error('full'),{name:'QuotaExceededError'});};
    const current=session.snapshot;expect(await session.dispatch({...dungeonBoundary(current),type:'discardEquipment',instanceId:current.ownership.equipment[0].instanceId})).toBe(false);
    expect(session.snapshot).toEqual(current);expect(session.status).toContain('Item choice not published: quota');
  });
});

describe('unordered encounters and moving dungeon enemies', () => {
  it.each([0,1,2])('holds slot %i in contact range and enters its battle on the next step across save/reload', slot => {
    for (let seed=0;seed<20;seed++) {
      const {state,approach,target}=dungeonContactApproach(slot,seed);
      const step=(s:DungeonState,destination:number)=>good(stepDungeon(s,{id:s.id,depth:s.depth,revision:s.revision,destination}));
      const adjacent=step(state,approach), floor=adjacent.floors[0];
      expect(adjacent.phase).toBe('ready');
      expect(poiCell(floor.exploration.pois[slot])).toBe(target);
      expect(new Set(floor.exploration.pois.map(p => poiCell(p))).size).toBe(3);
      expect(floor.exploration.movement!.step).toBe(1);
      expect(adjacent.revision).toBe(state.revision+1);
      const encoded=encodeDungeon(adjacent);assert(encoded.ok);
      const restored=decodeDungeon(encoded.text);assert(restored.ok);
      const entered=step(restored.state,target);
      expect(entered.phase).toBe('battle');
      expect(entered.floors[0].exploration.active).toBe(slot);
      expect(entered.activeBattle!.seed).toBe(dungeonSeed(state.seed,1,'battle',slot));
      expect(entered.revision).toBe(state.revision+2);
      expect(entered.floors[0].exploration.movement!.step).toBe(1);
    }
  },20000);

  const move = (s: DungeonState) => {
    const f=s.floors[s.depth-1], map=generateMap(f.descriptor.seed,'rooms');
    const destination=neighbors(f.position).find(n=>map.cells[n]&&!f.exploration.pois.some(p=>poiCell(p)===n&&!clearedDungeonSlots(f).includes(p.encounterSlot)));
    if(destination===undefined)throw Error('No safe step');
    return good(stepDungeon(s,{id:s.id,depth:s.depth,revision:s.revision,destination}));
  };
  it('protects displayed upstairs from a passive enemy during a real player step', () => {
    let tested=false;
    for(let seed=0;seed<200&&!tested;seed++) {
      const base=freshDungeon('protected-stair',seed), descriptor=floorDescriptor(seed,2), map=floorMap(descriptor);
      const stair=descriptor.upstairs, adjacent=neighbors(stair,map.width,map.height).find(n=>map.cells[n]);if(adjacent===undefined)continue;
      const initial=freshExploration(descriptor.seed,stair,map), exploration=movableExploration(initial,descriptor.seed,0,'ready');
      const others=exploration.pois.slice(1);if(others.some(p=>poiCell(p,map.width)===adjacent))continue;
      const pois=exploration.pois.map((p,i)=>i===0?{...p,x:adjacent%map.width,y:Math.floor(adjacent/map.width)}:p);
      for(const from of map.cells.flatMap((c,i)=>c?[i]:[])) {
        const dest=neighbors(from,map.width,map.height).find(n=>map.cells[n]&&n!==stair&&!pois.some(p=>poiCell(p,map.width)===n));
        if(dest===undefined||pois.some(p=>poiCell(p,map.width)===from))continue;
        const player={id:'player' as const,kind:'player' as const,x:dest%map.width,y:Math.floor(dest/map.width)};
        const raw=stepMovement({world:{map:applyBiome(map),placementVersion:'markers-v1',markers:[player,...pois]},behaviors:DEFAULT_BEHAVIORS,rng:exploration.movement!.rng,step:0});
        if(poiCell(raw.world.markers[1] as typeof pois[number],map.width)!==stair)continue;
        const state=atCell({...base,depth:2,floors:[{...base.floors[0],completed:3},{descriptor,position:stair,completed:0,exploration:{...exploration,pois}}]},from);
        if(!readDungeon(state).ok)continue;
        const result=good(stepDungeon(state,{id:state.id,depth:2,revision:state.revision,destination:dest}));
        expect(poiCell(result.floors[1].exploration.pois[0],map.width)).not.toBe(stair);
        expect(result.floors[1].exploration.movement!.step).toBe(1);
        tested=true;break;
      }
    }
    expect(tested).toBe(true);
  });
  it('enters and clears slots 2, 0, 1 with the matching battle, rewards and save continuation', () => {
    let s = fresh();
    for (const [ordinal,slot] of [2,0,1].entries()) {
      const f=s.floors[0], target=f.exploration.pois[slot], cell=target.y*20+target.x;
      const map=generateMap(f.descriptor.seed,'rooms');
      const previous=neighbors(cell).find(n=>map.cells[n]&&!f.exploration.pois.some(p=>p.y*20+p.x===n));
      if (previous===undefined) throw Error('No safe approach');
      s=atCell(s,previous);
      s=good(stepDungeon(s,{id:s.id,depth:s.depth,revision:s.revision,destination:cell}));
      expect(s.phase).toBe('battle');
      expect(s.floors[0].exploration.active).toBe(slot);
      expect(s.activeBattle!.seed).toBe(dungeonSeed(s.seed,s.depth,'battle',slot));
      const encoded=encodeDungeon(s);if(!encoded.ok)throw Error(encoded.reason);
      const decoded=decodeDungeon(encoded.text);if(!decoded.ok)throw Error(decoded.reason);s=decoded.state;
      const battle=s.activeBattle!;
      s=good(acceptDungeonBattle(s,{...battle,outcome:'playerWin',units:battle.units.map(u=>u.side==='enemy'?{...u,hp:0}:u)}));
      expect(s.floors[0].completed).toBe(ordinal+1);
      expect(s.floors[0].exploration.cleared).toEqual([2,0,1].slice(0,ordinal+1).sort());
      if(s.offer) s=good(dungeonItem(s,{...dungeonBoundary(s),type:'claimReward',offerId:s.offer.id,itemId:s.offer.options[0].itemId}));
      s=atCell(s,previous);
      s=good(stepDungeon(s,{id:s.id,depth:s.depth,revision:s.revision,destination:cell}));
      expect(s.phase).toBe('ready');
      const saved=encodeDungeon(s);if(!saved.ok)throw Error(saved.reason);
      const loaded=decodeDungeon(saved.text);if(!loaded.ok)throw Error(loaded.reason);s=loaded.state;
    }
    expect(s.floors[0].completed).toBe(3);
  });
  it('persists reproducible motion without moving cleared enemies or consuming battle RNG', () => {
    const initial=fresh(), first=move(initial);
    expect(first.floors[0].exploration.version).toBe('exploration-v2');
    expect(first.floors[0].exploration.movement!.step).toBe(1);
    expect(first).toEqual(move(initial));
    expect(first.floors[0].descriptor).toEqual(initial.floors[0].descriptor);
    const encoded=encodeDungeon(first);if(!encoded.ok)throw Error(encoded.reason);
    const loaded=decodeDungeon(encoded.text);if(!loaded.ok)throw Error(loaded.reason);
    expect(move(loaded.state)).toEqual(move(first));
    expect(initial.floors[0].exploration.version).toBe('exploration-v1');
    const unmovedBattle=good(startDungeonBattle(atEncounter(initial,0)));
    const movedBattle=good(startDungeonBattle(atEncounter(first,0)));
    expect(movedBattle.activeBattle).toEqual(unmovedBattle.activeBattle);
  });
  it('keeps cleared markers stationary and preserves a ready encounter under the player', () => {
    let s=fresh();
    s=good(startDungeonBattle(atEncounter(s,2)));
    const battle=s.activeBattle!;
    s=good(acceptDungeonBattle(s,{...battle,outcome:'playerWin',units:battle.units.map(u=>u.side==='enemy'?{...u,hp:0}:u)}));
    if(s.offer)s=good(dungeonItem(s,{...dungeonBoundary(s),type:'claimReward',offerId:s.offer.id,itemId:s.offer.options[0].itemId}));
    const cleared=s.floors[0].exploration.pois[2];
    for(let i=0;i<5;i++) {s=move(s);expect(s.floors[0].exploration.pois[2]).toEqual(cleared);}
    const beforeRejected = structuredClone(s);
    expect(stepDungeon(s,{id:s.id,depth:s.depth,revision:s.revision,destination:-1})).toEqual({ok:false,reason:'blockedStep'});
    expect(s).toEqual(beforeRejected);
    expect(stepDungeon(s,{id:s.id,depth:s.depth,revision:s.revision-1,destination:-1})).toEqual({ok:false,reason:'staleBoundary'});
  });
  it('rejects malformed movable markers, completion state and RNG rather than admitting unsafe saves', () => {
    const state=move(fresh()), f=state.floors[0], e=f.exploration;
    const attempt=(exploration:typeof e)=>readDungeon({...state,floors:[{...f,exploration}]});
    const overlap=e.pois.map((p,i)=>i===1?{...p,x:e.pois[0].x,y:e.pois[0].y}:p);
    expect(attempt({...e,pois:overlap}).ok).toBe(false);
    expect(attempt({...e,cleared:[2,2]}).ok).toBe(false);
    expect(attempt({...e,cleared:[2]}).ok).toBe(false);
    expect(attempt({...e,active:2}).ok).toBe(false);
    expect(attempt({...e,movement:{...e.movement!,step:-1}}).ok).toBe(false);
  });
  it('continues a current-format legacy-exploration active battle and upgrades movement after victory', () => {
    const initial=fresh(), started=good(startDungeonBattle(atEncounter(initial,0)));
    const oldExploration={...initial.floors[0].exploration,revealed:started.floors[0].exploration.revealed,visited:started.floors[0].exploration.visited};
    const legacyState=withLegacySight({...started,floors:[{...started.floors[0],exploration:oldExploration}]});
    const body={kind:'tactics-guru:dungeon',format:9,identity:hashJson({dungeonIdentity:previousDungeonIdentity,progression:HERO_PROGRESSION}),payload:legacyState};
    const legacy=decodeDungeon(canonical({...body,digest:hashJson(body)}));if(!legacy.ok)throw Error(legacy.reason);
    const battle=legacy.state.activeBattle!;
    const won=good(acceptDungeonBattle(legacy.state,{...battle,outcome:'playerWin',units:battle.units.map(u=>u.side==='enemy'?{...u,hp:0}:u)}));
    expect(won.floors[0].exploration.version).toBe('exploration-v2');
    expect(won.floors[0].exploration.cleared).toEqual([0]);
    expect(won.floors[0].exploration.active).toBe(0);
    expect(won.offer).not.toBeNull();
  });
  it('refuses an automatic movement write after another tab changes the saved dungeon', async () => {
    const m=memory(), initial=fresh(), firstStore=createDungeonStorage(()=>m), secondStore=createDungeonStorage(()=>m);
    expect(firstStore.save(initial).ok).toBe(true);
    const first=new DungeonSession(initial,firstStore), second=new DungeonSession(initial,secondStore);
    expect(first.continue(first.inspect())).toBe(true);expect(second.continue(second.inspect())).toBe(true);
    const before=second.snapshot, destination=move(before).floors[0].position;expect((await first.step({id:before.id,depth:before.depth,revision:before.revision,destination}))).toBe(true);
    const primary=m.getItem(DUNGEON_KEYS.primary),backup=m.getItem(DUNGEON_KEYS.backup);
    expect((await second.step({id:before.id,depth:before.depth,revision:before.revision,destination}))).toBe(false);expect(second.snapshot).toEqual(before);
    expect(second.status).toContain('changed');
    expect(m.getItem(DUNGEON_KEYS.primary)).toBe(primary);expect(m.getItem(DUNGEON_KEYS.backup)).toBe(backup);
    const reviewed = second.inspect();
    expect(second.retryWouldReplaceSave(reviewed)).toBe(true);
    expect(await second.retry(reviewed)).toBe(false);
    expect(m.getItem(DUNGEON_KEYS.primary)).toBe(primary);
    expect(m.getItem(DUNGEON_KEYS.backup)).toBe(backup);
    const advanced=first.snapshot, next=move(advanced).floors[0].position;
    expect(await first.step({ ...first.spatialBoundary, destination: next })).toBe(true);
    const after = secondStore.inspect();
    expect(await second.retry(reviewed, true)).toBe(false);
    expect(secondStore.inspect()).toEqual(after);
    expect(await second.retry(second.inspect(), true)).toBe(true);
  });
  it('asks before Retry installs a stale run over a different backup-only journey', async () => {
    const data = memory(), firstStore = createDungeonStorage(() => data), secondStore = createDungeonStorage(() => data);
    const initial = freshDungeon('old-retry-owner', 13), replacement = freshLocalDungeon('replacement-backup-only', 14);
    assert(firstStore.save(initial).ok);
    const owner = new DungeonSession(initial, firstStore);
    assert(owner.continue(owner.inspect()));
    assert(secondStore.replace(secondStore.inspect(), replacement).ok);
    assert(secondStore.remove('primary', secondStore.inspect().primary.text).ok);
    const review = owner.inspect();
    expect(review.primary.status).toBe('missing');
    expect(review.backup).toMatchObject({ status: 'valid', state: { id: replacement.id } });
    expect(owner.retryWouldReplaceSave(review)).toBe(true);
    expect(await owner.retry(review)).toBe(false);
    expect(secondStore.inspect()).toEqual(review);
    expect(await owner.retry(review, true)).toBe(true);
    expect(secondStore.inspect()).toMatchObject({
      primary: { state: { id: initial.id } }, backup: { state: { id: replacement.id } },
    });
  });
  it('reads current-format legacy exploration and upgrades its movement state only after a step', () => {
    const s=withLegacySight(fresh()), body={kind:'tactics-guru:dungeon',format:9,identity:hashJson({dungeonIdentity:previousDungeonIdentity,progression:HERO_PROGRESSION}),payload:s};
    const legacy=decodeDungeon(canonical({...body,digest:hashJson(body)}));
    if(!legacy.ok)throw Error(legacy.reason);
    expect(legacy.state.floors[0].exploration.version).toBe('exploration-v1');
    const upgraded=move(legacy.state);
    const next=encodeDungeon(upgraded);if(!next.ok)throw Error(next.reason);
    expect(JSON.parse(next.text).format).toBe(14);
    expect(decodeDungeon(next.text)).toEqual({ok:true,state:upgraded});
    for(const format of [7,8]){
      const old={...body,format};expect(decodeDungeon(canonical({...old,digest:hashJson(old)}))).toEqual({ok:false,reason:'incompatible'});
    }
  });
});

describe('authoritative unsaved departure state', () => {
  it('survives rejected commands and clears only after successful recovery saving', async () => {
    const m=memory(),store=createDungeonStorage(()=>m),session=new DungeonSession(fresh(),store);
    expect(session.savesProgress).toBe(true);expect(session.hasUnsavedProgress).toBe(true);
    session.playUnsaved();
    expect(session.savesProgress).toBe(false);
    const before=session.snapshot;
    expect((await session.step({id:before.id,depth:before.depth,revision:before.revision,destination:-1}))).toBe(false);
    expect(session.status).toContain('Movement refused');
    expect(session.hasUnsavedProgress).toBe(true);
    expect(session.savesProgress).toBe(false);
    expect((await session.retry(session.inspect()))).toBe(true);
    expect(session.hasUnsavedProgress).toBe(false);
    expect(session.savesProgress).toBe(true);
    const saved=session.snapshot;
    (await session.step({id:saved.id,depth:saved.depth,revision:saved.revision,destination:-1}));
    expect(session.hasUnsavedProgress).toBe(false);
  });
  it('retains the saved journey after failed replacement and unrelated feedback',async()=>{
    const m=memory(),store=createDungeonStorage(()=>m),session=new DungeonSession(fresh(),store);
    expect((await session.save())).toBe(true);
    expect(session.hasUnsavedProgress).toBe(false);
    const setItem=m.setItem;
    m.setItem=()=>{throw new DOMException('full','QuotaExceededError');};
    const review=session.inspect();
    expect(await session.replace(review,'replacement-unsaved',session.snapshot.seed+1)).toBe(false);
    expect(session.snapshot.id).not.toBe('replacement-unsaved');
    expect(store.inspect()).toEqual(review);
    const before=session.snapshot;
    (await session.step({id:before.id,depth:before.depth,revision:before.revision,destination:-1}));
    expect(session.status).toContain('Movement refused');
    expect(session.hasUnsavedProgress).toBe(false);
    m.setItem=setItem;
    expect((await session.retry(session.inspect()))).toBe(true);
    expect(session.hasUnsavedProgress).toBe(false);
    expect((await session.remove('primary',session.inspect()))).toBe(true);
    expect(session.hasUnsavedProgress).toBe(true);
  });
  it('adopts a valid saved dungeon without an unsaved warning', async () => {
    const m=memory(),store=createDungeonStorage(()=>m);expect(store.save(fresh()).ok).toBe(true);
    const session=new DungeonSession(fresh(),store);
    session.playUnsaved();expect(session.savesProgress).toBe(false);
    expect(session.continue(session.inspect())).toBe(true);
    expect(session.hasUnsavedProgress).toBe(false);
    expect(session.savesProgress).toBe(true);
  });
});

describe('versioned floor dimensions', () => {
  it.each([2, 5])('holds and reserves an adjacent encounter on a depth-%i Arena floor across reload', depth => {
    const base = freshDungeon(`wide-contact-${depth}`, 2);
    const floors = Array.from({length:depth}, (_,i) => {
      const descriptor = floorDescriptor(base.seed, i + 1), map = floorMap(descriptor);
      return {descriptor, position:descriptor.upstairs, completed:i === depth - 1 ? 0 : 3,
        exploration:freshExploration(descriptor.seed, descriptor.upstairs, map)};
    });
    const floor = floors[depth - 1], map = floorMap(floor.descriptor), width = map.width;
    expect(map.type).toBe('arena');
    expect(width).toBe(depth === 2 ? 24 : 36);
    const from = 10 * width + 9, approach = from + 1, target = approach + 1;
    const exploration = movableExploration(freshExploration(floor.descriptor.seed, from, map), floor.descriptor.seed, 0, 'ready');
    // The blocker is directly behind the held wanderer, so its shortest approach
    // would enter the reserved cell if held markers lost their occupancy.
    const positions = [{x:11,y:10}, {x:3,y:3}, {x:12,y:10}];
    floors[depth - 1] = {...floor, position:from, exploration:{...exploration,
      pois:exploration.pois.map((poi,i) => ({...poi,...positions[i]}))}};
    const state = good(readDungeon({...base,depth,floors}));
    const adjacent = good(stepDungeon(state,{id:state.id,depth,revision:state.revision,destination:approach}));
    const current = adjacent.floors[depth - 1];
    expect(adjacent.phase).toBe('ready');
    expect(poiCell(current.exploration.pois[0],width)).toBe(target);
    expect(new Set(current.exploration.pois.map(poi => poiCell(poi,width))).size).toBe(3);
    expect(poiCell(current.exploration.pois[2],width)).not.toBe(target);
    expect(current.exploration.movement!.step).toBe(1);
    const encoded = encodeDungeon(adjacent); assert(encoded.ok);
    const restored = good(decodeDungeon(encoded.text));
    const entered = good(stepDungeon(restored,{id:state.id,depth,revision:restored.revision,destination:target}));
    expect(entered.phase).toBe('battle');
    expect(entered.floors[depth - 1].exploration.active).toBe(0);
    expect(entered.floors[depth - 1].exploration.movement!.step).toBe(1);
    expect(entered.activeBattle!.seed).toBe(dungeonSeed(state.seed,depth,'battle',0));
  });
  it.each([9, 10])('retains a format-%i rooms-v1 history through movement and revisit, then grows only a new floor', format => {
    const base = freshDungeon('legacy-room-history', 13);
    const floors = Array.from({length:2}, (_,i) => {
      const {size:_size,...selected} = floorDescriptor(base.seed, i + 1);
      const map = generateMap(selected.seed,'rooms');
      const descriptor = {...selected, generator:'rooms-v1' as const, mapHash:hashJson(map),
        upstairs:map.cells.indexOf(1), downstairs:map.cells.lastIndexOf(1)};
      return {descriptor, position:descriptor.upstairs, completed:3,
        exploration:freshExploration(descriptor.seed,descriptor.upstairs,map)};
    });
    const original = withLegacySight({...base,depth:2,floors}), descriptors = floors.map(floor => floor.descriptor);
    const body = {kind:'tactics-guru:dungeon',format,
      identity:hashJson({dungeonIdentity:format === 9 ? previousDungeonIdentity : dungeonIdentity,progression:HERO_PROGRESSION}),payload:original};
    const raw = canonical({...body,digest:hashJson(body)}), m = memory();
    m.setItem(DUNGEON_KEYS.primary,raw);
    const storage = createDungeonStorage(()=>m), inspected = storage.inspect().primary;
    assert(inspected.status === 'valid');
    expect(inspected.state).toEqual(original);
    expect(inspected.text).toBe(raw);
    const floor = inspected.state.floors[1], map = floorMap(floor.descriptor);
    expect(map.width).toBe(20);
    expect(floor.descriptor).not.toHaveProperty('size');
    const destination = neighbors(floor.position,map.width,map.height).find(cell => map.cells[cell]);
    assert(destination !== undefined);
    const moved = good(stepDungeon(inspected.state,{id:base.id,depth:2,revision:base.revision,destination}));
    expect(moved.floors[1].position).toBe(destination);
    expect(storage.save(moved,raw)).toEqual({ok:true});
    expect(storage.inspect().backup.text).toBe(raw);
    const saved = storage.inspect().primary; assert(saved.status === 'valid');
    expect(saved.state).toEqual(moved);
    expect(JSON.parse(saved.text).format).toBe(14);
    expect(saved.state.floors[0].exploration.sightVersion).toBeUndefined();
    expect(saved.state.floors[1].exploration.sightVersion).toBe('wall-sight-v1');
    const ascended = good(stepDungeon(saved.state,{id:base.id,depth:2,revision:moved.revision,destination:floor.descriptor.upstairs}));
    expect(ascended.depth).toBe(1);
    const revisited = good(travelDungeon(atDownstairs(ascended),'descend',ascended.revision));
    expect(revisited.floors[1]).toEqual(ascended.floors[1]);
    const grown = good(travelDungeon(atDownstairs(revisited),'descend',revisited.revision));
    expect(grown.depth).toBe(3);
    expect(grown.floors.slice(0,2).map(floor => floor.descriptor)).toEqual(descriptors);
    expect(grown.floors.slice(0,2).map(floor => floorMap(floor.descriptor).width)).toEqual([20,20]);
    expect(grown.floors[2].descriptor).toEqual(floorDescriptor(base.seed,3));
    expect(grown.floors[2].descriptor.size).toBe(28);
    const encoded = encodeDungeon(grown); assert(encoded.ok);
    expect(decodeDungeon(encoded.text)).toEqual({ok:true,state:grown});
  });
  it('keeps shared cached geometry immutable and keyed by generator and size', () => {
    const a=floorDescriptor(19,2), first=floorMap(a);
    expect(Object.isFrozen(first)).toBe(true);expect(Object.isFrozen(first.cells)).toBe(true);
    expect(() => { (first.cells as number[])[0]=1; }).toThrow();
    expect(floorMap(a)).toBe(first);
    const other={...a,generator:a.generator === 'arena-v1' ? 'sector-graph-v1' as const : 'arena-v1' as const};
    expect(floorMap(other).type).toBe(a.generator === 'arena-v1' ? 'sector-graph' : 'arena');expect(floorMap(other)).not.toBe(first);
    expect(floorMap(a).cells[0]).toBe(0);
  });
  it('rejects changed saved geometry after immutable floor facts are warm', () => {
    const base=freshDungeon('warm-floor-facts',19);
    const floors=Array.from({length:5},(_,i)=>{const descriptor=floorDescriptor(base.seed,i+1),map=floorMap(descriptor);return {descriptor,position:descriptor.upstairs,completed:3,exploration:freshExploration(descriptor.seed,descriptor.upstairs,map)};});
    const state=good(readDungeon({...base,depth:5,floors}));
    const encoded=encodeDungeon(state);assert(encoded.ok);
    const reread = good(readDungeon(state));
    expect(reread.floors[0]).toBe(state.floors[0]);
    expect(Object.isFrozen(reread.floors[0].exploration.revealed)).toBe(true);
    expect(Object.isFrozen(floors[0].exploration.revealed)).toBe(false);
    expect(encodeDungeon(structuredClone(state))).toEqual(encoded);
    expect(readDungeon({ ...state, floors: [state.floors[1], state.floors[0], ...state.floors.slice(2)] }).ok).toBe(false);
    const brokenHistory = [{ ...state.floors[0], position: -1 }, ...state.floors.slice(1)];
    expect(readDungeon({ ...state, floors: brokenHistory }).ok).toBe(false);
    for(const patch of [{mapHash:'sha256:'+'0'.repeat(64)},{upstairs:state.floors[4].descriptor.upstairs+1},{downstairs:state.floors[4].descriptor.downstairs-1}]){
      const altered={...state,floors:state.floors.map((floor,i)=>i===4?{...floor,descriptor:{...floor.descriptor,...patch}}:floor)};
      expect(readDungeon(altered).ok).toBe(false);
    }
    expect(encodeDungeon(state)).toEqual(encoded);
    const cache=new FloorCache(1), original=floorDescriptor(19,5,cache);
    const map=cache.resolve(original.seed,original.generator,original.size);
    floorDescriptor(19,4,cache);
    expect(floorDescriptor(19,5,cache)).toEqual(original);
    expect(cache.resolve(original.seed,original.generator,original.size)).not.toBe(map);
  });
  it('grows new floors deterministically while preserving legacy floor geometry', () => {
    for (const [depth,size] of [[1,20],[2,24],[3,28],[4,32],[5,36],[6,36],[7,36],[20,36]] as const) {
      const descriptor = floorDescriptor(19,depth), map = floorMap(descriptor);
      expect(map.width).toBe(size); expect(map.height).toBe(size + Math.max(0, depth - 5));
      expect(floorMap(descriptor)).toEqual(map);
      expect(map.cells[descriptor.upstairs]).toBe(1); expect(map.cells[descriptor.downstairs]).toBe(1);
      const exploration=freshExploration(descriptor.seed,descriptor.upstairs,map);
      expect(new Set(exploration.pois.map(p=>poiCell(p,size))).size).toBe(3);
      for (const poi of exploration.pois) expect(map.cells[poiCell(poi,size)]).toBe(1);
    }
  });
  it.each([5, 8])('retains a step on floor %i through save and reload', depth => {
    const base = freshDungeon('large-floor-browser', 19);
    const floors = Array.from({ length: depth }, (_, i) => {
      const descriptor = floorDescriptor(base.seed, i + 1);
      const position = descriptor.upstairs;
      const exploration = freshExploration(descriptor.seed, position, floorMap(descriptor));
      return { descriptor, position, exploration, completed: i + 1 === depth ? 0 : 3 };
    });
    const state = good(readDungeon({ ...base, depth, floors }));
    const floor = floors[depth - 1];
    const map = floorMap(floor.descriptor);
    const destination = neighbors(floor.position, map.width, map.height).find(cell =>
      map.cells[cell] && !floor.exploration.pois.some(p => poiCell(p, map.width) === cell));
    assert(destination !== undefined);
    const moved = good(stepDungeon(state, { id: state.id, depth, revision: state.revision, destination }));
    expect(moved.floors[depth - 1].position).toBe(destination);
    const encoded = encodeDungeon(moved);
    assert(encoded.ok);
    expect(good(decodeDungeon(encoded.text))).toEqual(moved);
  });
  it('resumes a saved square sixth floor and grows the next floor on descent', () => {
    const base = freshDungeon('deep-square-history', 19);
    const floors = Array.from({ length: 6 }, (_, i) => {
      const { height, ...descriptor } = floorDescriptor(base.seed, i + 1);
      const map = floorMap(descriptor);
      const saved = { ...descriptor, mapHash: hashJson(map), upstairs: map.cells.indexOf(1), downstairs: map.cells.lastIndexOf(1) };
      return { descriptor: saved, completed: 3, position: saved.downstairs,
        exploration: freshExploration(saved.seed, saved.downstairs, map) };
    });
    const state = good(readDungeon({ ...base, depth: 6, floors }));
    const next = good(travelDungeon(state, 'descend', state.revision));
    expect(floorMap(next.floors[5].descriptor).height).toBe(36);
    expect(floorMap(next.floors[6].descriptor).height).toBe(38);
    const encoded = encodeDungeon(next);
    assert(encoded.ok);
    expect(good(decodeDungeon(encoded.text))).toEqual(next);
  });
  it('rejects altered dimensions and retains larger floors through storage and travel', () => {
    const original=clearFloor(fresh()), next=good(travelDungeon(atDownstairs(original),'descend',original.revision));
    const descriptor=next.floors[1].descriptor;
    expect(descriptor.size).toBe(24);
    const encoded=encodeDungeon(next); if(!encoded.ok)throw Error(encoded.reason);
    expect(decodeDungeon(encoded.text)).toEqual({ok:true,state:next});
    const bad=structuredClone(next); (bad.floors[1].descriptor as {size?:number}).size=36;
    expect(readDungeon(bad).ok).toBe(false);
    const back=good(travelDungeon(next,'ascend',next.revision));
    const again=good(travelDungeon(back,'descend',back.revision));
    expect(again.floors[1]).toEqual(next.floors[1]);
  });
});

 it('serializes an interleaved dungeon writer before checking either durable slot', async () => {
  let queue = Promise.resolve();
  vi.stubGlobal('navigator', {locks: {request: (key: string, task: () => void, admit?: (lock: object) => Promise<void>) => {
    if (admit) {
      expect(key).toBe(DUNGEON_KEYS.primary + ':writer');
      return admit({});
    }
    expect(key).toBe(DUNGEON_KEYS.primary);
    const pending = queue.then(task); queue = pending.catch(() => {}); return pending;
  }}});
  try {
    const initial = freshDungeon('locked-tabs', 13, undefined, true), m = memory();
    const aStore = createDungeonStorage(() => m), bStore = createDungeonStorage(() => m);
    assert(aStore.save(initial).ok);
    const a = new DungeonSession(initial, aStore, null, undefined, serializeBrowserDungeonWrite);
    const b = new DungeonSession(initial, bStore, null, undefined, serializeBrowserDungeonWrite);
    assert(a.continue(a.inspect())); assert(b.continue(b.inspect()));
    const f = initial.floors[0], map = floorMap(f.descriptor);
    const destination = neighbors(f.position,map.width,map.height).find(n => map.cells[n] && !f.exploration.pois.some(p => poiCell(p,map.width) === n))!;
    const command = {...a.spatialBoundary,destination}, before = a.snapshot, original = m.getItem(DUNGEON_KEYS.primary);
    let attempted: Promise<boolean> | undefined;
    const write = m.setItem;
    m.setItem = (key, text) => { if (key === DUNGEON_KEYS.backup && !attempted) attempted = a.step(command); write(key,text); };
    expect(await b.step(command)).toBe(true);
    expect(await attempted).toBe(false);
    expect(a.snapshot).toEqual(before);
    const durable = bStore.inspect(); assert(durable.primary.status === 'valid');
    expect(durable.primary.state).toEqual(b.snapshot);
    expect(durable.primary.state.stats?.movesTaken).toBe(1);
    expect(durable.backup.text).toBe(original);
    expect(a.status).toContain('changed');
  } finally { vi.unstubAllGlobals(); }
 });
 it('refuses dungeon mutations without an exclusive writer and retains exportable progress', async () => {
  const m = memory(), storage = createDungeonStorage(() => m), initial = fresh();
  assert(storage.save(initial).ok);
  const owner = new DungeonSession(initial, storage, null, undefined, (_task,unavailable) => unavailable());
  assert(owner.continue(owner.inspect()));
  const before = [...m.values], state = owner.snapshot;
  expect(await owner.save()).toBe(false);
  expect(await owner.startEncounter()).toBeNull();
  expect(await owner.retry(owner.inspect())).toBe(false);
  expect(await owner.remove('primary', owner.inspect())).toBe(false);
  expect(await owner.replace(owner.inspect(), 'lockless-replacement', 14)).toBe(false);
  expect([...m.values]).toEqual(before); expect(owner.snapshot).toEqual(state);
  expect(owner.exports(owner.inspect()).length).toBeGreaterThan(0);
 });

it.each(['blur', 'tick', 'storage refusal', 'lock refusal', 'dispose'] as const)(
  'settles a dungeon autosave with its playtime sample after %s',
  async scenario => {
    const m = memory(), storage = createDungeonStorage(() => m);
    const initial = freshDungeon('queued-clock', 13, undefined, true);
    assert(storage.save(initial).ok);
    const writes: { grant: () => void; refuse: () => void }[] = [];
    let now = 0;
    const owner = new DungeonSession(initial, storage, null, () => now, (grant, refuse) => writes.push({ grant, refuse }));
    assert(owner.continue(owner.inspect()));
    owner.setPlaytimeActive(true);

    const feedback = 'Fighter reached level 2.';
    const saving = owner.save(false, feedback);
    expect(owner.status).toBe(`Saving dungeon… ${feedback}`);
    now = scenario === 'tick' ? 5000 : 1234;
    owner.setPlaytimeActive(scenario === 'tick');
    if (scenario === 'tick') {
      now += 1000;
      owner.setPlaytimeActive(false);
    }
    if (scenario === 'dispose') owner.dispose();
    const storedBefore = m.getItem(DUNGEON_KEYS.primary);
    if (scenario === 'storage refusal') m.setItem = () => { throw Error('denied'); };
    const queued = writes.splice(0);
    for (const write of queued) {
      if (scenario === 'lock refusal') write.refuse();
      else write.grant();
    }

    if (scenario === 'storage refusal' || scenario === 'lock refusal') {
      expect(owner.status).toContain('Progress unsaved:');
      expect(owner.status).toContain(feedback);
      expect(await saving).toBe(false);
      expect(m.getItem(DUNGEON_KEYS.primary)).toBe(storedBefore);
      expect(owner.hasUnsavedProgress).toBe(true);
    } else {
      if (scenario !== 'dispose') expect(owner.status).toBe(`Dungeon saved on this device. ${feedback}`);
      expect(await saving).toBe(true);
      const durable = storage.inspect().primary;
      assert(durable.status === 'valid');
      expect(durable.state).toEqual({ ...initial, stats: { ...initial.stats!, activeMs: now } });
      expect(owner.hasUnsavedProgress).toBe(false);
    }
    expect(queued).toHaveLength(1);
  },
);

it('finishes accepted dungeon progress after disposal without a playtime sample', async () => {
 const m=memory(),storage=createDungeonStorage(()=>m),pending:(()=>void)[]=[];
 const initial=freshDungeon('paused-dispose',13,undefined,true);assert(storage.save(initial).ok);
 const owner=new DungeonSession(initial,storage,null,()=>0,task=>pending.push(task));
 assert(owner.continue(owner.inspect()));
 let writes=0;const set=m.setItem.bind(m);m.setItem=(key,value)=>{writes++;set(key,value);};
 const saving=owner.save(false,'Fighter reached level 2.');owner.dispose();
 while(pending.length)pending.shift()!();
 expect(await saving).toBe(true);expect(writes).toBeGreaterThan(0);expect(owner.hasUnsavedProgress).toBe(false);
});

describe('dungeon autosaves pending during battle commands', () => {
 const battleOwner = async (revision: number) => {
  const m = memory(), storage = createDungeonStorage(() => m), pending: (() => void)[] = [];
  const initial = atEncounter({ ...freshDungeon('pending-battle', 13, undefined, true), revision });
  assert(storage.save(initial).ok);
  let now = 0;
  const owner = new DungeonSession(initial, storage, null, () => now, task => pending.push(task));
  assert(owner.continue(owner.inspect()));
  const starting = owner.startEncounter(); pending.shift()!();
  const battle = await starting; assert(battle);
  owner.setPlaytimeActive(true);
  // One accepted command: the enemy acts on its turn, otherwise the active hero ends its turn.
  const act = () => {
   const step = battle.phase === 'enemy' ? battle.nextEnemy()
    : (battle.prepare({ type: 'endTurn', unitId: battle.active.id }), battle.confirm());
   assert(step); battle.finishPresentation(step.token);
  };
  return { storage, pending, owner, battle, act, advance: (ms: number) => { now += ms; } };
 };

 it('carries a superseded autosave feedback into the next accepted save', async () => {
  const { pending, owner, act } = await battleOwner(0);
  const feedback = 'Fighter reached level 2.';
  const first = owner.save(false, feedback);
  act();
  expect(owner.status).toBe(`Saving dungeon… ${feedback}`);
  while (pending.length) pending.shift()!();
  expect(await first).toBe(false);
  expect(owner.status).toBe(`Dungeon saved on this device. ${feedback}`);
  expect(owner.explorationStatus).toBe(owner.status);
  expect(owner.lootStatus).toBe('');
  expect(owner.hasUnsavedProgress).toBe(false);
 });

 it('keeps a pending autosave when a later battle boundary is rejected after a playtime sample', async () => {
  // The first command reaches the final revision; the next one is rejected after sampling playtime.
  const { storage, pending, owner, battle, act, advance } = await battleOwner(Number.MAX_SAFE_INTEGER - 2);
  act();
  const accepted = owner.snapshot;
  expect(accepted.revision).toBe(Number.MAX_SAFE_INTEGER);
  advance(750);
  act();
  expect(owner.status).toContain('Dungeon boundary rejected');
  while (pending.length) pending.shift()!();
  const durable = storage.inspect().primary; assert(durable.status === 'valid');
  expect(durable.state).toEqual({ ...accepted, stats: { ...accepted.stats!, activeMs: 750 } });
  expect(owner.status).toContain('Dungeon boundary rejected');
  expect(battle.phase).toBe('disposed');
  expect(battle.nextEnemy()).toBeNull();
  expect(battle.prepare({ type: 'endTurn', unitId: battle.active.id }).ok).toBe(false);
  expect(owner.hasUnsavedProgress).toBe(false);
 });
});

it('keeps the continued backup and its sidecars intact when the primary write fails', async () => {
 const data = memory(), store = createDungeonStorage(() => data), initial = fresh();
 assert(store.save(initial).ok);
 assert(store.save({ ...initial, revision: 1 }).ok);
 const before = new Map(data.values), owner = new DungeonSession(initial, store);
 assert(owner.continue(owner.inspect(), 'backup'));
 const write = data.setItem;
 data.setItem = (key, text) => {
   if (key === DUNGEON_KEYS.primary) throw new DOMException('full', 'QuotaExceededError');
   write(key, text);
 };
 expect(await owner.save()).toBe(false);
 expect(owner.status).toContain('quota');
 expect(data.values).toEqual(before);
 data.setItem = write;
 assert(await owner.retry(owner.inspect()));
 expect(store.inspect()).toMatchObject({
   primary: { state: { revision: initial.revision } },
   backup: { state: { revision: 1 } },
 });
});

it('refuses the first write from a backup that another tab removed', async () => {
 const data = memory(), store = createDungeonStorage(() => data), initial = fresh();
 assert(store.save(initial).ok);
 assert(store.remove('primary', store.inspect().primary.text).ok);
 const owner = new DungeonSession(initial, store);
 assert(owner.continue(owner.inspect(), 'backup'));
 const other = createDungeonStorage(() => data);
 assert(other.remove('backup', other.inspect().backup.text).ok);
 expect(await owner.save()).toBe(false);
 expect(owner.status).toContain('changed');
 expect(bothDungeonSlotsMissing(store.inspect())).toBe(true);
});

it('flushes explicitly unsaved playtime in memory while the write lock is held', async () => {
 const pending: (() => void)[] = []; let now = 0;
 const data = memory(), owner = new DungeonSession(fresh(), createDungeonStorage(() => data), null, () => now, task => pending.push(task));
 owner.playUnsaved(); owner.setPlaytimeActive(true); now = 4000;
 const flush = owner.flushPlaytime();
 expect(pending).toHaveLength(0);
 await flush;
 expect(owner.snapshot.stats?.activeMs).toBe(4000);
 expect(owner.status).toContain('Playing unsaved');
 const retry = owner.retry(owner.inspect());
 expect(pending).toHaveLength(1); pending.shift()!();
 expect(await retry).toBe(true);
});

it('never applies sampled time to a different save written before resume', async () => {
 const data = memory(), storage = createDungeonStorage(() => data), initial = freshDungeon('stale-clock', 13, undefined, true);
 assert(storage.save(initial).ok);
 let now = 0; const grants: (() => void)[] = [];
 const owner = new DungeonSession(initial, storage, null, () => now, task => grants.push(task));
 assert(owner.continue(owner.inspect())); owner.setPlaytimeActive(true); now = 4000; owner.dispose();
 expect(grants).toHaveLength(1);
 const next = { ...initial, revision: initial.revision + 1 }, other = createDungeonStorage(() => data);
 assert(other.save(next).ok);
 grants.shift()!();
 const resumed = new DungeonSession(initial, createDungeonStorage(() => data));
 assert(resumed.continue(resumed.inspect()));
 expect(resumed.snapshot).toEqual(next);
 expect(other.inspect().primary).toMatchObject({ state: next });
});

it('finishes the admitted dungeon clock checkpoint under its lock after disposal', async () => {
 const m=memory(),storage=createDungeonStorage(()=>m),pending:(()=>void)[]=[];let now=0;
 const initial=freshDungeon('closing-clock',13,undefined,true);assert(storage.save(initial).ok);
 const owner=new DungeonSession(initial,storage,null,()=>now,task=>pending.push(task));
 assert(owner.continue(owner.inspect()));owner.setPlaytimeActive(true);now=4000;
 const flushed=owner.flushPlaytime();owner.dispose();
 expect(storage.inspect().primary.status).toBe('valid');
 while(pending.length)pending.shift()!();await flushed;
 const durable=storage.inspect().primary;assert(durable.status==='valid');
 expect(durable.state.stats?.activeMs).toBe(4000);
 const expected = { ...initial, stats: { ...initial.stats!, activeMs: 4000 } };
 for (let i = 0; i < 2; i++) {
  const resumed = new DungeonSession(initial, createDungeonStorage(() => m));
  assert(resumed.continue(resumed.inspect()));
  expect(resumed.snapshot).toEqual(expected);
  resumed.dispose();
 }
 expect(storage.inspect().primary).toEqual(durable);
});

it('upgrades the rebased counter format 16 while preserving exact fog memory', () => {
 const stats=JSON.parse(readFileSync('tests/fixtures/saves/issue-270/counter-dungeon-v1.json','utf8')).payload.stats;
 const payload={...freshDungeon('fog-counter-upgrade',13),stats};
 const current=encodeDungeon(payload);assert(current.ok);
 const {digest,...body}=JSON.parse(current.text);body.format=16;body.payload=payload;
 const read=decodeDungeon(canonical({...body,digest:hashJson(body)}));assert(read.ok);
 expect(read.state.floors).toEqual(payload.floors);
 expect(read.state.stats).toEqual({...stats,version:2,timeCoverage:'since-upgrade'});
 const timed=encodeDungeon(read.state);assert(timed.ok);expect(JSON.parse(timed.text).format).toBe(17);
 expect(decodeDungeon(timed.text)).toEqual(read);
});

it('flushes dungeon writes queued by an earlier checkpoint observer before reviewing bytes', async () => {
 const m=memory(),storage=createDungeonStorage(()=>m),pending:(()=>void)[]=[];
 const initial=freshDungeon('nested-checkpoints',13,undefined,true);assert(storage.save(initial).ok);
 const owner=new DungeonSession(initial,storage,null,()=>0,task=>pending.push(task));assert(owner.continue(owner.inspect()));
 let once=true;
 // Save feedback is immediate; install the observer after queuing the first checkpoint.
 owner.onChange=null;void owner.save();owner.onChange=()=>{if(once){once=false;void owner.save();}};
 let done=false;const flush=owner.flushPlaytime().then(()=>{done=true;});
 pending.shift()!();await Promise.resolve();expect(done).toBe(false);expect(pending).toHaveLength(1);
 pending.shift()!();await flush;expect(done).toBe(true);expect(owner.hasUnsavedProgress).toBe(false);
});

it.each([['primary','granted'],['primary','refused'],['backup','granted'],['backup','refused']] as const)('does not publish an old queued autosave after continuing %s when the lock is %s', async (slot,lock) => {
 const m=memory(),storage=createDungeonStorage(()=>m),pending:(()=>void)[]=[];let now=0;
 const initial=freshDungeon('queued-continue',13,undefined,true);assert(storage.save(initial).ok);
 const primary={...initial,stats:{...initial.stats!,movesTaken:2}};assert(storage.save(primary).ok);
 const owner=new DungeonSession(primary,storage,null,()=>now,(grant,refuse)=>pending.push(lock==='granted'?grant:refuse));
 assert(owner.continue(owner.inspect()));owner.setPlaytimeActive(true);
 const save=owner.save(false,'Older action.');now=200;owner.setPlaytimeActive(false);
 const review=owner.inspect();assert(owner.continue(review,slot));
 const bytes=[m.getItem(DUNGEON_KEYS.primary),m.getItem(DUNGEON_KEYS.backup)],continued=owner.snapshot,status=owner.status;
 while(pending.length)pending.shift()!();expect(await save).toBe(false);
 expect([m.getItem(DUNGEON_KEYS.primary),m.getItem(DUNGEON_KEYS.backup)]).toEqual(bytes);
 expect(owner.snapshot).toEqual(continued);expect(owner.hasUnsavedProgress).toBe(false);expect(owner.status).toBe(status);
});

it('keeps the landing clear for the first step after restoring a fresh descent', () => {
  // Seed 6074 used to place the Desert Guardian immediately east of the landing.
  const base = freshDungeon('safe-arrival', 6074);
  const cleared = atDownstairs({ ...base, floors: [{ ...base.floors[0], completed: 3 }] });
  const arrived = good(travelDungeon(cleared, 'descend', cleared.revision));
  const floor = arrived.floors[1];
  const map = floorMap(floor.descriptor);
  const landing = [floor.position, ...neighbors(floor.position, map.width, map.height)];
  expect(floor.position).toBe(floor.descriptor.upstairs);
  for (const poi of floor.exploration.pois) expect(landing).not.toContain(poiCell(poi, map.width));
  const encoded = encodeDungeon(arrived);
  assert(encoded.ok);
  const restored = decodeDungeon(encoded.text);
  assert(restored.ok);
  const state = restored.state;
  const east = floor.position + 1;
  const moved = good(stepDungeon(state, { id: state.id, depth: state.depth, revision: state.revision, destination: east }));
  expect(moved).toMatchObject({ depth: 2, phase: 'ready', activeBattle: null, party: base.party });
  expect(moved.floors[1].position).toBe(east);
});
