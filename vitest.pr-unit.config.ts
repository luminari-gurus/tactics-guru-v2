import { configDefaults, defineConfig } from 'vitest/config';
import unit from './vitest.config.ts';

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
        ...unit.test, name: 'unit', exclude: [...configDefaults.exclude, ...longReplays],
      } },
      { extends: true, test: {
        name: 'long-replays', include: longReplays, maxWorkers: 1, sequence: { groupOrder: 1 },
      } },
    ],
  },
});
