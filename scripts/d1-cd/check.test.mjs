import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { relative } from 'node:path';
import { baseline } from './history.mjs';
import { readFileSync, realpathSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';
import { auditSource, decide, entryPoints, manifest, relevant, workflowIdentity } from './check.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const file = (path, sha = base) => ({ path, sha, type: 'blob', mode: '100644' });
const worker = file('candidates/leaderboard-d1/worker.mjs');
const hash = (...files) => manifest({ tree: [worker, ...files], truncated: false }).hash;
const push = { repository: 'luminari-gurus/tactics-guru-v2', ref: 'refs/heads/main',
  event: 'push', head, sha: head, base, previous: hash(), current: hash() };

test('cover shared inputs, additions, edits, deletes and moves on either tree', () => {
  for (const path of ['src/domain/combat.ts', 'src/content/constants.ts', 'src/map/generate.ts',
    'candidates/leaderboard-auth/package.json', 'candidates/leaderboard-auth/package-lock.json',
    'src/map/state.ts', 'src/terrain/materials.ts',
    'src/geometry/iso.ts', 'src/server/rankedDungeonVerification.ts', 'src/domain/rankedDungeonVersions.ts',
    'candidates/leaderboard-d1/0009-next.sql', 'candidates/leaderboard-d1/bindings.json',
    'candidates/leaderboard-d1/verifier.mjs', 'scripts/d1-cd/check.mjs',
    '.github/workflows/d1-candidate.yml', 'package-lock.json', 'package.json', 'tsconfig.json',
    'vite.leaderboard.config.ts', 'wrangler.jsonc']) {
    const changed = hash(file(path));
    assert.equal(decide({ ...push, current: changed }), 'build', path);
    assert.equal(decide({ ...push, previous: changed }), 'build', path);
    assert.notEqual(changed, hash(file(path, head)));
    assert.notEqual(changed, hash(file('docs/moved.md')));
  }
});

test('skip unrelated large pushes, duplicate events and same inputs across SHAs', () => {
  const files = Array.from({ length: 500 }, (_, i) => file('public/art/' + i));
  files.push(file('src/ui/button.ts'), file('experiments/cloudflare-leaderboard/model.mjs'),
    file('candidates/leaderboard-d1/README.md'), file('src/map/art.ts'));
  assert.equal(decide({ ...push, current: hash(...files) }), 'skip');
  assert.equal(decide({ ...push, event: 'schedule', base: head }), 'skip');
  assert.equal(decide({ ...push, current: hash(...files, file('src/domain/combat.ts')) }), 'build');
});

test('missed bot push and superseded pending run converge from last success', () => {
  const current = hash(file('src/domain/combat.ts'), file('docs/later.md'));
  assert.equal(decide({ ...push, current, event: 'schedule' }), 'build');
  assert.equal(decide({ ...push, current, previous: current }), 'skip');
  assert.equal(decide({ ...push, base: 'bootstrap', previous: null }), 'build');
});

test('merge completion compares canonical main, then becomes a deduplication baseline', () => {
  const event = 'workflow_run';
  const current = hash(file('candidates/leaderboard-d1/worker-helper.mjs'));
  assert.equal(decide({ ...push, event, current }), 'build');
  assert.equal(decide({ ...push, event, current: hash(file('candidates/leaderboard-auth/worker.mjs')) }), 'build');
  const run = { event, head_repository: { full_name: push.repository }, head_sha: head };
  const base = baseline({ total_count: 2, workflow_runs: [
    { ...run, head_repository: { full_name: 'fork/repo' }, head_sha: 'bad' }, run,
  ] });
  assert.equal(base, head);
  for (const next of ['push', 'schedule', event]) {
    assert.equal(decide({ ...push, event: next, base, previous: current, current }), 'skip');
  }
  assert.throws(() => decide({ ...push, event, ref: 'refs/heads/topic' }));
  assert.throws(() => decide({ ...push, event, head: push.base }));
});

test('reject stale, incomplete, inconsistent and untrusted comparisons', () => {
  for (const override of [{ ref: 'refs/tags/main' }, { ref: 'refs/heads/topic' },
    { repository: 'fork/repo' }, { event: 'pull_request' }, { event: 'workflow_dispatch' },
    { sha: base }, { previous: null }, { base: head, previous: 'wrong' }]) {
    assert.throws(() => decide({ ...push, ...override }));
  }
  assert.throws(() => manifest({ tree: [worker], truncated: true }));
  assert.throws(() => manifest({ tree: [], truncated: false }));
});

test('literal lazy imports only', () => {
  auditSource('test.ts', "import('./runtime')");
  assert.throws(() => auditSource('test.ts', 'import(name)'));
  assert.throws(() => auditSource('test.ts', 'require(name)'));
});

test('main-only build isolates explicitly enabled protected publishers', () => {
  const workflow = parse(readFileSync('.github/workflows/d1-candidate.yml', 'utf8'));
  const upstream = parse(readFileSync('.github/workflows/auto-merge-low-risk.yml', 'utf8'));
  assert.deepEqual(workflow.on.workflow_run, { workflows: [upstream.name], branches: ['main'], types: ['completed'] });
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert(workflow.on.schedule.some(rule => rule.cron));
  assert.deepEqual(Object.keys(workflow.on).sort(), ['push', 'schedule', 'workflow_run']);
  assert.deepEqual(workflow.permissions, { contents: 'read', actions: 'read' });
  assert.deepEqual(workflow.concurrency, { group: 'd1-candidate-main', 'cancel-in-progress': false });
  assert.deepEqual(Object.keys(workflow.jobs), ['check', 'staging', 'production']);
  const { staging, production } = workflow.jobs;
  assert.equal(staging.needs, 'check');
  assert.deepEqual(production.needs, ['check', 'staging']);
  assert.match(production.if, /vars.D1_DELIVERY == 'production' && needs.staging.result == 'success'/);
  assert.match(staging.if, /vars.D1_DELIVERY == 'staging' \|\| vars.D1_DELIVERY == 'production'/);
  for (const [target, job] of Object.entries({ staging, production })) {
    assert.equal(job.environment, 'd1-' + target);
    assert.equal(job['runs-on'], 'ubuntu-24.04');
    assert(!job.uses && !job.permissions && !job.secrets && !job.env);
    assert(job.if.includes("github.repository == 'luminari-gurus/tactics-guru-v2'"));
    assert(job.if.includes("github.ref == 'refs/heads/main'"));
    assert(job.if.includes("github.workflow_ref == 'luminari-gurus/tactics-guru-v2/.github/workflows/d1-candidate.yml@refs/heads/main'"));
    assert(job.if.includes("needs.check.outputs.artifact != ''"));
    const [checkout, setup, download, publish] = job.steps;
    assert.equal(job.steps.length, 4);
    assert.deepEqual(checkout.with, { ref: '${{ github.sha }}', 'persist-credentials': false });
    assert.equal(setup.with['node-version'], '26.12.1');
    assert.match(download.uses, /^actions\/download-artifact@[0-9a-f]{40}$/);
    assert.equal(download.with['artifact-ids'], '${{ needs.check.outputs.artifact }}');
    assert.equal(publish.run, 'node scripts/d1-cd/publish.mjs');
    assert.equal(publish.env.RELEASE_TARGET, target);
    assert.equal(publish.env.D1_REGISTER_SEVEN, '${{ vars.D1_REGISTER_SEVEN }}');
    assert.equal(publish.env.RECEIPT_SHA, '${{ needs.check.outputs.receipt }}');
    const names = ['CF_PUBLISH_TOKEN', 'CF_D1_TOKEN', 'AUTH_SECRET', 'CHECKPOINT_KEY', 'BREVO_API_KEY'];
    if (target === 'staging') names.push('ACCESS_CLIENT_ID', 'ACCESS_CLIENT_SECRET');
    else assert.doesNotMatch(JSON.stringify(job), /ACCESS_CLIENT/);
    for (const name of names) assert.equal(publish.env[name], '${{ secrets.' + name + ' }}');
    assert.equal(JSON.stringify(job).match(/secrets/g)?.length, names.length);
  }
  const job = workflow.jobs.check;
  assert.equal(job['runs-on'], 'ubuntu-24.04');
  assert(!job.environment && !job.permissions);
  const [prior, ...remaining] = job.steps;
  assert.equal(prior.id, 'prior');
  assert.equal(prior.if, "github.event_name == 'workflow_run'");
  const final = remaining.pop();
  assert.equal(final.if, undefined, 'freshness must still be checked on duplicates');
  const archive = remaining.pop();
  assert.equal(archive.id, 'archive');
  assert.match(archive.if, /steps.build.outputs.receipt != '' && .*vars.D1_DELIVERY == 'staging'/);
  assert.match(archive.uses, /^actions\/upload-artifact@[0-9a-f]{40}$/);
  for (const step of remaining) assert.equal(step.if, "steps.prior.outputs.duplicate != 'true'", step.name ?? step.uses);
  const actions = remaining.filter(step => step.uses);
  assert.deepEqual(actions.map(step => step.uses.split('@')[0]), ['actions/checkout', 'actions/setup-node']);
  assert.deepEqual(actions[0].with, { ref: '${{ github.sha }}', 'persist-credentials': false });
  assert.doesNotMatch(JSON.stringify(workflow), /github\.event\.workflow_run|wrangler|deploy/i);
  assert.doesNotMatch(JSON.stringify(job), /secrets/i);
  assert(!workflow.env);
});

test('manifest covers the TypeScript graph before type erasure', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
  const paths = new Set(tracked.filter(relevant));
  // tsc can retain a symlinked PWD while Node reports the physical checkout.
  const root = realpathSync(process.cwd());
  const files = execFileSync(process.execPath, ['node_modules/typescript/bin/tsc',
    '--ignoreConfig', '--noEmit', '--allowJs', '--listFilesOnly', '--moduleResolution', 'bundler',
    '--module', 'esnext', '--target', 'es2022', '--types', 'node', ...entryPoints(paths),
  ], { encoding: 'utf8' }).trim().split(/\r?\n/).map(path => relative(root, realpathSync(path)).replaceAll('\\', '/'));
  for (const path of ['src/terrain/materials.ts', 'src/map/state.ts']) assert(files.includes(path), path);
  // Worktrees can share one installation through a linked node_modules.
  assert.deepEqual(files.filter(path => !/(^|\/)node_modules\//.test(path) && !paths.has(path)), []);
});

test('distinguish bounded history from empty history and never skip on either', () => {
  const eligible = { event: 'schedule', head_repository: { full_name: push.repository }, head_sha: base };
  const history = [...Array(100).fill({ ...eligible, event: 'workflow_dispatch' }), eligible];
  const page = (runs, total = runs.length) => baseline({ total_count: total, workflow_runs: runs });
  assert.equal(page(history.slice(0, 100), history.length), 'incomplete');
  assert.equal(page([], 1), 'incomplete');
  assert.equal(page([]), 'bootstrap');
  assert.equal(page([{ ...eligible, event: 'push' }]), base);
  assert.equal(page(history.slice(1), history.length), base);
  for (const reason of ['bootstrap', 'incomplete']) {
    assert.equal(decide({ ...push, base: reason, previous: null }), 'build');
  }
  assert.throws(() => page([{ ...eligible, head_sha: null }]));
  assert.throws(() => baseline({}));
});

test('CI binds the receipt to the exact main workflow and run attempt', () => {
  const env = {
    GITHUB_WORKFLOW_REF: push.repository + '/.github/workflows/d1-candidate.yml@refs/heads/main',
    GITHUB_WORKFLOW_SHA: head, GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '2',
  };
  assert.equal(workflowIdentity(env, head).attempt, '2');
  assert.throws(() => workflowIdentity(env, base));
  assert.throws(() => workflowIdentity({ ...env, GITHUB_WORKFLOW_REF: 'fork/topic' }, head));
  assert.throws(() => workflowIdentity({ ...env, GITHUB_RUN_ID: '' }, head));
});
