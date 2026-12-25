import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { TestProject } from 'vitest/node';
import setup from '../helpers/secondWindSetup';

const prepare = vi.hoisted(() => vi.fn());
vi.mock('./rankedDungeonReplayFixture', () => ({ prepareSecondWind: prepare }));

function selection(names: string[], watch = false) {
  const provide = vi.fn();
  const paths = names.map(name => resolve('tests/unit', name + '.test.ts'));
  const project = {
    config: { root: process.cwd(), watch },
    vitest: {
      state: { getPaths: () => paths },
      // Discovery includes unselected suites even in a single-file run.
      getModuleSpecifications: () => [{}],
    },
    provide,
  } as unknown as TestProject;
  return { project, provide };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  prepare.mockReset();
});

it.each([
  { names: ['grid'], watch: false },
  { names: ['issuedMage'], watch: false },
  { names: ['grid', 'issuedMage', 'issuedMage'], watch: false },
  { names: ['issuedMage', 'issuedRanger'], watch: true },
])('leaves preparation local for $names with watch=$watch', async ({ names, watch }) => {
  const { project, provide } = selection(names, watch);
  await setup(project);
  expect(prepare).not.toHaveBeenCalled();
  expect(provide).not.toHaveBeenCalled();
});

it('publishes once for multiple selected consumers before the deadline', async () => {
  const { project, provide } = selection(['issuedMage', 'issuedRanger']);
  const checkpoint = Object.freeze({ journal: 'synthetic' });
  prepare.mockResolvedValue(checkpoint);
  await setup(project);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(provide).toHaveBeenCalledExactlyOnceWith('secondWind', checkpoint);
});

it('rejects late completion even when no timer callback has run', async () => {
  const { project, provide } = selection(['issuedMage', 'issuedRanger']);
  let now = 17;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  prepare.mockImplementation(async () => {
    await Promise.resolve();
    now += 60_001;
    return {};
  });
  await expect(setup(project)).rejects.toThrow('exceeded 60 seconds');
  expect(provide).not.toHaveBeenCalled();
});

it('still times out pending work at 60 seconds', async () => {
  vi.useFakeTimers();
  const { project, provide } = selection(['issuedMage', 'issuedRanger']);
  prepare.mockImplementation(() => new Promise(() => {}));
  const rejected = expect(setup(project)).rejects.toThrow('exceeded 60 seconds');
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(60_000);
  await rejected;
  expect(provide).not.toHaveBeenCalled();
});
