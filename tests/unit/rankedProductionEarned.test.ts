import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, beforeAll, expect, it, vi } from 'vitest';
import { qualifiedL10Offers } from '../../src/domain/classFeatL10Qualification';
import { currentFloor } from '../../src/domain/dungeon';
import { advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay';
import { decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { combat, finish, full, paused, pickup, record, route, window } from '../helpers/rankedEarned';

const { runId } = window;
const earnedPicks = [
  [{ earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' }, { earnedTier: 4, candidateId: 'class-feat:fighter:taunt' }],
  [{ earnedTier: 2, candidateId: 'class-feat:ranger:mark-target' }],
  [{ earnedTier: 2, candidateId: 'class-feat:mage:frost-snare' }],
];

// Pass only file contents across module loads. Share immutable bytes between assertions.
async function reopen(bytes: string) {
  const directory = mkdtempSync(join(tmpdir(), 'ranked-earned-'));
  try {
    const file = join(directory, 'checkpoint.json');
    writeFileSync(file, bytes);
    vi.resetModules();
    const engine = await import('../../src/domain/rankedProductionFeatReplay');
    return { engine, bytes: readFileSync(file, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

let active: string, settled: string;
beforeAll(() => {
  const bytes = advanceProductionCheckpoint(null, record([...route, combat(paused)]), window, 2);
  assert(bytes);
  active = bytes;
}, 5000);

beforeAll(async () => {
  const saved = await reopen(active);
  const result = saved.engine.advanceProductionCheckpoint(saved.bytes, record([combat(finish), pickup]), window, 3);
  assert(result);
  settled = result;
}, 5000);

it('enters the eleventh fight below 600 XP with ten wins and four earned picks', () => {
  const data = JSON.parse(active);
  const before = decodeProductionWorld(data.world);
  assert(before);
  expect(before.boundary).toBe('active');
  expect(data.inputIndex).toBe(route.length);
  expect(data.decisionIndex).toBe(paused.length);
  expect(data.battles.map((battle: { kind: string }) => battle.kind)).toEqual([
    'vault', 'elite', 'normal', 'boss', 'elite', 'boss', 'normal', 'elite', 'normal', 'boss',
  ]);
  expect(before.party.map(h => h.picks)).toEqual(earnedPicks);
  expect(before.state.party.map(h => [h.xp, h.level])).toEqual([[595, 4], [475, 4], [385, 4]]);
  expect(currentFloor(before.state).loot ?? []).toEqual([]);
});

it('matches the uninterrupted checkpoint byte for byte through victory and pickup', () => {
  expect(settled).toBe(advanceProductionCheckpoint(null, record(full), window, 3));
});

it('reopens one normal victory above the legacy cap with one collected reward', async () => {
  const saved = await reopen(settled);
  const result = saved.engine.openProductionCheckpoint(saved.bytes, window, 3);
  assert(result);
  const { party, progress: { battles, dungeon, reloads, inputIndex, decisionIndex } } = result;
  expect(result.replay.inputs).toEqual(full);
  expect([inputIndex, decisionIndex]).toEqual([full.length, 0]);
  expect(reloads).toHaveLength(2);
  expect(battles.slice(0, 10)).toEqual(JSON.parse(active).battles);
  expect(battles).toHaveLength(11);
  expect(battles[10]).toMatchObject({ depth: 4, kind: 'normal', outcome: 'playerWin', battlesWon: 11 });
  expect(dungeon.phase).toBe('ready');
  expect(dungeon.party.map(h => [h.xp, h.level, h.hp])).toEqual([[625, 5, 42], [475, 4, 0], [385, 4, 0]]);
  expect(party.map(h => h.xp)).toEqual([625, 475, 385]);
  expect(party.map(h => h.picks)).toEqual(earnedPicks);
  expect(party.map(h => qualifiedL10Offers(h).pending)).toEqual([0, 1, 1]);
  const id = `${runId}:floor:4:reward:0:loot`;
  expect(currentFloor(dungeon).loot).toEqual([
    { id, slot: 0, rewardIndex: 0, cell: 258, itemId: 'item:aiming_charm', quantity: 1, remaining: 0 },
  ]);
  expect(dungeon.ownership.equipment.filter(item => item.instanceId === id)).toEqual([
    { instanceId: id, itemId: 'item:aiming_charm' },
  ]);
});

it('refuses to settle the saved combat suffix and pickup a second time', () => {
  expect(advanceProductionCheckpoint(settled, record([combat(finish), pickup]), window, 3)).toBeNull();
});
