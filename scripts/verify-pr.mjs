import { availableParallelism, freemem, loadavg } from 'node:os';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stageEnvironment } from './verify-full.mjs';
import { runCommand } from './verification-timings.mjs';

const groups = [
  [['tooling', ['exec', '--no', '--', 'node', '--test', 'tests/tooling/verify-pr.test.mjs', 'tests/tooling/verify-full.test.mjs', 'scripts/d1-cd/check.test.mjs']]],
  // Bundling copies public runtime assets. Let the CI disk absorb that write
  // during the units, so it cannot stall the time-limited browser journeys.
  [['build-integration', ['exec', '--no', '--', 'vitest', 'run', '--config', 'vitest.pr-build.config.ts', '--reporter=json']]],
  // The server bundle and disposable databases are independent of Vitest.
  [
    ['units', ['run', 'test:unit', '--', '--config', 'vitest.pr-unit.config.ts', '--reporter=json']],
    ['leaderboard', ['run', 'test:leaderboard']],
  ],
  [['typecheck', ['run', 'typecheck']]],
  [['journeys', ['test', '--', '--reporter=line,json']]],
];
export const stages = groups.flat();

export function prStageEnvironment(id, directory, inherited) {
  const env = id === 'build-integration' ? { NODE_ENV: 'production' } : {};
  return stageEnvironment({ id, env }, directory, inherited);
}

export async function runGroups(execute, controller) {
  for (const group of groups) {
    if (controller.signal.aborted) return false;
    // Stop siblings on failure and wait for owned-process cleanup before exiting.
    const results = await Promise.allSettled(group.map(async ([id, command]) => {
      try {
        if (!await execute(id, command)) controller.abort();
      } catch (error) {
        controller.abort();
        throw error;
      }
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
  return !controller.signal.aborted;
}

export function validateReport(id, report) {
  if (id === 'journeys') {
    const stats = report.stats;
    if (stats?.expected !== 5 || stats.unexpected !== 0 || stats.flaky !== 0 || stats.skipped !== 0) {
      throw Error('Expected five passing core journeys with no failures, retries or skips');
    }
  } else if (id === 'units' || id === 'build-integration') {
    if (id === 'build-integration') {
      const cases = report.testResults?.flatMap(file => file.assertionResults) ?? [];
      for (const base of ['/ (dist)', '/tactics/']) {
        const title = 'built cache rules cover only versioned code and unchanged battle images at ' + base;
        if (!cases.some(row => row.title === title && row.status === 'passed')) throw Error('Missing build check for ' + base);
      }
    }
    if (!(report.numTotalTests > 0) || report.numPassedTests !== report.numTotalTests ||
        report.numFailedTests !== 0 || report.numPendingTests !== 0 || report.numTodoTests > 0) {
      throw Error(`Incomplete ${id} results`);
    }
  }
}

export async function main(args = process.argv.slice(2)) {
  if (args.length) throw new Error('Usage: npm run verify:pr (use test:pr for browser filters)');
  const directory = resolve('verification-receipts/pr', `${Date.now()}-${process.pid}`);
  mkdirSync(directory, { recursive: true });
  const git = args => spawnSync('git', args, { encoding: 'utf8' }).stdout?.trim();
  const receipt = { source: git(['rev-parse', 'HEAD']), dirty: git(['status', '--porcelain']),
    node: process.version, startedAt: new Date().toISOString(), budgetMs: 8 * 60_000, results: [] };
  const started = Date.now();
  // Correlate runner pressure with Vitest's file timestamps without recording processes.
  receipt.runner = { cpus: availableParallelism(), samples: [] };
  const sample = () => receipt.runner.samples.push({ at: Date.now(), load: loadavg(), freeBytes: freemem() });
  sample();
  const sampler = setInterval(sample, 5_000);
  sampler.unref();
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGTERM', interrupt);
  process.once('SIGINT', interrupt);
  console.log(`PR receipts: ${directory}`);
  try {
    const passed = await runGroups(async (id, command) => {
      let result;
      const remaining = receipt.budgetMs - (Date.now() - started);
      if (remaining <= 0) {
        result = { id, status: 'failed', error: 'PR verification exceeded eight minutes' };
      } else {
        const argv = [...command];
        if (id === 'units' || id === 'build-integration') argv.push(`--outputFile=${join(directory, `${id}.json`)}`);
        if (id === 'journeys') argv.push(`--output=${join(directory, 'artifacts')}`);
        const log = join(directory, `${id}.log`);
        console.log(`Running ${id}; log: ${log}`);
        const child = await runCommand(process.execPath, [process.env.npm_execpath, ...argv], {
          timeoutMs: remaining, logPath: log, signal: controller.signal,
          env: prStageEnvironment(id, directory),
        });
        if (child.exitCode === 0 && ['units', 'build-integration', 'journeys'].includes(id)) {
          try { validateReport(id, JSON.parse(readFileSync(join(directory, `${id}.json`), 'utf8'))); }
          catch (error) { child.error = error.message; }
        }
        const status = child.exitCode === 0 && !child.signal && !child.error && !child.timedOut && !child.interrupted ? 'passed' : 'failed';
        result = { id, command: ['npm', ...argv], log, durationMs: child.wallMs, status, ...child };
        console.log(`${id}: ${status} (${(child.wallMs / 1000).toFixed(1)}s)`);
        if (status !== 'passed') console.error(readFileSync(log, 'utf8').slice(-12_000));
      }
      receipt.results.push(result);
      receipt.durationMs = Date.now() - started;
      writeFileSync(join(directory, 'summary.json'), JSON.stringify(receipt, null, 2) + '\n');
      return result.status === 'passed';
    }, controller);
    if (!passed) return 1;
    console.log(`PR verification passed in ${(receipt.durationMs / 1000).toFixed(1)}s`);
    return 0;
  } finally {
    clearInterval(sampler);
    process.removeListener('SIGTERM', interrupt);
    process.removeListener('SIGINT', interrupt);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
