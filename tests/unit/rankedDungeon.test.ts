import { expect, it } from 'vitest';
import { canAdmitRankedDungeon, compareRankedDungeonScores, rankDungeonResults, type AcceptedRankedDungeonResult, type RankedDungeonStart } from '../../src/domain/rankedDungeon';

it('admits only a signed-in player opting into a new production full dungeon', () => {
  const allowed: RankedDungeonStart = { playerId: 'player', optedIn: true, entry: 'production-full-dungeon', origin: 'new' };
  expect(canAdmitRankedDungeon(allowed)).toBe(true);
  for (const ineligible of [
    { playerId: null }, { optedIn: false }, { entry: 'other' }, { origin: 'existing-save' },
  ] satisfies Partial<RankedDungeonStart>[]) {
    expect(canAdmitRankedDungeon({ ...allowed, ...ineligible })).toBe(false);
  }
});

it('ranks one best per player and ruleset by floor, wins, acceptance time and stable run ID', () => {
  const result = (playerId: string, runId: string, floorsCleared: number, battlesWon: number, acceptedAt: number,
    rulesetId = 'v1'): AcceptedRankedDungeonResult => ({ playerId, runId, rulesetId, floorsCleared, battlesWon, acceptedAt });
  const inputs = [
    result('a', 'a-later', 2, 6, 12),
    result('a', 'a-original', 2, 6, 10),
    result('a', 'a-worse', 1, 5, 5),
    result('a', 'a-v2', 5, 15, 1, 'v2'),
    result('b', 'b-earlier-order', 1, 5, 7),
    result('c', 'c-earliest', 1, 5, 6),
    result('c', 'c-old-best', 1, 4, 4),
    result('d', 'd-from-same-timestamp', 1, 5, 7),
    result('e', 'e-lower', 1, 4, 2),
  ];
  const expected = [
    ['a-original', 1], ['c-earliest', 2], ['b-earlier-order', 2], ['d-from-same-timestamp', 2], ['e-lower', 5],
  ];
  for (const order of [inputs, [...inputs].reverse()]) {
    expect(rankDungeonResults(order, 'v1').map(row => [row.runId, row.rank])).toEqual(expected);
    expect(rankDungeonResults(order, 'v2').map(row => [row.runId, row.rank])).toEqual([['a-v2', 1]]);
  }
});

it('gives floor clearance priority over battle wins in the score comparator', () => {
  expect(compareRankedDungeonScores(
    { floorsCleared: 2, battlesWon: 6 }, { floorsCleared: 1, battlesWon: 7 },
  )).toBeLessThan(0);
});
