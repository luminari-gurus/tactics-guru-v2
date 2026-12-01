import { expect, test } from 'vitest';
import { AccountError } from '../../src/accounts/playerAccount';
import { DungeonSession } from '../../src/app/DungeonSession';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
import type { RankedFinishReceipt } from '../../src/domain/rankedDungeonFinish';
import { freshDungeon, floorMap, stepDungeon } from '../../src/domain/dungeon';
import { neighbors } from '../../src/domain/exploration';
import type { RankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions';
import { RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';

test('recovers an interrupted save without creating a ranked fork or mixing accounts', () => {
  const admission: RankedDungeonAdmission = {
    runId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    playerId: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    seed: 64, status: 'open', createdAt: 1, rulesetId: rankedDungeonV1.id,
    ruleset: { ...rankedDungeonV1, opensAt: 0, closesAt: 2, finishBy: 3 },
  };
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
