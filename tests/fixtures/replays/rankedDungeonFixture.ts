import type { RankedDungeonAttempt } from '../../../src/domain/rankedDungeon';
import type { RankedDungeonReplay } from '../../../src/domain/rankedDungeonReplay';
import fixtureJson from './ranked-dungeon-v1.json';

const { expected, ...inputs } = fixtureJson;
export const expectedRankedDungeon = expected;
export const rankedDungeonFixture = inputs as RankedDungeonReplay;
export const rankedDungeonFixtureAttempt: RankedDungeonAttempt = {
  playerId: 'fixture-player', runId: inputs.runId, seed: inputs.seed, rulesetId: inputs.rulesetId, status: 'open',
};
