import { assert, expect, it, vi } from 'vitest';
import { playerFeatPins as pins } from '../../src/domain/rankedDungeonProductionFeats';
import { replayProductionFeats } from '../../src/domain/rankedProductionFeatReplay';
import { productionLedgers, stepProductionWorld } from '../../src/domain/rankedProductionSave';
import { RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';
import { decodeDungeon, encodeDungeonWithState } from '../../src/persistence/playableDungeonSave';
import { record, route, window } from '../helpers/rankedEarned';

// Exercise the real stair transition with one cleared floor instead of 32.
vi.mock(import('../../src/domain/rankedDungeonAdmission'), async original => {
  const admission = await original();
  expect(admission.rankedFloorLimit).toBe(32);
  return { ...admission, rankedFloorLimit: 1 as typeof admission.rankedFloorLimit };
});

it('retires capture on crossing the ranked ceiling, then reopens and moves locally with the same feats', () => {
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const issued = { ...window, runId, rulesetId: pins.id };
  const replay = (inputs: unknown[]) => {
    const base = JSON.parse(record(inputs).replaceAll(window.runId, runId));
    return replayProductionFeats(JSON.stringify({ ...base, rulesetId: pins.id, versions: {
      ...base.versions, mechanics: pins.mechanicsVersion, progression: pins.progressionVersion } }), issued, 3);
  };
  const stairs = route[17], nextPath = route[18];
  assert('cells' in stairs && stairs.cells && 'cells' in nextPath && nextPath.cells);
  const before = replay([...route.slice(0, 17), { type: 'walk', cells: stairs.cells.slice(0, -1) }]);
  assert(before);
  expect(before.dungeon.depth).toBe(1);
  expect(before.party.every(hero => hero.picks.length === 1)).toBe(true);
  expect(replay(route.slice(0, 18))).toBeNull();

  const entries = new Map<string, string>();
  const storage = { getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value) };
  const capture = new RankedDungeonCapture({ rankedOwner: 'owner', rankedNamespace: 'test', canConnect: false,
    async retireRankedDungeon() {}, async rankedDungeonFinish() { throw Error('offline'); } }, () => storage as unknown as Storage);
  expect(capture.begin({ ...issued, playerId: 'owner', status: 'open', ruleset: { ...pins, ...window } }, before.dungeon)).toBe(true);
  capture.attach(before.dungeon);
  expect(capture.isActive).toBe(true);
  const destination = stairs.cells.at(-1)!;
  const arrival = stepProductionWorld(before.dungeon, before.party, destination, pins);
  assert(arrival.ok);
  expect(arrival.state.depth).toBe(2);
  capture.record({ type: 'walk', destination });
  let saved = '';
  expect(capture.save(arrival.state, () => {
    const result = encodeDungeonWithState(arrival.state);
    if (result.ok) saved = result.text;
    return result.ok;
  })).toBe('saved');
  expect(capture.isActive).toBe(false);
  expect(capture.status).toContain('floor limit');
  const reopened = decodeDungeon(saved);
  assert(reopened.ok);
  capture.attach(reopened.state);
  expect(capture.isActive).toBe(false);
  const party = productionLedgers(reopened.state);
  expect(party).toEqual(before.party);
  const moved = stepProductionWorld(reopened.state, party!, nextPath.cells[0], pins);
  assert(moved.ok);
  expect(encodeDungeonWithState(moved.state).ok).toBe(true);
});
