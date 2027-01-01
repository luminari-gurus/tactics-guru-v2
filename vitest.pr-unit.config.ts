import { configDefaults, defineConfig } from 'vitest/config';
import unit from './vitest.config.ts';

// Keep the two Dungeon journeys out of the initial four-worker burst
// alongside the leaderboard integration. Both retain file isolation.
const journeys = [
  'tests/unit/dungeon.test.ts',
  'tests/unit/localDungeonFeatParty.test.ts',
];

// These files each include a single replay from the opening move that
// cannot be split without changing what it proves. Finish them one at a
// time, after the normal pool, without increasing hook or test deadlines.
const longReplays = [
  'tests/unit/rankedDrivingBash.test.ts',
  'tests/unit/rankedDungeonFeatPicker.test.ts',
  'tests/unit/rankedProductionEarned.test.ts',
  'tests/unit/rankedProductionFinish.test.ts',
];

export default defineConfig({
  define: unit.define,
  test: {
    maxWorkers: 4,
    projects: [
      { extends: true, test: {
        ...unit.test, name: 'unit', exclude: [...configDefaults.exclude, ...journeys, ...longReplays],
      } },
      { extends: true, test: {
        name: 'dungeon-journeys', include: journeys, maxWorkers: 2, sequence: { groupOrder: 1 },
      } },
      { extends: true, test: {
        name: 'long-replays', include: longReplays, maxWorkers: 1, sequence: { groupOrder: 2 },
      } },
    ],
  },
});
