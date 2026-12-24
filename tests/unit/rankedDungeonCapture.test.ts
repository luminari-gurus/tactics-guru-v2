import { reachIssuedFighterTurn } from '../helpers/issuedDungeonCombat';
import { awardHero } from '../../src/domain/progression';
import { dungeonContent } from '../../src/content/dungeon';
import { assert, expect, test, vi } from 'vitest';
import { AccountError } from '../../src/accounts/playerAccount';
import { DungeonSession } from '../../src/app/DungeonSession';
import { dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';
import { atEncounter } from '../helpers/dungeonFixtures';
import type { RankedFinishReceipt } from '../../src/domain/rankedDungeonFinish';
import { freshDungeon, floorMap, stepDungeon } from '../../src/domain/dungeon';
import { neighbors } from '../../src/domain/exploration';
import { rankedFloorLimit, rankedReloadLimit, type RankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import { freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { rankedDungeonV1, rankedDungeonV2 } from '../../src/domain/rankedDungeonVersions';
import { RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';

const admission: RankedDungeonAdmission = {
  runId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  playerId: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  seed: 64, status: 'open', createdAt: 1, rulesetId: rankedDungeonV1.id,
  ruleset: { ...rankedDungeonV1, opensAt: 0, closesAt: 2, finishBy: 3 },
};

test('recovers an interrupted save without creating a ranked fork or mixing accounts', () => {
  const start = freshDungeon(admission.runId, admission.seed, rankedDungeonV1.encounterPolicy, true);
  const floor = start.floors[0], map = floorMap(floor.descriptor);
  const directions = neighbors(floor.position, map.width, map.height).filter(index => !!map.cells[index]);
  expect(directions.length).toBeGreaterThan(1);
  const step = (destination: number) => {
    const next = stepDungeon(start, { id: start.id, revision: 0, depth: 1, destination });
    if (!next.ok) throw Error(next.reason);
    return next.state;
  };
  const entries = new Map();
  const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); } };
  const account = { rankedOwner: admission.playerId, rankedNamespace: 'fixture', canConnect: false, async retireRankedDungeon() {},
    async rankedDungeonFinish() { throw Error('offline'); } };
  const owner = () => new RankedDungeonCapture(account, () => storage as Storage);
  const first = owner();
  expect(first.begin(admission, start)).toBe(true);
  first.attach(start);
  first.record({ type: 'walk', destination: directions[0] });
  expect(first.save(step(directions[0]), () => false)).toBe('saveFailed');

  const recovering = owner();
  recovering.attach(start);
  expect(recovering.isActive).toBe(true);
  recovering.record({ type: 'walk', destination: directions[1] });
  const accepted = step(directions[1]);
  expect(recovering.save(accepted, () => true)).toBe('saved');
  const key = `fixture:ranked:v1:${admission.playerId}:${admission.runId}`;
  const confirmed = entries.get(key);
  expect(JSON.parse(confirmed)).toMatchObject({
    head: { through: 1 },
    chunks: [{ runId: start.id, from: 0, inputs: [{ type: 'walk', destination: directions[1] }] }],
  });
  expect(JSON.parse(confirmed).previous).toBeUndefined();

  const stale = owner();
  stale.attach(step(directions[0]));
  expect(stale.isActive).toBe(false);
  const backup = owner();
  backup.attach(accepted, true);
  expect(backup.isActive).toBe(false);
  const differentOwner = owner();
  account.rankedOwner = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  differentOwner.attach(accepted);
  expect(differentOwner.isActive).toBe(false);
  expect(differentOwner.owns(accepted)).toBe(false);
  expect(differentOwner.retire(accepted, 'abandoned')).toBe(false);
  expect(recovering.save(accepted, () => true)).toBe('saved');
  expect(recovering.isActive).toBe(false);
  expect(entries.get(key)).toBe(confirmed);
});

function setupOutbox() {
  const values: Record<string, string> = {};
  const storage = {
    getItem: (key: string) => values[key] ?? null,
    setItem: (key: string, value: string) => { values[key] = value; },
    removeItem: (key: string) => { delete values[key]; },
  };
  const playerId = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const admission = (runId: string, seed: number): RankedDungeonAdmission => ({
    playerId, runId, seed, status: 'open', createdAt: 1, rulesetId: rankedDungeonV1.id,
    ruleset: { ...rankedDungeonV1, opensAt: 0, closesAt: 2, finishBy: 3 },
  });
  const first = admission('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', 64);
  const capture = (account: ConstructorParameters<typeof RankedDungeonCapture>[0]) => new RankedDungeonCapture(account,
    () => new Proxy(storage, { ownKeys: () => Object.keys(values), getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }) as Storage);
  const journal = (runId: string) => JSON.parse(values[`fixture:ranked:v1:${playerId}:${runId}`]);
  return { playerId, first, admission, capture, journal, storage };
}

test.each([null, '{', 'null'])('acknowledges receipt-only abandonment with sibling journal %j', async damaged => {
  const { playerId, first, capture, journal, storage } = setupOutbox();
  const start = freshDungeon(first.runId, first.seed, rankedDungeonV1.encounterPolicy, true);
  const floor = start.floors[0], map = floorMap(floor.descriptor);
  const destination = neighbors(floor.position, map.width, map.height).find(index => !!map.cells[index])!;
  const next = stepDungeon(start, { id: start.id, revision: 0, depth: 1, destination });
  if (!next.ok) throw Error(next.reason);
  const calls: unknown[][] = [];
  const account = {
    rankedOwner: playerId, rankedNamespace: 'fixture', canConnect: true,
    async retireRankedDungeon(...args: unknown[]) { calls.push(args); },
    async rankedDungeonFinish() { throw Error('unexpected finish'); },
  };
  const playing = capture(account);
  const unrelated = `fixture:ranked:v1:${playerId}:cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee`;
  if (damaged !== null) storage.setItem(unrelated, damaged);
  expect(playing.begin(first, start)).toBe(true);
  playing.attach(start);
  playing.record({ type: 'walk', destination });
  expect(playing.save(next.state, () => true)).toBe('saved');
  expect(journal(first.runId).chunks).toHaveLength(1);

  // Simulate closing the page after the End Run receipt commits, before retirement.
  storage.setItem(dungeonEndKey(first.runId), '1');
  const reloaded = capture(account);
  await reloaded.flushRetirements();
  await reloaded.flushRetirements();
  expect(calls).toEqual([[playerId, first.runId, 'abandoned']]);
  expect(journal(first.runId)).toMatchObject({ retired: 'abandoned', retirementAcknowledged: true, chunks: [] });
  expect(storage.getItem(unrelated)).toBe(damaged);
});

test('keeps recording through token expiry and uploads only after the original player signs back in', async () => {
  const { playerId, first, capture, journal } = setupOutbox();
  const start = freshDungeon(first.runId, first.seed, rankedDungeonV1.encounterPolicy, true);
  const rankedDungeonFinish = async (owner: string, runId: string): Promise<RankedFinishReceipt> => {
    expect(owner).toBe(playerId);
    uploads++;
    return { runId, status: 'verified' };
  };
  const account = {
    rankedOwner: playerId as string | undefined, expiredRankedOwner: undefined as string | undefined,
    rankedNamespace: 'fixture', canConnect: true, async retireRankedDungeon() {}, rankedDungeonFinish,
  };
  let uploads = 0;
  const playing = capture(account);
  expect(playing.begin(first, start)).toBe(true);
  playing.attach(start);

  account.expiredRankedOwner = playerId;
  account.rankedOwner = undefined;
  account.canConnect = false;
  playing.accountChanged();
  expect(playing.isActive).toBe(true);

  const floor = start.floors[0];
  const map = floorMap(floor.descriptor);
  const destination = neighbors(floor.position, map.width, map.height).find(index => !!map.cells[index])!;
  const moved = stepDungeon(start, { id: start.id, revision: start.revision, depth: 1, destination });
  if (!moved.ok) throw new Error(moved.reason);
  playing.record({ type: 'walk', destination });
  expect(playing.save(moved.state, () => true)).toBe('saved');
  expect(journal(first.runId).head.through).toBe(1);

  const reloaded = capture(account);
  reloaded.attach(moved.state);
  expect(reloaded.isActive).toBe(true);
  expect(reloaded.save({ ...moved.state, phase: 'defeat' }, () => true)).toBe('saved');
  expect(journal(first.runId).finish.status).toBe('pending');
  expect(reloaded.status).toBe('');
  expect(reloaded.finishStatuses()).toEqual([]);
  await reloaded.flushFinishes();
  expect(uploads).toBe(0);

  account.expiredRankedOwner = undefined;
  account.canConnect = true;
  account.rankedOwner = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await reloaded.flushFinishes();
  expect(uploads).toBe(0);
  account.rankedOwner = playerId;
  await reloaded.flushFinishes();
  expect(uploads).toBe(1);
  expect(reloaded.finishStatuses()[0].finish.status).toBe('verified');
});

test('retains frozen evidence through a failed primary write and retries only with the same account', async () => {
  const { playerId, first, capture, journal } = setupOutbox();
  const start = freshDungeon(first.runId, first.seed, rankedDungeonV1.encounterPolicy, true);
  const terminal = { ...start, phase: 'defeat' } as const;
  let mode: 'expired' | 'held' | 'verified' = 'expired';
  let finishRequest: ((receipt: RankedFinishReceipt) => void) | undefined;
  const uploads: { owner: string; replay?: string }[] = [];
  const account = {
    rankedOwner: playerId, rankedNamespace: 'fixture', canConnect: false, async retireRankedDungeon() {},
    async rankedDungeonFinish(owner: string, runId: string, replay?: string): Promise<RankedFinishReceipt> {
      uploads.push({ owner, replay });
      if (mode === 'expired') throw new AccountError('sessionEnded');
      if (mode === 'held') return new Promise(resolve => { finishRequest = resolve; });
      return { runId, status: 'verified' };
    },
  };
  const playing = capture(account);
  expect(playing.begin(first, start)).toBe(true);
  playing.attach(start);
  expect(playing.save(terminal, () => { throw Error('stale tab must never write'); }, () => false)).toBe('captureFailed');
  expect(journal(first.runId).finish).toBeUndefined();
  expect(playing.save(terminal, () => {
    expect(journal(first.runId).finish.status).toBe('pending');
    return false;
  }, () => true)).toBe('saveFailed');
  const frozen = journal(first.runId).finish;
  expect(playing.retire(start, 'replaced')).toBe(true);
  expect(journal(first.runId).finish).toEqual(frozen);

  const restarted = capture(account);
  account.canConnect = true;
  await restarted.flushFinishes();
  expect(journal(first.runId).finish).toEqual(frozen);
  mode = 'held';
  const pending = restarted.flushFinishes();
  expect(uploads).toEqual([{ owner: playerId, replay: frozen.replay }, { owner: playerId, replay: frozen.replay }]);
  account.rankedOwner = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  expect(restarted.finishStatuses()).toEqual([]);
  finishRequest!({ runId: first.runId, status: 'verified' });
  await pending;
  await restarted.flushFinishes();
  expect(journal(first.runId).finish).toEqual(frozen);
  account.rankedOwner = playerId;
  mode = 'verified';
  await restarted.flushFinishes();
  expect(uploads.at(-1)).toEqual({ owner: playerId, replay: frozen.replay });
  expect(journal(first.runId).finish).toEqual({ status: 'verified', at: frozen.at });
});

test('replacement retires distinct saved and live ranked dungeons without freezing either', async () => {
  const { playerId, first, admission, capture, journal, storage } = setupOutbox();
  const second = admission('dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee', 65);
  const account = {
    rankedOwner: playerId, rankedNamespace: 'fixture', canConnect: false, async retireRankedDungeon() { throw Error('offline'); },
    async rankedDungeonFinish() { throw Error('no terminal replay expected'); },
  };
  const ranked = capture(account);
  const live = freshDungeon(first.runId, first.seed, rankedDungeonV1.encounterPolicy, true);
  const saved = freshDungeon(second.runId, second.seed, rankedDungeonV1.encounterPolicy, true);
  const dungeon = createDungeonStorage(() => storage);
  expect(ranked.begin(first, live)).toBe(true);
  expect(ranked.begin(second, saved)).toBe(true);
  expect(dungeon.save(saved).ok).toBe(true);
  const session = new DungeonSession(live, dungeon, null, () => 0, undefined, ranked);
  session.playUnsaved();
  expect(await session.replace(session.inspect(), 'replacement', 66)).toBe(true);
  for (const attempt of [first, second]) {
    expect(journal(attempt.runId)).toMatchObject({ retired: 'replaced', chunks: [] });
    expect(journal(attempt.runId).finish).toBeUndefined();
  }
});

test('defeat recovery requires the same replay journal and terminal state', () => {
  const { playerId, first, capture, storage } = setupOutbox();
  const account = { rankedOwner: playerId, rankedNamespace: 'fixture', canConnect: false, async retireRankedDungeon() {},
    async rankedDungeonFinish() { throw Error('offline'); } };
  const start = freshDungeon(first.runId, first.seed, rankedDungeonV1.encounterPolicy, true);
  const terminal = { ...start, phase: 'defeat', revision: start.revision + 1 } as const;
  const playing = capture(account);
  expect(playing.begin(first, start)).toBe(true);
  playing.attach(start);
  const evidence = playing.defeatEvidence(terminal);
  expect(evidence).toBeDefined();

  const recovered = capture(account);
  recovered.attach(start);
  expect(recovered.restoreDefeatEvidence({ ...terminal, revision: terminal.revision + 1 }, evidence)).toBe(false);
  const key = `fixture:ranked:v1:${playerId}:${first.runId}`;
  const original = storage.getItem(key)!;
  storage.setItem(key, original + '\n');
  recovered.attach(start);
  expect(recovered.restoreDefeatEvidence(terminal, evidence)).toBe(false);
  expect(storage.getItem(key)).toBe(original + '\n');
});

function rankedFixture() {
  const calls: unknown[] = [];
  const account = {
    rankedOwner: admission.playerId, rankedNamespace: 'fixture', canConnect: false,
    async rankedDungeonFinish() { throw Error('offline'); },
    async retireRankedDungeon(...args: unknown[]) { calls.push(args); },
  };
  const entries: Record<string, string> = {};
  const storage = Object.create({
    getItem(key: string) { return entries[key] ?? null; },
    setItem(key: string, value: string) { entries[key] = value; Object.defineProperty(this, key, { value, configurable: true, enumerable: true }); },
    removeItem(key: string) { delete entries[key]; Reflect.deleteProperty(this, key); },
  }) as Storage;
  const capture = () => new RankedDungeonCapture(account, () => storage);
  const saves = createDungeonStorage(() => storage);
  const start = freshDungeon(admission.runId, admission.seed, rankedDungeonV1.encounterPolicy, true);
  return { account, calls, capture, saves, start };
}

test('retries a staged replacement only once its primary save has been published', async () => {
  const { calls, capture, saves, start } = rankedFixture();
  const replacing = capture();
  expect(replacing.begin(admission, start)).toBe(true);
  expect(saves.save(start).ok).toBe(true);
  const next = freshDungeon('replacement', 42);
  expect(replacing.stageReplacement(start, next.id)).toBe(true);
  await capture().flushRetirements();
  expect(calls).toEqual([]);

  expect(saves.replace(saves.inspect(), next).ok).toBe(true);
  await capture().flushRetirements();
  await capture().flushRetirements();
  expect(calls).toEqual([[admission.playerId, start.id, 'replaced']]);
});

test('saves locally when the ranked reload budget is exceeded', async () => {
  const { calls, capture, start } = rankedFixture();
  const ranked = capture();
  expect(ranked.begin(admission, start)).toBe(true);
  ranked.attach(start);
  for (let atCommand = 1; atCommand <= rankedReloadLimit; atCommand++) ranked.record({ type: 'reload', atCommand });
  expect(ranked.save(start, () => true)).toBe('saved');
  expect(ranked.isActive).toBe(true);
  ranked.record({ type: 'reload', atCommand: rankedReloadLimit + 1 });
  let localSaved = false;
  expect(ranked.save(start, () => (localSaved = true))).toBe('saved');
  expect(localSaved).toBe(true);
  expect(ranked.isActive).toBe(false);
  expect(ranked.status).toMatch(/reload limit/);
  await ranked.flushRetirements();
  expect(calls).toEqual([[admission.playerId, start.id, 'abandoned']]);
});


test('refusing a stale replacement preserves the primary writer’s journal and save token', () => {
  const { capture, saves, start } = rankedFixture();
  const stale = capture(), winner = capture();
  expect(stale.begin(admission, start)).toBe(true);
  expect(saves.save(start).ok).toBe(true);
  stale.attach(start);
  winner.attach(start);
  const reviewed = saves.inspect();
  const floor = start.floors[0];
  const map = floorMap(floor.descriptor);
  const directions = neighbors(floor.position, map.width, map.height).filter(index => !!map.cells[index]);
  const step = (destination: number) => {
    const next = stepDungeon(start, { id: start.id, revision: 0, depth: 1, destination });
    if (!next.ok) throw Error(next.reason);
    return next.state;
  };
  const successful = step(directions[0]);
  winner.record({ type: 'walk', destination: directions[0] });
  expect(winner.save(successful, () => saves.save(successful, reviewed.primary.text).ok)).toBe('saved');

  const replacement = freshDungeon('replacement', 42);
  const stage = () => stale.stageReplacement(start, replacement.id);
  expect(saves.replace(reviewed, replacement, stage)).toEqual({ ok: false, reason: 'changed' });
  // Even direct staging must not advance the stale writer’s compare-and-swap token.
  expect(stage()).toBe(true);
  stale.record({ type: 'walk', destination: directions[1] });
  let staleReachedPrimary = false;
  expect(stale.save(step(directions[1]), () => { staleReachedPrimary = true; return false; })).toBe('captureFailed');
  expect(staleReachedPrimary).toBe(false);
  expect(winner.save(successful, () => true)).toBe('saved');
  expect(capture().attach(successful)).toBeTruthy();
});

test.each(['replace', 'remove', 'save'] as const)('keeps a replacement receipt when a different player uses %s', async operation => {
  const { account, calls, capture, saves, start } = rankedFixture();
  const original = capture();
  expect(original.begin(admission, start)).toBe(true);
  expect(saves.save(start).ok).toBe(true);
  const replacement = freshDungeon('replacement', 42);
  expect(saves.replace(saves.inspect(), replacement, () => original.stageReplacement(start, replacement.id)).ok).toBe(true);

  account.rankedOwner = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await capture().flushRetirements();
  const reviewed = saves.inspect();
  const next = freshDungeon('replacement-two', 43);
  const mutate = {
    replace: () => saves.replace(reviewed, next),
    remove: () => saves.remove('primary', reviewed.primary.text),
    save: () => saves.save(next, reviewed.primary.text),
  };
  expect(mutate[operation]().ok).toBe(true);
  expect(calls).toEqual([]);

  account.rankedOwner = admission.playerId;
  await capture().flushRetirements();
  await capture().flushRetirements();
  expect(calls).toEqual([[admission.playerId, start.id, 'replaced']]);
});

test('keeps floor 32 ranked and continues locally on entry to floor 33', async () => {
  const { calls, capture, start } = rankedFixture();
  const ranked = capture();
  expect(ranked.begin(admission, start)).toBe(true);
  ranked.attach(start);
  const withinLimit = { ...start, depth: rankedFloorLimit, floors: Array(rankedFloorLimit).fill(start.floors[0]) };
  expect(ranked.save(withinLimit, () => true)).toBe('saved');
  expect(ranked.isActive).toBe(true);
  const beyondLimit = { ...withinLimit, depth: rankedFloorLimit + 1, floors: [...withinLimit.floors, start.floors[0]] };
  expect(ranked.save(beyondLimit, () => false)).toBe('saveFailed');
  expect(ranked.isActive).toBe(true);
  await ranked.flushRetirements();
  expect(calls).toEqual([]);
  expect(ranked.save(beyondLimit, () => true)).toBe('saved');
  expect(ranked.isActive).toBe(false);
  expect(ranked.status).toContain('floor limit');
  await ranked.flushRetirements();
  expect(calls).toEqual([[admission.playerId, start.id, 'abandoned']]);
});

test('a hung retirement upload does not block opening the first encounter', async () => {
  const { account, capture, saves, start } = rankedFixture();
  let release!: () => void;
  account.canConnect = true;
  account.retireRankedDungeon = () => new Promise<void>(resolve => { release = resolve; });
  const ranked = capture();
  expect(ranked.begin(admission, start)).toBe(true);
  ranked.attach(start);
  expect(ranked.retire(start, 'abandoned')).toBe(true);

  const ready = atEncounter(freshDungeon('encounter-during-flush', 13, rankedDungeonV1.encounterPolicy, true));
  expect(saves.save(ready).ok).toBe(true);
  const session = new DungeonSession(ready, saves);
  assert(session.continue(session.inspect()));
  await expect(session.startEncounter()).resolves.not.toBeNull();
  expect(session.snapshot.phase).toBe('battle');
  session.dispose();
  await vi.waitFor(() => expect(release).toEqual(expect.any(Function)));
  release();
  await ranked.flushRetirements();
});

test('retirement flush skips a held primary lock instead of blocking later writes', async () => {
  const writer = DUNGEON_KEYS.primary + ':writer';
  let held = true;
  vi.stubGlobal('navigator', {
    locks: {
      request(
        name: string,
        optionsOrCallback: { ifAvailable?: boolean } | ((lock: object | null) => unknown),
        maybeCallback?: (lock: object | null) => unknown,
      ) {
        const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback;
        const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback!;
        if (name === writer) return Promise.resolve(callback({}));
        if (options.ifAvailable) return Promise.resolve(callback(held ? null : {}));
        return new Promise(() => { /* A held primary must not stall bookkeeping. */ });
      },
    },
  });
  try {
    const { calls, capture, start } = rankedFixture();
    const ranked = capture();
    expect(ranked.begin(admission, start)).toBe(true);
    ranked.attach(start);
    expect(ranked.retire(start, 'abandoned')).toBe(true);
    await expect(ranked.flushRetirements()).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    let settled = false;
    serializeBrowserDungeonWrite(() => { settled = true; }, () => { settled = true; }, { waitForPrimary: false });
    await vi.waitFor(() => expect(settled).toBe(true));
    held = false;
    await vi.waitFor(() => expect(calls).toEqual([[admission.playerId, start.id, 'abandoned']]));
    await ranked.flushRetirements();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('a retirement flush settles on a storage error inside the writer lock and retries once storage recovers', async () => {
  vi.stubGlobal('navigator', { locks: { request(_name: string, ...args: unknown[]) {
    return Promise.resolve((args.at(-1) as (lock: object) => unknown)({}));
  } } });
  try {
    const { account, calls, start } = rankedFixture();
    let broken = false;
    const entries: Record<string, string> = {};
    const storage = Object.create({
      getItem(key: string) { if (broken) throw Error('storage failed'); return entries[key] ?? null; },
      setItem(key: string, value: string) { if (broken) throw Error('storage failed'); entries[key] = value; Object.defineProperty(this, key, { value, configurable: true, enumerable: true }); },
      removeItem(key: string) { delete entries[key]; Reflect.deleteProperty(this, key); },
    }) as Storage;
    const ranked = new RankedDungeonCapture(account, () => storage);
    expect(ranked.begin(admission, start)).toBe(true);
    ranked.attach(start);
    expect(ranked.retire(start, 'abandoned')).toBe(true);
    broken = true;
    await expect(ranked.flushRetirements()).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    broken = false;
    await vi.waitFor(() => expect(calls).toEqual([[admission.playerId, start.id, 'abandoned']]));
    await ranked.flushRetirements();
  } finally {
    vi.unstubAllGlobals();
  }
});

function issuedFixture(moves = 0, xp = 0, damage = 0) {
  const { first, playerId, storage, journal, capture } = setupOutbox();
  const account = { rankedOwner: playerId as string | undefined, expiredRankedOwner: playerId, rankedNamespace: 'fixture',
    canConnect: true, async retireRankedDungeon() {}, rankedDungeonFinish: vi.fn() };
  const { featVersion, ...pins } = rankedDungeonFeatsL10;
  const attempt = { ...first, rulesetId: pins.id, ruleset: { ...pins, opensAt: 0, closesAt: 2, finishBy: 10 } };
  const fresh = freshDungeon(first.runId, first.seed, pins.encounterPolicy, true);
  const start = { ...fresh, party: fresh.party.map(hero => {
    if (hero.heroId !== 'fighter') return hero;
    const earned = awardHero(hero, xp, dungeonContent.catalog);
    return { ...earned, hp: earned.hp - damage };
  }) };
  const saves = createDungeonStorage(() => storage);
  assert(saves.save(start).ok);
  const key = `fixture:ranked:v1:${playerId}:${start.id}`;
  // Use the capture's digest format, then substitute a synthetic issued record.
  const seed = capture(account);
  expect(seed.begin(attempt, start)).toBe(false);
  assert(seed.begin({ ...first, rulesetId: rankedDungeonV2.id, ruleset: { ...first.ruleset, ...rankedDungeonV2 } }, start));
  let saved: typeof fresh = start;
  if (moves > 0) {
    seed.attach(start);
    assert(seed.isActive);
    for (let i = 0; i < moves; i++) {
      const floor = saved.floors[saved.depth - 1], map = floorMap(floor.descriptor);
      const move = neighbors(floor.position, map.width, map.height)
        .filter(destination => !!map.cells[destination])
        .map(destination => ({ destination, next: stepDungeon(saved, {
          id: saved.id, depth: saved.depth, revision: saved.revision, destination,
        }) }))
        .find(({ next }) => next.ok && next.state.phase === 'ready');
      assert(move && move.next.ok);
      const next = move.next.state;
      seed.record({ type: 'walk', destination: move.destination });
      expect(seed.save(next, () => saves.save(next, saves.lastSavedText()).ok)).toBe('saved');
      saved = next;
    }
  }
  const original = { ...journal(start.id), admission: attempt };
  const put = (patch: object) => storage.setItem(key, JSON.stringify({ ...original, ...patch }));
  put({});
  function resume(enabled = true, lock: typeof serializeBrowserDungeonWrite = run => { void run(); }) {
    const ranked = capture(account);
    if (enabled) ranked.admitIssuedFeatsTestOnly(issuedRankedDungeonFeats);
    const session = new DungeonSession(start, createDungeonStorage(() => storage), null, () => 0, lock, ranked);
    assert(session.continue(session.inspect()));
    return { session, ranked };
  }
  return { resume, account, storage, put, attempt, featVersion, start, saved, original };
}

test('Continue resolves only the current owner’s issued policy after enrollment closes', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2);
  try {
    const { resume, account, storage, put } = issuedFixture();
    expect(resume(false).session.issuedFeatPolicy).toBeNull();
    const { session, ranked } = resume();
    const ledger = { ...freshClassFeatLedger('fighter'), xp: 4200 };
    expect(session.issuedFeatPolicy?.offers(ledger)?.pending).toBe(5);
    expect(resume().session.issuedFeatPolicy?.offers(ledger)?.pending).toBe(5);
    expect(ranked.isActive).toBe(false);
    clock.mockReturnValue(10);
    expect(session.issuedFeatPolicy).toBeNull();
    expect(resume().session.issuedFeatPolicy).toBeNull();
    clock.mockReturnValue(9);
    account.rankedOwner = undefined;
    ranked.accountChanged();
    expect(session.issuedFeatPolicy).toBeNull();
    expect(resume().session.issuedFeatPolicy).toBeNull();
    account.rankedOwner = 'other';
    expect(resume().session.issuedFeatPolicy).toBeNull();
    account.rankedOwner = admission.playerId;
    expect(session.issuedFeatPolicy).toBeNull();
    const live = resume().session;
    assert(live.issuedFeatPolicy);
    put({ finish: { status: 'pending', at: 2 } });
    expect(live.issuedFeatPolicy).toBeNull();
    expect(resume().session.issuedFeatPolicy).toBeNull();
    await ranked.flushFinishes();
    expect(account.rankedDungeonFinish).not.toHaveBeenCalled();
    put({});
    const stale = resume().session;
    storage.setItem(DUNGEON_KEYS.primary, 'changed');
    expect(stale.issuedFeatPolicy).toBeNull();
  } finally { clock.mockRestore(); }
});

test('issued feat continuation rejects divergent or closed journals and mismatched pins', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5);
  try {
    const { resume, put, attempt, featVersion, start, original } = issuedFixture();
    const { playerId, ruleset } = attempt;
    expect(issuedRankedDungeonFeats(attempt, playerId, 0)).toBeNull();
    expect(issuedRankedDungeonFeats(attempt, 'other', 5)).toBeNull();
    expect(issuedRankedDungeonFeats({ ...attempt, ruleset: { ...ruleset, featVersion } }, playerId, 5)).toBeTruthy();
    for (const key of Object.keys(ruleset))
      expect(issuedRankedDungeonFeats({ ...attempt, ruleset: { ...ruleset, [key]: 'changed' } }, playerId, 5)).toBeNull();
    for (const patch of [{ chunks: null }, { head: { ...original.head, through: 1 } },
      { retired: 'abandoned' }, { replacement: 'next' }, { head: { ...original.head, digest: 'stale' } },
      ...[{ seed: 65 }, { playerId: 'other' }, { runId: playerId }, { status: 'finished' }, { createdAt: 2 },
        { rulesetId: rankedDungeonV1.id }, { ruleset: { ...ruleset, featVersion: 'changed' } }]
        .map(change => ({ admission: { ...attempt, ...change } }))]) {
      put(patch);
      expect(resume().session.issuedFeatPolicy).toBeNull();
    }
    put({});
    const { ranked } = resume();
    expect(ranked.issuedFeatPolicy({ ...start, revision: 1 })).toBeNull();
    ranked.attach(start, true);
    expect(ranked.issuedFeatPolicy(start)).toBeNull();
  } finally { clock.mockRestore(); }
});

test('Continue resolves an issued policy against a progressed, contiguous replay cursor', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5);
  try {
    const { resume, put, saved, original, storage, attempt } = issuedFixture(2);
    expect(saved.revision).toBe(2);
    expect(original.head.through).toBe(2);
    expect(original.chunks).toHaveLength(1);
    const [chunk] = original.chunks;
    expect(chunk.inputs).toHaveLength(2);
    expect(chunk.inputs.every((input: { type: string }) => input.type === 'walk')).toBe(true);

    const ledger = { ...freshClassFeatLedger('fighter'), xp: 4200 };
    const key = `fixture:ranked:v1:${attempt.playerId}:${saved.id}`;
    const expectResume = () => {
      const before = storage.getItem(key);
      const primary = storage.getItem(DUNGEON_KEYS.primary);
      const { session, ranked } = resume();
      expect(session.snapshot.revision).toBe(saved.revision);
      expect(session.issuedFeatPolicy?.offers(ledger)?.pending).toBe(5);
      expect(ranked.isActive).toBe(false);
      expect(storage.getItem(key)).toBe(before);
      expect(storage.getItem(DUNGEON_KEYS.primary)).toBe(primary);
      session.dispose();
    };
    // First exercise the actual persisted capture; then split its two inputs
    // into contiguous chunks to exercise the cursor across a chunk boundary.
    expectResume();
    const first = { ...chunk, inputs: chunk.inputs.slice(0, 1) };
    const second = { ...chunk, from: 1, inputs: chunk.inputs.slice(1) };
    put({ chunks: [first, second] });
    expectResume();
    expectResume();

    for (const chunks of [
      [first, { ...second, from: 2 }],
      [first, { ...second, from: 0 }],
      [first, { ...second, runId: attempt.playerId }],
      [first, { ...second, inputs: [] }],
      [second, first],
    ]) {
      put({ chunks });
      expect(resume().session.issuedFeatPolicy).toBeNull();
    }
    put({ chunks: [first, second], head: { ...original.head, through: 1 } });
    expect(resume().session.issuedFeatPolicy).toBeNull();
    put({ chunks: [first, second] });
    expectResume();
  } finally { clock.mockRestore(); }
});

const secondWind = 'class-feat:fighter:second-wind';
test('one issued Fighter choice commits only the revision and survives a new Continue handle', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5);
  try {
    const { resume, storage, saved, account, original } = issuedFixture(2, 60);
    const old = storage.getItem(DUNGEON_KEYS.primary);
    const { session } = resume();
    const other = resume().session;
    expect(session.issuedFeatReview?.offer?.earnedTier).toBe(2);
    const pick = (handle: DungeonSession) => handle.confirmIssuedFeat(saved.id, saved.revision, secondWind);
    expect(await pick(session)).toBe('saved');
    const committed = storage.getItem(DUNGEON_KEYS.primary);
    expect(committed).not.toBe(old);
    expect(await pick(session)).toBe('stale');
    expect(await pick(other)).toBe('stale');
    expect(other.issuedFeatReview).toBeNull();
    const slots = other.inspect();
    expect(slots.backup.text).toBe(old);
    expect(other.continue(slots, 'backup')).toBe(true);
    expect(other.snapshot).toEqual(saved);
    expect(other.issuedFeatReview).toBeNull();
    session.dispose();
    const { session: reopened, ranked } = resume();
    expect(reopened.snapshot).toEqual({ ...saved, revision: saved.revision + 1 });
    expect(reopened.issuedFeatReview).toEqual({ offer: null, pick: { earnedTier: 2, candidateId: secondWind } });
    expect(await reopened.confirmIssuedFeat(saved.id, saved.revision + 1, secondWind)).toBe('stale');
    expect(storage.getItem(DUNGEON_KEYS.primary)).toBe(committed);
    const journal = JSON.parse(storage.getItem(`fixture:ranked:v1:${account.rankedOwner}:${saved.id}`)!);
    expect(journal).toEqual({ ...original, localFeat: { revision: 3, candidateId: secondWind, digest: expect.any(String) } });
    expect(ranked.isActive).toBe(false);
    expect(account.rankedDungeonFinish).not.toHaveBeenCalled();
  } finally { clock.mockRestore(); }
});

test('backup recovery preserves the spent entitlement across fresh Continue handles', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5);
  try {
    const { resume, saved, storage, account } = issuedFixture(2, 60);
    const { session } = resume();
    expect(await session.confirmIssuedFeat(saved.id, saved.revision, secondWind)).toBe('saved');
    const key = `fixture:ranked:v1:${account.rankedOwner}:${saved.id}`;
    const committed = storage.getItem(key);
    const restoreBackup = async (handle: DungeonSession) => {
      expect(handle.continue(handle.inspect(), 'backup')).toBe(true);
      expect(await handle.save()).toBe(true);
      handle.dispose();
      return resume().session;
    };
    const older = await restoreBackup(session);
    expect(older.snapshot).toEqual(saved);
    expect(older.issuedFeatPolicy).toBeNull();
    expect(older.issuedFeatReview).toBeNull();
    const primary = storage.getItem(DUNGEON_KEYS.primary);
    const backup = storage.getItem(DUNGEON_KEYS.backup);
    expect(await older.confirmIssuedFeat(saved.id, saved.revision, 'class-feat:fighter:taunt')).toBe('stale');
    expect(storage.getItem(DUNGEON_KEYS.primary)).toBe(primary);
    expect(storage.getItem(DUNGEON_KEYS.backup)).toBe(backup);
    expect(storage.getItem(key)).toBe(committed);

    const restored = await restoreBackup(older);
    expect(restored.snapshot).toEqual({ ...saved, revision: saved.revision + 1 });
    expect(restored.issuedFeatReview).toEqual({ offer: null, pick: { earnedTier: 2, candidateId: secondWind } });
    expect(storage.getItem(key)).toBe(committed);
  } finally { clock.mockRestore(); }
});

test('an uncommitted stage leaves the original primary and entitlement intact', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5);
  try {
    const { resume, storage, saved } = issuedFixture(2, 60);
    const { session } = resume();
    const write = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === DUNGEON_KEYS.primary) throw Error('unavailable');
      write(key, value);
    };
    expect(await session.confirmIssuedFeat(saved.id, saved.revision, secondWind)).toBe('uncertain');
    storage.setItem = write;
    const retry = resume().session;
    expect(retry.snapshot).toEqual(saved);
    expect(retry.issuedFeatReview?.offer?.earnedTier).toBe(2);
    expect(await retry.confirmIssuedFeat(saved.id, saved.revision, secondWind)).toBe('saved');
    expect(resume().session.issuedFeatReview?.pick?.candidateId).toBe(secondWind);
  } finally { clock.mockRestore(); }
});

test.each([false, true])('uncertain storage keeps the choice closed when primary landed = %s', async landed => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5);
  try {
    const { resume, storage, saved } = issuedFixture(2, 60);
    const { session } = resume();
    const write = storage.setItem;
    let offline = false;
    storage.setItem = (key, value) => {
      if (offline) throw Error('unavailable');
      if (key !== DUNGEON_KEYS.primary) return write(key, value);
      if (landed) write(key, value);
      offline = true;
      throw Error('unavailable');
    };
    expect(await session.confirmIssuedFeat(saved.id, saved.revision, secondWind)).toBe('uncertain');
    storage.setItem = write;
    expect(session.issuedFeatReview).toBeNull();
    const reopened = resume().session;
    expect(reopened.snapshot).toEqual({ ...saved, revision: saved.revision + Number(landed) });
    expect(reopened.issuedFeatReview).toEqual(landed ? { offer: null, pick: { earnedTier: 2, candidateId: secondWind } } : null);
  } finally { clock.mockRestore(); }
});

test.each(['owner', 'deadline'] as const)('rechecks %s inside the Dungeon lock', async change => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5);
  try {
    expect(issuedFixture(2).resume().session.issuedFeatReview).toBeNull();
    const { resume, account, saved, storage } = issuedFixture(2, 60);
    let release!: () => void;
    const { session } = resume(true, run => { release = run; });
    const old = storage.getItem(DUNGEON_KEYS.primary);
    const pending = session.confirmIssuedFeat(saved.id, saved.revision, secondWind);
    if (change === 'owner') account.rankedOwner = undefined;
    else clock.mockReturnValue(10);
    release();
    expect(await pending).toBe('stale');
    expect(storage.getItem(DUNGEON_KEYS.primary)).toBe(old);
  } finally { clock.mockRestore(); }
});

test('issued Second Wind heals after fresh Continue and ranked combat replay regenerates the same state', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5);
  try {
    const { resume, saved, storage, account } = issuedFixture(0, 60, 12);
    const { session } = resume();
    expect(saved.party.find(h => h.heroId === 'fighter')?.learned).toContain('ability:second_wind');
    expect(reachIssuedFighterTurn(session)).toBeNull();
    expect(await session.confirmIssuedFeat(saved.id, saved.revision, secondWind)).toBe('saved');
    session.dispose();
    const primary = storage.getItem(DUNGEON_KEYS.primary);
    const reopened = resume().session;
    const turn = reachIssuedFighterTurn(reopened);
    assert(turn);
    const { combat, command } = turn;
    const before = combat.active.hp;
    expect(combat.act(command)).toBe(true);
    expect(combat.active.hp).toBeGreaterThan(before);
    expect(combat.active.secondWindUsed).toBe(true);
    expect(combat.replay()).toEqual(combat.state);
    const pending = reachIssuedFighterTurn(reopened);
    assert(pending);
    clock.mockReturnValue(10);
    expect(pending.combat.act(pending.command)).toBe(false);
    expect(reachIssuedFighterTurn(reopened)).toBeNull();
    expect(storage.getItem(DUNGEON_KEYS.primary)).toBe(primary);
    expect(account.rankedDungeonFinish).not.toHaveBeenCalled();
  } finally { clock.mockRestore(); }
});

test('a persisted Taunt pick cannot authorize the Second Wind encounter at the same XP', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(5);
  try {
    const { resume, saved } = issuedFixture(0, 60, 12);
    const { session } = resume();
    expect(await session.confirmIssuedFeat(saved.id, saved.revision, 'class-feat:fighter:taunt')).toBe('saved');
    session.dispose();
    expect(reachIssuedFighterTurn(resume().session)).toBeNull();
  } finally { clock.mockRestore(); }
});
