import { expect, test } from 'vitest';
import { freshDungeon, floorMap, stepDungeon } from '../../src/domain/dungeon';
import { neighbors } from '../../src/domain/exploration';
import { rankedReloadLimit, type RankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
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
  const account = { rankedOwner: admission.playerId, rankedNamespace: 'fixture', async retireRankedDungeon() {} };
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


function rankedFixture() {
  const calls: unknown[] = [];
  const account = {
    rankedOwner: admission.playerId, rankedNamespace: 'fixture',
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
  return { calls, capture, saves, start };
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
