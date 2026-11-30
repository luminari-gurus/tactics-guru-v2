import { expect, test } from 'vitest';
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
