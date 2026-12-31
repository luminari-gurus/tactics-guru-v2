import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { relative } from 'node:path';
import { baseline } from './history.mjs';
import { readFileSync, realpathSync } from 'node:fs';
import test from 'node:test';
import { auditSource, decide, entryPoints, manifest, probe, relevant } from './check.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const file = (path, sha = base) => ({ path, sha, type: 'blob', mode: '100644' });
const worker = file('candidates/leaderboard-d1/worker.mjs');
const hash = (...files) => manifest({ tree: [worker, ...files], truncated: false }).hash;
const push = { repository: 'luminari-gurus/tactics-guru-v2', ref: 'refs/heads/main',
  event: 'push', head, sha: head, base, previous: hash(), current: hash() };

test('cover shared inputs, additions, edits, deletes and moves on either tree', () => {
  for (const path of ['src/domain/combat.ts', 'src/content/constants.ts', 'src/map/generate.ts',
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
  assert.equal(decide({ ...push, event, current: hash(file('candidates/leaderboard-auth/worker.mjs')) }), 'skip');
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

test('literal lazy imports only, reject an altered bundle before execution', async () => {
  auditSource('test.ts', "import('./runtime')");
  assert.throws(() => auditSource('test.ts', 'import(name)'));
  assert.throws(() => auditSource('test.ts', 'require(name)'));
  await assert.rejects(probe('throw new Error()', 'wrong'), assert.AssertionError);
});

test('main-only, serialized, read-only workflow has no promotion switch', () => {
  const yaml = readFileSync('.github/workflows/d1-candidate.yml', 'utf8');
  assert.match(yaml, /branches: \[main\]/);
  assert.match(yaml, /schedule:/);
  const upstream = readFileSync('.github/workflows/auto-merge-low-risk.yml', 'utf8').split('\n')[0].slice(6);
  assert(yaml.includes(`workflow_run:\n    workflows: ["${upstream}"]\n    branches: [main]\n    types: [completed]`));
  assert.match(yaml, /ref: \$\{\{ github\.sha \}\}/);
  assert.doesNotMatch(yaml, /github\.event\.workflow_run|download-artifact|workflow_dispatch/);
  assert.match(yaml, /if: github\.event_name == 'workflow_run'/);
  assert.match(yaml, /if \[\[ "\$previous" == "\$GITHUB_SHA" \]\]/);
  assert.equal(yaml.match(/if: steps\.prior\.outputs\.duplicate != 'true'/g)?.length, 4);
  assert.match(yaml, /group: d1-candidate-main\s+cancel-in-progress: false/);
  assert.equal(yaml.match(/git\/ref\/heads\/main/g)?.length, 3);
  assert.match(yaml, /runs\?branch=main&status=success/);
  assert.match(yaml, /persist-credentials: false/);
  assert.doesNotMatch(yaml, /self-hosted|pull_request|secrets\b|environment:|: write|wrangler|deploy/i);
});

test('manifest covers the TypeScript graph before type erasure', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
  const paths = new Set(tracked.filter(relevant));
  // tsc can retain a symlinked PWD while Node reports the physical checkout.
  const root = realpathSync(process.cwd());
  const files = execFileSync('node_modules/.bin/tsc', [
    '--ignoreConfig', '--noEmit', '--allowJs', '--listFilesOnly', '--moduleResolution', 'bundler',
    '--module', 'esnext', '--target', 'es2022', '--types', 'node', ...entryPoints(paths),
  ], { encoding: 'utf8' }).trim().split(/\r?\n/).map(path => relative(root, realpathSync(path)));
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
