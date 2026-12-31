import { encodeAccountInventory } from '../../src/domain/accountInventory';
import { RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';
import { reconcileShopFinish } from '../../src/persistence/rankedShopClient';
import { currentFloor, dungeonBoundary, dungeonItem, freshRankedDungeon } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { matchesRankedRuleset } from '../../src/domain/rankedDungeon';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assert, expect, it } from 'vitest';
import { rankedDungeonV5, rankedDungeonV4, rankedDungeonV3, playableDungeonRuleset } from '../../src/domain/rankedDungeonVersions';
import { isPlayableDungeonAdmission, type RankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { profileOpening, readIssuedOpening } from '../../src/domain/shopBalance';
import { verifyRankedDungeonReplay } from '../../src/domain/rankedDungeonReplay';
import { freezeRankedFinish, type CapturedInput } from '../../src/persistence/rankedFinishOutbox';
import { createRankedDungeonVerificationWorker } from '../../src/server/rankedDungeonVerification';
import { createProfileShopStore } from '../../src/server/leaderboard/profileShopLedger';
import { LeaderboardStore } from '../../src/server/leaderboard/store';

const gear = { instanceId: 'past:reward:1', itemId: 'item:warding_charm', rarity: 'epic' } as const;
const inventory = { materials: [{ materialId: 'material:arcane-dust', quantity: 2 }], dungeons: [],
  progress: { xp: 19, recipes: ['recipe:revive-kit'] }, gear: [gear] } as const;
const pins = { ...rankedDungeonV5, opensAt: 1, closesAt: 20, finishBy: 100 };
const attempt: RankedDungeonAdmission = { playerId: 'owner', runId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', status: 'open',
  createdAt: 10, seed: 7, rulesetId: pins.id, ruleset: pins, shopOpening: profileOpening(inventory) };
const inputs: CapturedInput[] = [
  ...[62,63,64,65,85,105,125,145,165,164,163].map(destination => ({ type: 'walk' as const, destination })),
  ...[3,2,1,3,2,1,3,2,1,1].map(unitId => ({ type: 'combat' as const, decision: { type: 'endTurn' as const, unitId } })),
];

it('pins the full profile in the issuer transaction and preserves it across later account changes and restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'issued-profile-')), file = join(dir, 'board.sqlite');
  let store = new LeaderboardStore(file, createProfileShopStore);
  try {
    const player = store.ensurePlayer('issuer', 'owner')!;
    const effect = { grant: inventory.materials, spend: [], xp: 19, learn: inventory.progress.recipes, deposit: [gear], remove: [] };
    assert(store.inventories.applyVerified(player, 'earned:1', effect).ok);
    store.publishRuleset(pins);
    const start = store.startAttempt(player, 'first', () => 10)!;
    assert(isPlayableDungeonAdmission(start, player));
    expect(start.shopOpening).toEqual(attempt.shopOpening);
    assert(store.inventories.applyVerified(player, 'earned:2', { ...effect, deposit: [], remove: [gear.instanceId] }).ok);
    expect(store.startAttempt(player, 'next', () => 12)!.shopOpening).toMatchObject({ progress: { xp: 38 }, gear: [] });
    store.close();
    store = new LeaderboardStore(file, createProfileShopStore);
    expect(store.getAttempt(player, start.runId)).toEqual(start);
    expect(store.getAttempt(randomUUID(), start.runId)).toBeUndefined();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('replays from captured inputs and refuses modified XP, recipes, gear, owner and older board identities', () => {
  const finish = freezeRankedFinish(attempt, inputs);
  assert(finish.status === 'pending' && finish.replay);
  const payload = JSON.parse(finish.replay);
  expect(payload.shopOpening).toEqual(attempt.shopOpening);
  expect(payload.shopOpening).not.toHaveProperty('dungeons');
  const result = verifyRankedDungeonReplay(finish.replay, attempt, attempt.playerId);
  assert(result.ok);
  const worker = createRankedDungeonVerificationWorker(new Uint8Array(32).fill(9), 3);
  let job = worker(finish.replay, attempt, attempt.playerId);
  assert(job.status === 'pending');
  for (let n = 0; job.status === 'pending' && n < 100; n++)
    job = worker(finish.replay, attempt, attempt.playerId, job.checkpoint);
  expect(job).toMatchObject({ status: 'complete', result });
  for (const change of [{ gear: [] }, { progress: { xp: 22, recipes: [] } }, { progress: { xp: 19, recipes: [] } },
    { gear: [{ ...gear, rarity: 'legendary' }] }, { progress: { xp: 19, recipes: ['unknown'] } }]) {
    const text = JSON.stringify({ ...payload, shopOpening: { ...payload.shopOpening, ...change } });
    expect(verifyRankedDungeonReplay(text, attempt, attempt.playerId).ok).toBe(false);
  }
  expect(verifyRankedDungeonReplay(finish.replay, attempt, 'wrong').ok).toBe(false);
  for (const old of [rankedDungeonV3, rankedDungeonV4]) expect(readIssuedOpening(old.id, attempt.shopOpening)).toBeNull();
  expect(playableDungeonRuleset(pins.id)).toBeUndefined();
});

it('round trips a versioned ranked stash without authorizing any unissued piece', () => {
  const world = freshRankedDungeon(attempt.runId, 7, pins);
  const borrowed = dungeonItem(world, { ...dungeonBoundary(world), type: 'takeFromStash', gear });
  assert(borrowed.ok);
  const saved = encodeDungeon(borrowed.state);
  assert(saved.ok);
  expect(JSON.parse(saved.text).format).toBe(25);
  expect(decodeDungeon(saved.text)).toEqual({ ok: true, state: borrowed.state });
  expect(currentFloor(borrowed.state)).toEqual(currentFloor(world));
  expect(matchesRankedRuleset(borrowed.state, rankedDungeonV4)).toBe(false);
  expect(matchesRankedRuleset(borrowed.state, pins)).toBe(true);
  const take = { type: 'item', choice: { type: 'takeFromStash', gear } } as const;
  const play = (actions: CapturedInput[]) => {
    const finish = freezeRankedFinish(attempt, [...actions, ...inputs]);
    assert(finish.status === 'pending' && finish.replay);
    return verifyRankedDungeonReplay(finish.replay, attempt, attempt.playerId);
  };
  expect(play([take]).ok).toBe(true);
  expect(play([take,take]).ok).toBe(false);
  for (const change of [{ instanceId: 'unissued:loot:1' }, { rarity: 'legendary' as const }, { itemId: 'item:aiming_charm' as const }])
    expect(play([{ type: 'item', choice: { type: 'takeFromStash', gear: { ...gear, ...change } } }])).toMatchObject({
      ok: false, reason: 'invalidTransition', inputIndex: 0 });
  const returned = { type: 'item', choice: { type: 'discardEquipment', instanceId: gear.instanceId } } as const;
  expect(play([take, returned, take]).ok).toBe(true);
});

it('resumes and verifies a stash larger than an entire replay without trimming gear or trusting a new snapshot', async () => {
  const pieces = Array.from({ length: 3500 }, (_, i) => ({ ...gear, instanceId: 'past:reward:' + i }));
  const full = { ...inventory, gear: pieces };
  expect(encodeAccountInventory(full)!.length).toBeGreaterThan(256 * 1024);
  const issued = { ...attempt, ruleset: { ...pins, finishBy: Date.now() + 60_000 }, shopOpening: profileOpening(full) };
  const state = freshRankedDungeon(issued.runId, issued.seed, pins);
  const entries = new Map<string, string>();
  const storage = { getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); } };
  let source = { ...issued, shopOpening: profileOpening(inventory) };
  const account = { rankedOwner: issued.playerId, rankedNamespace: 'fixture', canConnect: true, async retireRankedDungeon() {},
    async rankedDungeonFinish() { throw Error('offline'); }, async rankedShop() { return { admission: source }; } };
  const capture = () => new RankedDungeonCapture(account, () => storage as Storage);
  const start = capture(), last = pieces.at(-1)!;
  assert(start.begin(issued, state));
  start.attach(state);
  expect(start.canBorrow(state, last)).toBe(true);
  const [text] = entries.values();
  expect(text.length).toBeLessThan(2048);
  const { admission } = JSON.parse(text);
  expect(isPlayableDungeonAdmission(admission, issued.playerId)).toBe(false);
  const resume = capture();
  resume.attach(state);
  expect(resume.isActive).toBe(true);
  expect(await resume.loadIssuedGear(state)).toBe(false);
  expect(resume.canBorrow(state, last)).toBe(false);
  source = issued;
  expect(await resume.loadIssuedGear(state)).toBe(true);
  expect(resume.canBorrow(state, last)).toBe(true);
  const take = { type: 'item', choice: { type: 'takeFromStash', gear: last } } as const;
  const finish = freezeRankedFinish(admission, [take, ...inputs]);
  assert(finish.status === 'pending' && finish.replay);
  expect(finish.replay.length).toBeLessThan(2048);
  expect(reconcileShopFinish(admission, finish.replay, { admission: issued, balance: { materials: inventory.materials }, commands: [] }))
    .toMatchObject({ replay: finish.replay });
  expect(verifyRankedDungeonReplay(finish.replay, issued, issued.playerId).ok).toBe(true);
  expect(verifyRankedDungeonReplay(finish.replay, attempt, issued.playerId).ok).toBe(false);
  expect(verifyRankedDungeonReplay(finish.replay, admission, issued.playerId).ok).toBe(false);
  const edited = JSON.parse(finish.replay);
  edited.shopOpening.gearRef = 'sha256:' + '0'.repeat(64);
  expect(verifyRankedDungeonReplay(JSON.stringify(edited), issued, issued.playerId).ok).toBe(false);
  account.rankedOwner = 'someone-else';
  resume.accountChanged();
  expect(resume.canBorrow(state, last)).toBe(false);
});

it('accepts an earlier full v5 opening in an accepted prefix or pending finish, without allowing altered gear', () => {
  const pieces = Array.from({ length: 65 }, (_, i) => ({ ...gear, instanceId: 'past:reward:' + i }));
  const issued = { ...attempt, shopOpening: profileOpening({ ...inventory, gear: pieces }) };
  const take = { type: 'item', choice: { type: 'takeFromStash', gear: pieces[64] } } as const;
  const fresh = freezeRankedFinish(issued, [take, ...inputs]);
  assert(fresh.status === 'pending' && fresh.replay);
  const previous = { ...JSON.parse(fresh.replay), shopOpening: issued.shopOpening };
  const legacy = JSON.stringify(previous);
  const history = { admission: issued, balance: { materials: inventory.materials }, commands: [] };
  expect(verifyRankedDungeonReplay(legacy, issued, issued.playerId).ok).toBe(true);
  expect(reconcileShopFinish(issued, legacy, history)).toMatchObject({ replay: fresh.replay });
  // A trade the service accepted before the update is restored once, however often the finish is sent.
  const sale = { type: 'trade', quote: { side: 'sell', materialId: 'material:arcane-dust', revision: 0, owned: 2 } } as const;
  for (let sent = 0; sent < 2; sent++) {
    const merged = reconcileShopFinish(issued, legacy, { ...history, commands: [take, inputs[0], sale] });
    assert(merged?.status === 'pending' && merged.replay);
    expect(JSON.parse(merged.replay).inputs.filter((input: CapturedInput) => input.type === 'trade')).toEqual([sale]);
    expect(verifyRankedDungeonReplay(merged.replay, issued, issued.playerId))
      .toMatchObject({ ok: true, shopBalance: { materials: [{ quantity: 1 }], wallet: { revision: 1 } } });
  }
  const forged = JSON.stringify({ ...previous, shopOpening: profileOpening({ ...inventory, gear: [...pieces].reverse() }) });
  expect(verifyRankedDungeonReplay(forged, issued, issued.playerId).ok).toBe(false);
  expect(reconcileShopFinish(issued, forged, history)).toBeNull();
});
