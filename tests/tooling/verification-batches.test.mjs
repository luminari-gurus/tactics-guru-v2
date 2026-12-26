import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindFullDiscovery, canDistributeBuild, definitions, createPlan, discover, exactCoverage, matchedCaseDigests, inventory, packParallelBuild, restorePublicBuildFiles, verifyBuild, runRows, aggregate, preparationIds, validateBrowserResult, validatePerformanceResult, validateScheduling, schedulingCompute, timingReport, quarantineCleanup, pilotOverlap, samplePilotClock, awaitPilotRunners } from '../../scripts/verification-batches.mjs';
import { digest, compareReports } from '../../scripts/verification-report.mjs';
import { stages } from '../../scripts/verification-timings.mjs';

const batches = JSON.parse(readFileSync(new URL('../../scripts/verification-batches.json', import.meta.url)));
const testcase = (id, project = 'desktop') => ({ id, project });
function discovery(stage) {
  if (stage.sourceStage !== 'chromium') return [testcase(stage.sourceStage)];
  const selected = stage.id === 'chromium' ? batches : batches.filter(batch => stage.id === 'chromium-' + batch.id);
  return selected.flatMap(batch => batch.files.map(file => testcase(file, batch.project)));
}
function fixture() {
  const source = { commit: 'abc', inputHash: 'inputs', dirty: false };
  const plan = { schemaVersion: 1, mode: 'capture', scope: 'full', planHash: 'plan', source, environment: {}, browsers: {}, requested: ['first', 'second'],
    jobs: ['first', 'second'].map(id => ({ id, stages: [{ id, browser: true, expected: [testcase(id)] }] })) };
  const result = id => ({ id, status: 'passed', summary: { tests: [testcase(id)], configuredWorkers: 1, projects: [{ retries: 0 }],
    counts: { total: 1, unexpected: 0, flaky: 0, retryAttempts: 0 }, globalErrors: [] },
    caseCheckpoint: { runnerEnded: true, planned: 1, completedCases: 1 } });
  const receipt = id => ({ schemaVersion: 1, batchId: id, planHash: 'plan', source, environment: {}, browsers: {}, runId: 'run', attempt: 1, buildHash: 'build',
    startedAt: '2026-10-22T00:00:00Z', finishedAt: '2026-10-22T00:00:01Z', wallMs: 1000,
    complete: true, inputsUnchanged: true, passed: true, stages: [result(id)] });
  const preparation = { ...receipt('prepare'), stages: preparationIds.map(id => ({ id, status: 'passed' })) };
  return { plan, build: { hash: 'build' }, preparation, receipts: [receipt('first'), receipt('second')] };
}
const summarize = value => aggregate(value.plan, value.build, value.preparation, value.receipts);

test('whole-file batches partition canonical Chromium and preserve every remaining stage', () => {
  const seen = new Set();
  const plan = createPlan('capture', stage => {
    assert.ok(!seen.has(stage), 'Repeated discovery for ' + stage.id);
    seen.add(stage);
    return discovery(stage);
  });
  const jobStages = plan.jobs.flatMap(job => job.stages);
  assert.equal(plan.jobs.filter(job => job.id.startsWith('chromium-')).length, 9);
  assert.deepEqual([...new Set([...stages.filter(stage => preparationIds.includes(stage.id)), ...jobStages].map(stage => stage.sourceStage))].sort(),
    [...new Set(stages.map(stage => stage.sourceStage))].sort());
  assert.equal(plan.scope, 'full');
  const performance = plan.jobs.find(job => job.id === 'performance');
  assert.equal(performance.stages[0].id, 'performance');
  assert.deepEqual(performance.stages[0].needs, ['build-root']);
  assert.ok(plan.requested.includes('performance'));
  const prefix = plan.jobs.find(job => job.id === 'prefix-assets');
  assert.deepEqual(prefix.stages.map(stage => stage.id), ['build-prefix', 'assets-prefix-preview', 'assets-prefix-dev', 'clean-prefix']);
  for (const job of plan.jobs.filter(job => !job.id.startsWith('chromium-'))) for (const row of job.stages) {
    assert.deepEqual(row.args, stages.find(stage => stage.id === row.id).args);
    assert.deepEqual(row.env, stages.find(stage => stage.id === row.id).env);
  }
});

test('selection drift, missing and duplicate IDs fail closed', () => {
  assert.throws(() => exactCoverage([testcase('one')], []), /Missing/);
  assert.throws(() => exactCoverage([testcase('one')], [testcase('extra')]), /extra/);
  assert.throws(() => exactCoverage([testcase('one')], [testcase('one'), testcase('one')]), /Duplicate/);
  exactCoverage([testcase('same', 'desktop'), testcase('same', 'portrait')], [testcase('same', 'portrait'), testcase('same', 'desktop')]);
  assert.throws(() => createPlan('capture', stage => stage.id === 'chromium' ? [...discovery(stage), testcase('new-case')] : discovery(stage)), /Missing/);
});

test('targeted runs and pilot cannot claim full coverage; unknown batch filters fail', () => {
  assert.equal(createPlan('capture', discovery, 'assets-root-dev').scope, 'partial');
  assert.equal(createPlan('pilot', () => [testcase('pilot')]).scope, 'partial');
  assert.throws(() => createPlan('capture', discovery, 'typo'), /Unknown/);
  assert.throws(() => createPlan('capture', discovery, 'webkit-acceptance,webkit-acceptance'), /duplicate/);
});

test('real Playwright pilot discovery matches full titles in all intended projects', () => {
  const jobs = definitions('pilot');
  const chromium = discover(jobs[0].stages[0]), webkit = discover(jobs[1].stages[0]);
  assert.equal(chromium.length, 3); assert.equal(webkit.length, 2);
  assert.deepEqual(chromium.map(row => row.project).sort(), ['desktop', 'mobile-landscape', 'mobile-portrait']);
  assert.ok(chromium.every(row => row.title === 'main menu: New Game starts immediately when no dungeon save exists'));
  assert.deepEqual(webkit.map(row => [row.project, row.title]).sort(), [
    ['acceptance-webkit-landscape', 'main menu: New Game starts immediately when no dungeon save exists'],
    ['acceptance-webkit-portrait', 'main menu: New Game starts immediately when no dungeon save exists'],
  ]);
});

test('performance acceptance requires complete source-bound samples and successful evaluation', () => {
  const source = { commit: 'source' };
  const row = { performance: { samples: 18, failures: [], measuredBuild: source },
    evaluation: { exitCode: 0 }, evaluationReport: { passed: true, captureFailures: [] } };
  validatePerformanceResult(row, source);
  for (const mutate of [entry => { entry.performance.samples = 17; }, entry => { entry.performance.measuredBuild.commit = 'other'; },
    entry => { delete entry.evaluationReport; }, entry => { entry.evaluation.exitCode = 1; }, entry => { entry.evaluationReport.passed = false; }]) {
    const changed = structuredClone(row); mutate(changed); assert.throws(() => validatePerformanceResult(changed, source));
  }
});

test('artifact validation rejects altered files, missing files, wrong source and wrong plan', () => {
  const directory = mkdtempSync(join(tmpdir(), 'tg-batch-artifact-'));
  try {
    writeFileSync(join(directory, 'index.html'), 'qualified');
    const source = { commit: 'abc', inputHash: 'inputs' };
    const plan = { source }; plan.planHash = digest(JSON.stringify(plan));
    const files = inventory(directory), build = { source, files, planHash: plan.planHash, hash: digest(JSON.stringify(files)) };
    verifyBuild(plan, build, directory, source);
    assert.throws(() => verifyBuild(plan, build, directory, { ...source, commit: 'other' }), /Source/);
    assert.throws(() => verifyBuild(plan, { ...build, planHash: 'other' }, directory, source), /mismatch/);
    assert.throws(() => verifyBuild({ ...plan, injected: true }, build, directory, source), /plan hash/);
    writeFileSync(join(directory, 'index.html'), 'corrupt');
    assert.throws(() => verifyBuild(plan, build, directory, source), /hash mismatch/);
    rmSync(join(directory, 'index.html'));
    assert.throws(() => verifyBuild(plan, build, directory, source), /hash mismatch/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('parallel transfer restores only identical public assets and verifies every resulting byte', () => {
  const root = mkdtempSync(join(tmpdir(), 'tg-parallel-transfer-'));
  try {
    const dist = join(root, 'dist'), assets = join(root, 'public'), packed = join(root, 'packed');
    for (const dir of [dist, assets]) mkdirSync(join(dir, 'art'), { recursive: true });
    for (const dir of [dist, assets]) writeFileSync(join(dir, 'art', 'shared.png'), 'shared');
    writeFileSync(join(assets, 'unused'), 'checkout only');
    writeFileSync(join(assets, 'index.html'), 'original');
    writeFileSync(join(dist, 'index.html'), 'generated');
    const source = { commit: 'abc', inputHash: 'inputs' };
    const plan = { source }; plan.planHash = digest(JSON.stringify(plan));
    const files = inventory(dist);
    const build = { source, files, planHash: plan.planHash, hash: digest(JSON.stringify(files)) };
    const omitted = packParallelBuild(dist, assets, packed, files);
    assert.deepEqual(omitted, ['art/shared.png']);
    assert.deepEqual(inventory(packed).map(file => file.path), ['index.html']);
    restorePublicBuildFiles(packed, assets, omitted);
    verifyBuild(plan, build, packed, source);
    writeFileSync(join(packed, 'art', 'shared.png'), 'damaged');
    restorePublicBuildFiles(packed, assets, omitted);
    assert.throws(() => verifyBuild(plan, build, packed, source), /hash mismatch/);
    rmSync(join(packed, 'art', 'shared.png'));
    writeFileSync(join(assets, 'art', 'shared.png'), 'different checkout bytes');
    restorePublicBuildFiles(packed, assets, omitted);
    assert.throws(() => verifyBuild(plan, build, packed, source), /hash mismatch/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failed prerequisites block only consumers and prefix failure still runs dev and isolated cleanup', async () => {
  const rows = definitions().find(job => job.id === 'prefix-assets').stages;
  const prerequisites = preparationIds.map(id => ({ id, status: 'passed' }));
  const executed = [];
  const results = await runRows(rows, prerequisites, async row => { executed.push(row.id); return { status: row.id === 'build-prefix' ? 'failed' : 'passed' }; });
  assert.equal(results.find(row => row.id === 'assets-prefix-preview').status, 'blocked');
  assert.deepEqual(executed, ['build-prefix', 'assets-prefix-dev', 'clean-prefix']);
  const independent = await runRows([{ id: 'preview', needs: ['build-root'] }, { id: 'dev' }], [{ id: 'build-root', status: 'failed' }], async () => ({ status: 'passed' }));
  assert.equal(independent[0].status, 'blocked'); assert.equal(independent[1].status, 'passed');
});

test('interrupt stops later work and checkpoints already recorded failures', async () => {
  const abort = new AbortController(), checkpoints = [];
  const rows = await runRows([{ id: 'first' }, { id: 'next' }], [], async () => { abort.abort(); return { status: 'failed' }; },
    results => checkpoints.push(results.length), abort.signal);
  assert.equal(rows.length, 1); assert.deepEqual(checkpoints, [1]); assert.equal(rows[0].status, 'failed');
});

test('aggregate reports preparation stages and the tooling result when the plan was never sealed', () => {
  const directory = mkdtempSync(join(tmpdir(), 'verification-unsealed-'));
  try {
    const bundle = join(directory, 'bundle');
    const output = join(directory, 'aggregate');
    const preparation = { batchId: 'prepare', stages: [
      { id: 'units', status: 'failed', error: 'Unit test failed' },
      { id: 'build-root', status: 'blocked', blockedBy: ['units'] },
    ] };
    mkdirSync(join(bundle, 'preparation'), { recursive: true });
    writeFileSync(join(bundle, 'preparation/receipt.json'), JSON.stringify(preparation));
    const script = new URL('../../scripts/verification-batches.mjs', import.meta.url).href;
    const stepSummary = join(directory, 'step-summary.md');
    const run = spawnSync(process.execPath, ['--input-type=module', '-e',
      'const { main } = await import(process.argv[1]); process.exitCode = await main(process.argv.slice(2));',
      script, 'aggregate', bundle, join(directory, 'receipts'), output],
    { env: { ...process.env, GITHUB_STEP_SUMMARY: stepSummary, SERIAL_FULL_TOOLING_RESULT: 'failure', SERIAL_FULL_BATCH_RESULT: 'skipped' } });
    assert.equal(run.status, 1, run.stderr?.toString());
    const report = JSON.parse(readFileSync(join(output, 'summary.json'), 'utf8'));
    assert.equal(report.passed, false);
    assert.equal(report.complete, false);
    assert.equal(report.baselineEligible, false);
    assert.deepEqual(report.latest, [preparation]);
    const summary = readFileSync(join(output, 'summary.md'), 'utf8');
    assert.match(summary, /Browser shards skipped\. tooling: latest Actions job result was failure/);
    assert.match(summary, /Preparation \/ units: failed \(Unit test failed\)/);
    assert.match(summary, /Preparation \/ build-root: blocked/);
    assert.equal(readFileSync(stepSummary, 'utf8'), summary);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('aggregate accepts exact complete receipts and records attempts/compute', () => {
  const result = summarize(fixture());
  assert.equal(result.passed, true); assert.equal(result.baselineEligible, true);
  assert.equal(result.history.length, 3); assert.equal(result.totalJobMs, 3000);
  assert.equal(result.historicalFailures.length, 3);
});

test('cleanup failure quarantines stage and evaluator processes before continuing', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'tg-batch-quarantine-'));
  try {
    for (const evaluation of [false, true]) {
      const abort = new AbortController();
      const cleanup = { complete: false, errors: ['owned process survived'] };
      const row = { status: 'passed', ...(evaluation ? { evaluation: { cleanup } } : { cleanup }) };
      const results = await runRows([{ id: 'unsafe' }, { id: 'must-not-run' }], [], async () => {
        quarantineCleanup(row, abort, directory);
        return row;
      }, () => {}, abort.signal);
      assert.equal(abort.signal.aborted, true);
      assert.equal(results.length, 1);
      assert.equal(results[0].status, 'failed');
      assert.deepEqual(JSON.parse(readFileSync(join(directory, 'issue208-unsafe-host'), 'utf8')), [cleanup]);
    }
    const abort = new AbortController(), row = { status: 'passed', cleanup: { complete: false } };
    quarantineCleanup(row, abort, join(directory, 'missing-parent'));
    assert.equal(abort.signal.aborted, true);
    assert.equal(row.status, 'failed');
    assert.match(row.quarantineError, /ENOENT/);
    assert.equal(row.cleanup.complete, false);
    const safe = new AbortController();
    quarantineCleanup({ status: 'passed', cleanup: { complete: true } }, safe, directory);
    assert.equal(safe.signal.aborted, false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('serial timing reports preserve canonical rows, exact IDs and comparison compatibility', () => {
  const plan = { ...createPlan('capture', discovery), source: { inputHash: 'inputs' }, environment: {}, browsers: {} };
  const latest = [{ stages: preparationIds.map(id => ({ id, status: 'passed', wallMs: 1 })), inputsUnchanged: true },
    ...plan.jobs.map(job => ({ inputsUnchanged: true, stages: job.stages.map(stage => ({ id: stage.id, status: 'passed', wallMs: 1,
      ...(stage.browser ? { summary: { tests: stage.expected, counts: { total: stage.expected.length, expected: stage.expected.length, unexpected: 0, flaky: 0, skipped: 0, retryAttempts: 0 } } } : {}) })) }))];
  const result = timingReport(plan, { latest, passed: true, complete: true });
  assert.equal(result.stages.length, stages.length); assert.equal(result.passed, true);
  const chromium = result.stages.find(stage => stage.id === 'chromium');
  assert.equal(chromium.batches.length, 9); assert.equal(chromium.summary.counts.total, discovery(stages.find(stage => stage.id === 'chromium')).length);
  exactCoverage(plan.canonical.find(stage => stage.id === 'chromium').tests, chromium.summary.tests);
  assert.deepEqual(compareReports(result, structuredClone(result)).warnings, []);
  const subset = { ...plan, scope: 'partial', requested: [plan.jobs[0].id] };
  const partial = timingReport(subset, { latest: latest.slice(0, 2), passed: true, complete: true });
  assert.equal(partial.passed, true); assert.equal(partial.scope, 'partial');
  assert.equal(partial.stages.length, preparationIds.length + 1);
  assert.equal(partial.stages.at(-1).id, 'chromium');
  latest.pop();
  const missing = timingReport(plan, { latest, passed: false, complete: false });
  assert.equal(missing.passed, false);
  assert.equal(compareReports(result, missing).stages.find(stage => stage.id === 'build-prefix').percent, null);
});

for (const field of ['planHash', 'buildHash', 'runId', 'environment', 'browsers']) test(`aggregate rejects mismatched ${field}`, () => {
  const value = fixture(); value.receipts[0][field] = 'wrong';
  assert.equal(summarize(value).passed, false);
});

test('missing, malformed, unexpected and duplicate-attempt receipts cannot pass', () => {
  const value = fixture(); value.receipts.pop(); assert.equal(summarize(value).passed, false);
  value.receipts[0].stages = []; assert.equal(summarize(value).passed, false);
  value.receipts.push({ ...value.receipts[0], batchId: 'unknown' }); assert.equal(summarize(value).passed, false);
  value.receipts.push(value.receipts[0]); assert.throws(() => summarize(value), /Duplicate attempts/);
});

test('targeted rerun replaces only the selected current outcome and retains earlier failure', () => {
  const value = fixture(); const prior = structuredClone(value.receipts[0]);
  prior.passed = false; prior.stages[0].status = 'failed'; value.receipts[0].attempt = 2;
  value.receipts.push(prior);
  const result = summarize(value);
  assert.equal(result.passed, true); assert.equal(result.history.find(row => row.batchId === 'first' && row.attempt === 1).passed, false);
  assert.equal(result.latest.find(row => row.batchId === 'second').attempt, 1);
  value.receipts[0].passed = false; assert.equal(summarize(value).passed, false);
});

test('a failed setup/upload on a newer Actions attempt cannot reuse an older passing receipt', () => {
  const value = fixture(), summary = summarize(value);
  const scheduler = { jobs: ['prepare', 'first', 'second'].map(id => ({ name: id === 'prepare' ? id : `batch (${id})`, attempt: 1, status: 'completed', conclusion: 'success',
    startedAt: '2026-10-22T00:00:00Z', completedAt: '2026-10-22T00:00:02Z' })) };
  assert.deepEqual(validateScheduling(value.plan, summary, scheduler), []);
  scheduler.jobs.push({ name: 'batch (first)', attempt: 2, status: 'completed', conclusion: 'failure',
    startedAt: '2026-10-22T00:00:10Z', completedAt: '2026-10-22T00:00:12Z' });
  assert.equal(validateScheduling(value.plan, summary, scheduler).length, 1);
  scheduler.jobs.at(-1).conclusion = 'success';
  assert.equal(validateScheduling(value.plan, summary, scheduler).length, 1);
  summary.latest.find(receipt => receipt.batchId === 'first').attempt = 2;
  summary.latest.find(receipt => receipt.batchId === 'first').startedAt = '2026-10-22T00:00:10Z';
  summary.latest.find(receipt => receipt.batchId === 'first').finishedAt = '2026-10-22T00:00:11Z';
  assert.deepEqual(validateScheduling(value.plan, summary, scheduler), []);
  scheduler.jobs.at(-1).status = 'in_progress';
  assert.equal(validateScheduling(value.plan, summary, scheduler).length, 1);
});

test('a tooling failure skips the parent batch before matrix expansion and retains older receipts as history', () => {
  const plan = createPlan('parallel-full', discovery);
  const names = ['prepare', ...plan.requested.map(id => `batch (${id})`)];
  const startedAt = '2026-10-22T00:00:00Z', completedAt = '2026-10-22T00:00:02Z';
  const job = (name, attempt = 1, conclusion = 'success') => ({ name, attempt, status: 'completed', conclusion, startedAt, completedAt });
  const summary = { latest: ['prepare', ...plan.requested].map(batchId => ({ batchId, startedAt, finishedAt: completedAt })) };
  const scheduler = { jobs: [...names.map(name => job(name)), job('tooling')] };
  assert.deepEqual(validateScheduling(plan, summary, scheduler), []);
  scheduler.jobs.push(job('tooling', 2, 'failure'), job('batch', 2, 'skipped'));
  assert.match(validateScheduling(plan, summary, scheduler)[0], /tooling: latest Actions job result was failure/);
  const skipReason = 'Browser shards skipped after tooling failed';
  const value = fixture();
  const oldReceipts = value.receipts.map((report, i) => ({ ...report, batchId: plan.requested[i] }));
  const result = aggregate({ ...value.plan, ...plan }, value.build, value.preparation, oldReceipts, skipReason);
  assert.equal(result.passed, false);
  assert.equal(result.complete, false);
  assert.equal(result.baselineEligible, false);
  assert.ok(result.errors.includes(skipReason));
  assert.ok(!result.errors.some(error => /missing receipt|overlapping/.test(error)));
  assert.deepEqual(result.latest.map(report => report.batchId), ['prepare']);
  assert.deepEqual(result.history.slice(1).map(report => report.batchId), plan.requested);
  assert.deepEqual(validateScheduling(plan, result, scheduler, true), []);
});

test('Actions copied successful snapshots can reuse old receipts without double-counting compute', () => {
  const value = fixture(), summary = summarize(value);
  const original = { name: 'prepare', attempt: 1, status: 'completed', conclusion: 'success',
    startedAt: '2026-10-22T00:00:00Z', completedAt: '2026-10-22T00:00:02Z', computeMs: 2000 };
  const scheduler = { jobs: [original, { ...original, attempt: 2 },
    ...['first', 'second'].map(id => ({ ...original, name: `batch (${id})`, attempt: 2 }))] };
  assert.deepEqual(validateScheduling(value.plan, summary, scheduler), []);
  assert.equal(schedulingCompute(scheduler.jobs), 6000);
  scheduler.jobs.push({ ...original, name: 'batch (first)', attempt: 3,
    startedAt: '2026-10-22T00:00:10Z', completedAt: '2026-10-22T00:00:12Z' });
  assert.equal(schedulingCompute(scheduler.jobs), 8000);
  assert.equal(validateScheduling(value.plan, summary, scheduler).length, 1);
});

test('partial, dirty or budget-failing evidence never qualifies a full baseline', () => {
  const value = fixture(); value.plan.scope = 'partial'; assert.equal(summarize(value).baselineEligible, false);
  value.plan.scope = 'full'; value.plan.source.dirty = true; assert.equal(summarize(value).baselineEligible, false);
  value.plan.source.dirty = false; value.receipts[0].stages[0].status = 'failed';
  value.receipts[0].stages[0].evaluation = { exitCode: 1 }; assert.equal(summarize(value).passed, false);
  assert.equal(summarize(value).complete, true);
});

test('browser acceptance rejects missing final reports, narrowed coverage, skips masquerading as missing tests, retries and changed workers', () => {
  const value = fixture(), stage = value.plan.jobs[0].stages[0], row = value.receipts[0].stages[0];
  validateBrowserResult(stage, row);
  for (const mutate of [entry => { entry.caseCheckpoint.runnerEnded = false; }, entry => { entry.summary.tests = []; },
    entry => { entry.summary.counts.unexpected = 1; }, entry => { entry.summary.counts.flaky = 1; },
    entry => { entry.summary.counts.retryAttempts = 1; }, entry => { entry.summary.configuredWorkers = 2; }]) {
    const changed = structuredClone(row); mutate(changed);
    assert.throws(() => validateBrowserResult(stage, changed));
  }
});

test('parallel-full assigns every stage once, measures performance on the root build and preserves canonical cases', () => {
  const plan = createPlan('parallel-full', discovery);
  assert.equal(plan.scope, 'full');
  assert.deepEqual(plan.preparationIds, [...preparationIds, 'performance']);
  assert.deepEqual(plan.requested, ['full-chromium', 'full-webkit-assets']);
  const [chromium, other] = plan.jobs;
  assert.deepEqual(chromium.stages.map(row => row.id), ['chromium']);
  assert.deepEqual(other.stages.map(row => row.id), ['webkit-acceptance', 'webkit-exploration', 'assets-root-dev',
    'build-prefix', 'assets-prefix-preview', 'assets-prefix-dev', 'clean-prefix']);
  assert.deepEqual([...plan.preparationIds, ...plan.jobs.flatMap(job => job.stages.map(row => row.id))].sort(),
    stages.map(stage => stage.id).sort());
  for (const job of plan.jobs) for (const row of job.stages) {
    const stage = stages.find(stage => stage.id === row.id);
    assert.deepEqual(row, { ...stage, expected: stage.browser ? discovery(stage) : null });
  }
  assert.throws(() => createPlan('parallel-full', discovery, 'full-chromium'), /requires both/);
});

test('an isolated performance failure permits the browser jobs but fails the aggregate', () => {
  const value = fixture();
  value.plan.mode = 'parallel-full';
  value.preparation.passed = false;
  value.preparation.stages.push({
    id: 'performance', status: 'failed', exitCode: 0,
    performance: { samples: 18, failures: [], measuredBuild: value.plan.source },
    evaluation: { exitCode: 1 },
    evaluationReport: { passed: false, captureFailures: [], rows: Array.from({ length: 18 }, () => ({})), failedSamples: 1 },
  });
  assert.equal(canDistributeBuild(value.plan.mode, value.preparation), true);
  for (const [description, corrupt] of [
    ['missing capture', row => { delete row.performance; }],
    ['partial capture', row => { row.performance.samples = 17; }],
    ['capture failures', row => { row.performance.failures = ['browser closed']; }],
    ['wrong build', row => { row.performance.measuredBuild = { commit: 'other' }; }],
    ['capture command failure', row => { row.exitCode = 1; }],
    ['missing evaluation', row => { delete row.evaluationReport; }],
    ['evaluation timeout', row => { row.evaluation.timedOut = true; }],
    ['evaluation signal', row => { row.evaluation.signal = 'SIGTERM'; }],
    ['invalid evaluation', row => { row.evaluationReport.captureFailures = ['Malformed sample']; }],
    ['partial evaluation', row => { row.evaluationReport.rows.pop(); }],
    ['no budget violations', row => { row.evaluationReport.failedSamples = 0; }],
  ]) {
    const report = structuredClone(value.preparation);
    corrupt(report.stages.at(-1));
    assert.equal(canDistributeBuild(value.plan.mode, report), false, description);
  }
  assert.ok(summarize(value).errors.includes('prepare: failed'));
  assert.equal(canDistributeBuild('capture', value.preparation), false);
  for (const patch of [{ complete: false }, { inputsUnchanged: false }, { error: 'interrupted' }]) {
    assert.equal(canDistributeBuild(value.plan.mode, { ...value.preparation, ...patch }), false);
  }
  value.preparation.stages.find(stage => stage.id === 'build-root').status = 'failed';
  assert.equal(canDistributeBuild(value.plan.mode, value.preparation), false);
});

test('parallel pilot matches serial pilot selection and requires both batches', () => {
  assert.deepEqual(definitions('parallel-pilot'), definitions('pilot'));
  assert.throws(() => createPlan('parallel-pilot', () => [], 'pilot-chromium'), /requires both/);
});

test('parallel pilot waits for both active-attempt artifacts and schedules a common release', async () => {
  const start = Date.parse('2026-11-18T12:00:00Z');
  let current = start;
  const clock = { now: () => current, wait: async ms => { current += ms; } };
  const artifact = (name, at) => ({ name, created_at: new Date(start + at).toISOString() });
  const release = await awaitPilotRunners('42', '2', async name => {
    if (name.endsWith('chromium')) return [artifact(name, 0)];
    if (current >= start + 3000) return [artifact(name, 3000)];
    return [artifact('issue208-ready-42-1-pilot-webkit', 0), { ...artifact(name, 0), expired: true }];
  }, clock);
  assert.equal(release, new Date(start + 13000).toISOString());
  assert.equal(current, start + 13000);
  await assert.rejects(awaitPilotRunners('42', '3', async () => [], { ...clock, timeoutMs: 4000 }),
    /same workflow attempt/);
});

test('pilot clock sampling includes the request round trip and HTTP Date precision', async () => {
  const serverAt = Date.parse('2026-11-18T12:00:00Z');
  const times = [serverAt - 50, serverAt + 50];
  const sample = await samplePilotClock(async () => new Date(serverAt).toUTCString(), () => times.shift());
  assert.deepEqual(sample, { sentAt: serverAt - 50, receivedAt: serverAt + 50, serverAt,
    minOffsetMs: -1050, maxOffsetMs: 1050 });
  await assert.rejects(samplePilotClock(async () => null), /Cannot measure pilot clock offset/);
});

test('parallel pilot requires passing case overlap beyond the measured clock uncertainty', () => {
  const start = Date.parse('2026-11-18T12:00:00Z');
  const receipt = (batchId, offset, { skew = 0, status = 'passed' } = {}) => ({
    batchId, attempt: 1,
    clock: {
      before: { receivedAt: start - 5000, minOffsetMs: skew - 1000, maxOffsetMs: skew + 1000 },
      after: { sentAt: start + 15000, minOffsetMs: skew - 1000, maxOffsetMs: skew + 1000 },
    },
    stages: [{ summary: { tests: [{ attempts: [{
      startTime: new Date(start + offset).toISOString(), status, durationMs: 5000,
    }] }] } }],
  });
  const chromium = receipt('pilot-chromium', 0);
  assert.equal(pilotOverlap([chromium, receipt('pilot-webkit', 1000)]), 2000);
  assert.equal(pilotOverlap([chromium, receipt('pilot-webkit', 3000)]), 0);
  assert.equal(pilotOverlap([chromium, receipt('pilot-webkit', 2000, { skew: 4000 })]), 0);
  assert.equal(pilotOverlap([chromium, receipt('pilot-webkit', -3000, { skew: 4000 })]), 2000);
  assert.equal(pilotOverlap([chromium, receipt('pilot-webkit', 1000, { status: 'failed' })]), 0);
  const webkit = receipt('pilot-webkit', 1000);
  assert.equal(pilotOverlap([chromium, { ...webkit, attempt: 2 }]), 0);
  assert.equal(pilotOverlap([chromium, { ...webkit, clock: {} }]), 0);

  // Only the last pair overlaps across these 160,000 candidate pairs.
  const manyCases = (batchId, offset) => {
    const report = receipt(batchId, offset);
    const tests = report.stages[0].summary.tests;
    report.stages[0].summary.tests = Array(399).fill(tests[0]).concat(receipt(batchId, 3000).stages[0].summary.tests);
    return report;
  };
  assert.equal(pilotOverlap([manyCases('pilot-chromium', -3000), manyCases('pilot-webkit', 9000)]), 3000);
});

test('workflow defaults to serial and pins the manual pilot to distinct per-VM locks', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/issue-200-baseline.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.match(workflow, /workflow_dispatch:/); assert.doesNotMatch(workflow, /pull_request:/);
  const rejection = workflow.split('\n  reject-dispatch:\n')[1].split('\n  qualify:\n')[0];
  assert.match(rejection, /runs-on: ubuntu-latest/);
  assert.match(rejection, /permissions: \{\}/);
  assert.doesNotMatch(rejection, /uses:/);
  assert.match(rejection, /exit 1/);
  assert.ok(workflow.includes("max-parallel: ${{ startsWith(inputs.mode, 'parallel-') && 2 || 1 }}"));
  assert.ok(workflow.includes("format('tactics-browser-{0}', matrix.runner)"));
  assert.ok(workflow.includes("(startsWith(inputs.mode, 'parallel-') || inputs.mode == 'serial-pair') && matrix.runner"));
  assert.match(workflow, /fail-fast: false/); assert.match(workflow, /ref: \$\{\{ github.sha \}\}/);
  assert.match(workflow, /65m npm run verify:batches/); assert.doesNotMatch(workflow, /100m/);
  assert.match(workflow, /github.run_attempt/); assert.match(workflow, /name: Serial verification aggregate/);
  const preflight = workflow.indexOf('npm run verify:batches -- ready');
  const publishReadiness = workflow.indexOf('name: issue208-ready-${{ github.run_id }}');
  const rendezvous = workflow.indexOf('npm run verify:batches -- await-pilot');
  const execute = workflow.indexOf('65m npm run verify:batches -- run');
  assert.ok(preflight > 0 && preflight < publishReadiness && publishReadiness < rendezvous && rendezvous < execute);
  const jobs = ['qualify', 'tooling', 'prepare', 'batch'].map(id => workflow.split(`\n  ${id}:\n`)[1].split(/\n  [a-z]+:\n/)[0]);
  jobs.push(...['browser-setup.yml', 'issue-219-process-cleanup.yml'].map(file =>
    readFileSync(new URL('../../.github/workflows/' + file, import.meta.url), 'utf8')));
  for (const job of jobs) {
    const guard = job.match(/test ! -f "\$RUNNER_TOOL_CACHE\/issue208-unsafe-host"/);
    const checkout = job.search(/^[ \t]*(?:-[ \t]+)?uses:[ \t]+actions\/checkout@\S+/m);
    assert.ok(guard, 'Expected an unsafe-host guard');
    assert.ok(guard.index < checkout, 'Expected the unsafe-host guard before checkout');
    const directory = mkdtempSync(join(tmpdir(), 'tg-host-guard-'));
    try {
      const options = { env: { ...process.env, RUNNER_TOOL_CACHE: directory } };
      assert.equal(spawnSync('sh', ['-c', guard[0]], options).status, 0);
      writeFileSync(join(directory, 'issue208-unsafe-host'), 'unsafe');
      assert.equal(spawnSync('sh', ['-c', guard[0]], options).status, 1);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
});

test('full parallel browsers require the independent tooling job on the second reserved VM', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/issue-200-baseline.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const job = id => workflow.split(`\n  ${id}:\n`)[1].split(/\n  [\w-]+:\n/)[0];
  assert.match(job('tooling'), /inputs.mode == 'parallel-full'/);
  assert.match(job('tooling'), /group: tactics-browser-tactics-browser-02/);
  assert.match(job('tooling'), /-- discover verification-receipts\/serial\/discovery-plan/);
  assert.match(job('tooling'), /name: issue208-discovery-/);
  assert.match(job('tooling'), /npm run test:verification-tooling && npm run test:verification-batches/);
  assert.match(job('prepare'), /if: inputs.mode != 'parallel-full'\s+run: npm run test:verification-tooling && npm run test:verification-batches/);
  assert.doesNotMatch(job('prepare'), /^    needs:/m);
  assert.match(job('prepare'), /-- prepare-build[\s\S]+-- await-discovery[\s\S]+-- seal-build/);
  assert.match(job('batch'), /needs: \[prepare, tooling\]/);
  assert.match(job('batch'), /inputs.mode != 'parallel-full' \|\| needs.tooling.result == 'success'/);
  assert.match(job('aggregate'), /needs: \[prepare, batch, tooling\]/);
  assert.match(job('aggregate'), /SERIAL_FULL_TOOLING_RESULT: .*needs\.tooling\.result/);
  assert.match(job('aggregate'), /SERIAL_FULL_BATCH_RESULT: .*needs\.batch\.result/);
});

test('full discovery binds exact cases to preparation from the same source and runtime', () => {
  const expected = createPlan('parallel-full', discovery);
  const source = { commit: 'commit', inputHash: 'inputs', dirty: false };
  const environment = { node: '24', platform: 'linux', arch: 'x64', versions: { vite: '8' } };
  const manifest = { ...expected, source, environment: { ...environment, runner: 'vm02' }, browsers: {} };
  const seal = manifest => ({ ...manifest, planHash: digest(JSON.stringify(manifest)) });
  const preparation = { source, environment: { ...environment, runner: 'vm01' }, browsers: { webkit: { version: '27' } } };
  const plan = bindFullDiscovery(seal(manifest), preparation);
  assert.deepEqual(plan.jobs, expected.jobs);
  assert.deepEqual(plan.browsers, preparation.browsers);
  assert.equal(plan.environment.runner, 'vm01');
  assert.throws(() => bindFullDiscovery({ ...seal(manifest), canonical: [] }, preparation), /Invalid full discovery plan/);
  assert.throws(() => bindFullDiscovery(seal({ ...manifest, canonical: manifest.canonical.slice(1) }), preparation), /Missing discovery/);
  assert.throws(() => bindFullDiscovery(seal(manifest), { ...preparation, source: { ...source, inputHash: 'other' } }), /Discovery source differs/);
  assert.throws(() => bindFullDiscovery(seal(manifest), { ...preparation, environment: { ...environment, node: '22' } }), /Discovery node differs/);
});

test('browser workflows share a non-cancelling lock for the selected VM', () => {
  const runner = "${{ inputs.runner || 'tactics-browser-01' }}";
  const validate = (workflow, group, expectedTargets) => {
    assert.match(workflow, /options: \[tactics-browser-01, tactics-browser-02\]/);
    assert.match(workflow, /default: tactics-browser-01/);
    const concurrency = workflow.split('\nconcurrency:\n')[1]?.split(/\n\S/)[0];
    assert.ok(concurrency, 'workflow-level concurrency is required');
    assert.ok(concurrency.includes('  group: ' + group));
    assert.match(concurrency, /cancel-in-progress: false/);
    assert.match(concurrency, /queue: max/);
    const targets = [...workflow.matchAll(/^    runs-on: (.+)$/gm)].map(match => match[1]);
    assert.ok(targets.length > 0, 'at least one runner target is required');
    assert.deepEqual(new Set(targets), new Set(expectedTargets));
  };
  for (const file of ['browser-setup.yml', 'issue-200-baseline.yml', 'issue-219-process-cleanup.yml']) {
    const workflow = readFileSync(new URL('../../.github/workflows/' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    const serialTarget = '[self-hosted, tactics-browser, "' + runner + '"]';
    const targets = [serialTarget];
    let group = 'tactics-browser-' + runner;
    if (file === 'issue-200-baseline.yml') {
      targets.push('ubuntu-latest', '[self-hosted, tactics-browser, tactics-browser-02]');
      group = "tactics-browser-${{ (startsWith(inputs.mode, 'parallel-') || inputs.mode == 'serial-pair') && inputs.extra_job == 'none' && 'parallel-pilot' || inputs.runner || 'tactics-browser-01' }}";
      for (const pilotRunner of ["'tactics-browser-01'", 'matrix.runner']) {
        targets.push(`[self-hosted, tactics-browser, "\${{ (startsWith(inputs.mode, 'parallel-') || inputs.mode == 'serial-pair') && ${pilotRunner} || inputs.runner || 'tactics-browser-01' }}"]`);
      }
    }
    validate(workflow, group, targets);
    assert.throws(() => validate(workflow.replace(group, 'tactics-browser-exclusive'), group, targets));
    assert.throws(() => validate(workflow.replace('cancel-in-progress: false', 'cancel-in-progress: true'), group, targets));
    assert.throws(() => validate(workflow.replace('queue: max', 'queue: single'), group, targets));
    assert.throws(() => validate(workflow.replace('  queue: max\n', ''), group, targets));
    assert.throws(() => validate(workflow.replace(serialTarget, '[self-hosted, tactics-browser]'), group, targets));

  }
});


test('automatic PR checks retain the shared VM reservation and durable pending queue', () => {
  const source = readFileSync(new URL('../../.github/workflows/pr-verification.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  for (const input of [source, source.replaceAll('\n', '\r\n')]) {
    const workflow = input.replaceAll('\r\n', '\n');
    const concurrency = workflow.match(/^  verify:\n(?:    [^\n]*\n)*?    concurrency:\n((?:      [^\n]*\n)+)/m)?.[1];
    assert.ok(concurrency, 'Missing shared runner reservation in the verify job');
    assert.match(concurrency, /group: tactics-browser-tactics-browser-01/);
    assert.match(concurrency, /queue: max/);
    assert.match(concurrency, /cancel-in-progress: false/);
    assert.match(workflow, /runs-on: \[self-hosted, tactics-browser, tactics-browser-01\]/);
  }
});

test('matched pair selects the same two complete capture batches in both modes', () => {
  const expected = ['chromium-desktop-2', 'webkit-acceptance'].map(id => definitions('capture').find(job => job.id === id));
  for (const mode of ['serial-pair', 'parallel-pair']) {
    assert.deepEqual(definitions(mode), expected);
    assert.throws(() => createPlan(mode, () => [], 'webkit-acceptance'), /requires both/);
  }
});

test('matched case digests detect different skips with identical case IDs and counts', () => {
  const serial = [
    { ...testcase('shared-id', 'desktop'), outcome: 'expected' },
    { ...testcase('shared-id', 'portrait'), outcome: 'skipped' },
  ];
  const parallel = [
    { ...serial[0], outcome: 'skipped' },
    { ...serial[1], outcome: 'expected' },
  ];
  const serialDigests = matchedCaseDigests(serial);
  const parallelDigests = matchedCaseDigests(parallel);
  assert.deepEqual(matchedCaseDigests([...serial].reverse()), serialDigests);
  assert.equal(parallelDigests.caseIds, serialDigests.caseIds);
  assert.notEqual(parallelDigests.outcomes, serialDigests.outcomes);
});
