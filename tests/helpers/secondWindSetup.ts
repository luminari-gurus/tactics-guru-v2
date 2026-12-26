import { resolve } from 'node:path';
import type { TestProject } from 'vitest/node';
import type { prepareSecondWind } from '../unit/rankedDungeonReplayFixture';

declare module 'vitest' {
  interface ProvidedContext {
    secondWind?: Awaited<ReturnType<typeof prepareSecondWind>>;
  }
}

export default async function setup(project: TestProject) {
  // Only amortize preparation in a combined run. Watch and focused runs
  // prepare locally so edits never reuse a previous run's checkpoint.
  if (project.config.watch) return;
  const consumers = ['rankedDungeonVictory', 'rankedDungeonReplacement', 'rankedDungeonRecovery',
    'rankedDungeonDefeat', 'rankedDungeonChoices', 'issuedParty', 'issuedFeatFinish', 'issuedMage', 'issuedRanger'];
  // Vitest caches specifications during discovery, before applying file filters.
  // Only paths selected for this run count toward sharing.
  const paths = new Set(project.vitest.state.getPaths().map(path => resolve(path)));
  const selected = consumers.filter(name => paths.has(resolve(project.config.root, 'tests/unit', name + '.test.ts')));
  if (selected.length < 2) return;
  const { prepareSecondWind } = await import('../unit/rankedDungeonReplayFixture');
  // Preserve the original beforeAll deadline even outside the worker.
  const limit = 60_000;
  const timeout = () => new Error('Second Wind setup exceeded 60 seconds');
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeout()), limit);
  });
  try {
    const checkpoint = await Promise.race([prepareSecondWind(), deadline]);
    // Synchronous work or a chain of microtasks can delay the timer callback.
    if (performance.now() - started >= limit) throw timeout();
    project.provide('secondWind', checkpoint);
  } finally {
    clearTimeout(timer);
  }
}
