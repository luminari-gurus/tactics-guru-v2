import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [scenario = 'fixture', strategy = 'full', mode, directory] = process.argv.slice(2);
const viteConfig = { configFile: false, publicDir: false, logLevel: 'silent', define: { __BATTLE_IMAGE_URLS__: '{}' } };

if (mode === 'generate') {
  const { createServer } = await import('vite');
  const server = await createServer({ ...viteConfig, appType: 'custom', server: { middlewareMode: true, ws: false } });
  try {
    const { rankedDungeonFixture, rankedDungeonFixtureAttempt } = await server.ssrLoadModule('/tests/fixtures/replays/rankedDungeonFixture.ts');
    let data = { replay: rankedDungeonFixture };
    if (scenario !== 'fixture') {
      const { rankedDungeonLongFixture } = await server.ssrLoadModule('/tests/fixtures/replays/rankedDungeonLongFixture.ts');
      data = rankedDungeonLongFixture(scenario === 'walk-limit' ? 3_800 : 0);
    }
    await writeFile(join(directory, 'replay.json'), JSON.stringify({
      ...data, attempt: { ...rankedDungeonFixtureAttempt, runId: data.replay.runId },
    }));
  } finally {
    await server.close();
  }
} else if (mode === 'measure') {
  // A fresh Node process imports only the bundled verifier and fixtures.
  const verifier = await import(pathToFileURL(join(directory, 'verifier.mjs')).href);
  const { replay, attempt, resolvedBattleCommands } = JSON.parse(await readFile(join(directory, 'replay.json'), 'utf8'));
  const text = JSON.stringify(replay);
  const verifyJob = strategy === 'incremental' ? verifier.createRankedDungeonVerificationWorker(Buffer.alloc(32, 1)) :
    () => ({ status: 'complete', result: verifier.verifyRankedDungeonReplay(text, attempt, attempt.playerId) });
  global.gc();
  const before = process.memoryUsage();
  const cpuStart = process.cpuUsage(), wallStart = performance.now();
  const jobCpuMs = [], jobWallMs = [];
  let largestVerifierCheckpointBytes = 0, checkpoint, verified;
  do {
    const jobCpu = process.cpuUsage(), jobWall = performance.now();
    const job = verifyJob(text, attempt, attempt.playerId, checkpoint);
    const usage = process.cpuUsage(jobCpu);
    jobCpuMs.push((usage.user + usage.system) / 1_000);
    jobWallMs.push(performance.now() - jobWall);
    if (job.status === 'pending') {
      checkpoint = job.checkpoint;
      largestVerifierCheckpointBytes = Math.max(largestVerifierCheckpointBytes, Buffer.byteLength(checkpoint));
    } else {
      verified = job.result;
      checkpoint = undefined;
    }
  } while (checkpoint);
  const wallMs = performance.now() - wallStart, cpu = process.cpuUsage(cpuStart);
  const maxRssMiB = process.resourceUsage().maxRSS / 1024;
  assert.ok(verified.ok, JSON.stringify(verified));
  const counts = { walk: 0, combat: 0, item: 0, reload: 0 };
  for (const input of replay.inputs) {
    if (input.type === 'walk') counts.walk += input.cells.length;
    else if (input.type === 'item') counts.item++;
    else for (const decision of input.decisions) counts[decision.type === 'reload' ? 'reload' : 'combat']++;
  }
  const p95 = samples => Math.round(samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]);
  console.log(JSON.stringify({ scenario, strategy, node: process.version, platform: process.platform, arch: process.arch,
    bytes: Buffer.byteLength(text), counts, resolvedBattleCommands, battles: verified.battles.length, depth: verified.depth, score: verified.score,
    largestCheckpointBytes: Math.max(...verified.reloads.map(reload => reload.bytes)),
    jobs: jobCpuMs.length, largestVerifierCheckpointBytes, p95JobCpuMs: p95(jobCpuMs),
    maxJobCpuMs: Math.round(Math.max(...jobCpuMs)), maxJobWallMs: Math.round(Math.max(...jobWallMs)),
    cpuMs: (cpu.user + cpu.system) / 1_000, wallMs: Math.round(wallMs), rssBeforeMiB: Math.round(before.rss / 2 ** 20),
    maxRssMiB: Math.round(maxRssMiB), stateHash: verified.stateHash }));
} else {
  assert.ok(['fixture', 'long', 'walk-limit'].includes(scenario), 'Choose fixture, long or walk-limit');
  assert.ok(['full', 'incremental'].includes(strategy), 'Choose full or incremental');
  const entry = strategy === 'full' ? 'src/domain/rankedDungeonReplay.ts' : 'src/server/rankedDungeonVerification.ts';
  const directory = await mkdtemp(join(tmpdir(), 'ranked-dungeon-benchmark-'));
  try {
    execFileSync(process.execPath, [process.argv[1], scenario, strategy, 'generate', directory], { stdio: 'inherit' });
    const { build } = await import('vite');
    await build({ ...viteConfig, build: { ssr: entry, outDir: directory, emptyOutDir: false,
      rolldownOptions: { output: { entryFileNames: 'verifier.mjs', codeSplitting: false } } } });
    execFileSync(process.execPath, ['--expose-gc', process.argv[1], scenario, strategy, 'measure', directory], { stdio: 'inherit' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
