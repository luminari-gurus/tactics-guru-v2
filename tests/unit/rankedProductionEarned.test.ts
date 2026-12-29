import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, beforeAll, expect, it, vi } from 'vitest';
import { qualifiedL10Offers } from '../../src/domain/classFeatL10Qualification';
import { currentFloor } from '../../src/domain/dungeon';
import { rankedDungeonProductionFeats as pins } from '../../src/domain/rankedDungeonProductionFeats';
import { productionFeatVersions } from '../../src/domain/rankedProductionBuild';
import { advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay';
import { decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import type { Command } from '../../src/domain/types';
import opening from '../fixtures/replays/ranked-dungeon-v2-vault.json';
import { partyElite } from '../helpers/issuedPartyElite';
import { attack, end, floorTwoBoss, floorTwoElite, missile, move, shot, strike } from '../helpers/partyFloorTwo';

const { runId, seed } = opening;
const window = { runId, seed, createdAt: 1, opensAt: 0, closesAt: 2, finishBy: 4 };
const record = (inputs: unknown[]) => JSON.stringify({
  runId, seed, version: 3, rulesetId: pins.id, encounterPolicy: pins.encounterPolicy, versions: productionFeatVersions, inputs,
});
const walk = (cells: number[]) => ({ type: 'walk', cells });
const combat = (decisions: (Command | { type: 'reload' })[]) => ({ type: 'combat', decisions });

const [vaultPath, vault, charm, equip, elitePath,, loot, patrolPath, patrol, kit, revive, bossPath, boss,
  reward, reviveAgain, aim, stairs, secondPath] = opening.inputs;
const route = [
  // The issued party's first six victories, including both recorded Mage revivals.
  vaultPath, vault,
  { type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:frost-snare' },
  { type: 'feat', heroId: 'fighter', earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' },
  { type: 'feat', heroId: 'ranger', earnedTier: 2, candidateId: 'class-feat:ranger:mark-target' },
  charm, elitePath, combat(partyElite), loot, patrolPath, patrol, kit, revive, bossPath, boss,
  reward, reviveAgain, stairs, secondPath, combat(floorTwoElite),
  walk([127, 151, 150, 149, 173, 197, 221, 245, 269, 293, 317, 341, 365, 389, 413, 437, 461, 485, 509, 510, 511, 512]),
  combat(floorTwoBoss),

  // Defer Tier 4. Equip the collected charms and fight without Power Attack, Rapid Shot or Scorching Ray.
  { type: 'item', choice: { ...equip.choice, heroId: 'mage' } }, aim,
  walk([512, 513, 489]),
  combat([
    { type: 'drinkDraught', unitId: 3 }, end(3), move(1, 4, 6), strike(4), end(1), shot(4), end(2),
    missile(5), end(3), move(1, 5, 5), strike(4), end(1), shot(4), end(2), missile(5), end(3), strike(6),
    end(1), move(2, 5, 6), shot(6), end(2), move(3, 5, 7), missile(6),
  ]),
  walk([514, 515, 516, 517, 541, 97, 125, 153, 152, 151, 150, 149, 148, 147, 146, 145, 173]),
  combat([
    shot(5), end(2), missile(4), end(3), move(1, 5, 8), strike(4), end(1), shot(6), end(2), missile(6),
    end(3), move(1, 5, 7), strike(6), end(1), shot(5), end(2), missile(6), end(3), move(1, 6, 6),
    strike(5),
  ]),
  walk([173, 201, 229, 257, 285, 313, 341, 369, 397, 425, 453, 452, 480, 508, 536, 564, 592]),
  combat([
    move(3, 4, 9), missile(4), end(3), move(1, 4, 6), strike(4), end(1),
    attack(2, 'ability:basic_attack', 5), end(2), missile(4), end(3),
    attack(1, 'ability:second_wind', 1), end(1), attack(2, 'ability:basic_attack', 5), end(2),
    missile(5), end(3), move(1, 5, 8), strike(6), end(1), attack(2, 'ability:basic_attack', 6), end(2),
    missile(6), end(3), strike(6),
  ]),
  walk([565, 566, 567, 595, 623, 624, 625, 626, 627, 628, 629, 630, 631, 632, 633, 661, 662, 663]),
  combat([
    strike(4), end(1), missile(5), end(3), move(1, 6, 9), strike(4), end(1), missile(5), end(3),
    strike(4), end(1), missile(4), end(3), strike(4), end(1), missile(4), end(3), strike(4), end(1),
    strike(4), end(1), strike(4), end(1), attack(1, 'ability:second_wind', 1), end(1), strike(4),
  ]),

  // Only the Fighter survives the third boss. Spend the deferred pick on an earlier option.
  { type: 'feat', heroId: 'fighter', earnedTier: 4, candidateId: 'class-feat:fighter:taunt' },
  walk([663, 664, 665, 666, 667, 695, 723, 34, 35, 36, 68, 100, 132, 164, 196, 228, 260, 292, 291, 290, 258]),
];
const paused = [strike(4), end(1), attack(1, 'ability:second_wind', 1), { type: 'reload' } as const];
const finish = [end(1), strike(4), end(1), move(1, 5, 6), strike(5)];
const pickup = walk([258]);
const full = [...route, combat([...paused, ...finish]), pickup];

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
