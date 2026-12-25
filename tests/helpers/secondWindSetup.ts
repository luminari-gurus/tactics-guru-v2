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
  const selected = consumers.filter(name =>
    project.vitest.getModuleSpecifications(resolve(project.config.root, 'tests/unit', name + '.test.ts')).length);
  if (selected.length < 2) return;
  const { prepareSecondWind } = await import('../unit/rankedDungeonReplayFixture');
  // Preserve the original beforeAll deadline even outside the worker.
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Second Wind setup exceeded 60 seconds')), 60_000);
  });
  try {
    project.provide('secondWind', await Promise.race([prepareSecondWind(), deadline]));
  } finally {
    clearTimeout(timer);
  }
}
