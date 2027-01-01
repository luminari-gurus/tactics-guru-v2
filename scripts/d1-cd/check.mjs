import { dryRunEvents } from './history.mjs';
import { entry, packageWorker } from './package.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { rolldown, VERSION, RUNTIME_MODULE_ID } from 'rolldown';
import { parseSync, Visitor } from 'rolldown/utils';

const candidate = 'candidates/leaderboard-d1/';
const worker = candidate + 'worker.mjs';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 << 20 });
const digest = data => createHash('sha256').update(data).digest('hex');

// Same conservative boundary on both trees, including removed files and type-only inputs.
// Every runtime module must also pass the graph audit below.
export function relevant(path) {
  return !path.endsWith('.md') && (
    path.startsWith(candidate) || path.startsWith('candidates/leaderboard-auth/') || path.startsWith('scripts/d1-cd/') ||
    path === '.github/workflows/d1-candidate.yml' || path === '.github/workflows/d1-publish.yml' ||
    /^src\/(content|domain|server|geometry)\//.test(path) ||
    /^src\/map\/(biomes|generate|movement|state)\.ts$/.test(path) ||
    path === 'src/terrain/materials.ts' ||
    /^(package(-lock)?\.json|npm-shrinkwrap\.json|\.npmrc|\.node-version|\.nvmrc|tsconfig.*\.json|vite.*\.config\.ts|wrangler\.(jsonc?|toml)|cloudflare\.config\.ts)$/.test(path)
  );
}

export function manifest({ tree, truncated }) {
  assert.equal(truncated, false, 'Incomplete Git tree');
  const files = tree.filter(f => f.type !== 'tree' && relevant(f.path)).map(({path, mode, sha}) => {
    assert.match(mode, /^100(644|755)$/);
    assert.match(sha, /^[0-9a-f]{40}$/);
    return [path, mode, sha];
  }).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  assert(files.some(([path]) => path === worker), 'Missing candidate');
  return { paths: new Set(files.map(([path]) => path)), hash: digest(JSON.stringify(files)) };
}

const freshBuild = base => base === 'bootstrap' || base === 'incomplete';

export function decide({ repository, ref, event, sha, head, base, previous, current }) {
  assert.equal(repository, 'luminari-gurus/tactics-guru-v2');
  assert.equal(ref, 'refs/heads/main');
  assert(dryRunEvents.includes(event));
  assert.match(sha, /^[0-9a-f]{40}$/);
  assert.equal(head, sha, 'Wrong checkout');
  if (freshBuild(base)) return 'build';
  assert.match(base, /^[0-9a-f]{40}$/);
  assert(previous && current);
  if (base === sha) assert.equal(previous, current);
  return previous === current ? 'skip' : 'build';
}

export function auditSource(id, code) {
  const { program, errors } = parseSync(id, code);
  assert.equal(errors.length, 0, id);
  new Visitor({
    ImportExpression(node) {
      assert.equal(node.source.type, 'Literal', 'Undeclared dynamic import in ' + id);
    },
    CallExpression(node) {
      assert.notEqual(node.callee.name, 'require', 'Declare CommonJS inputs in ' + id);
    },
  }).visit(program);
}

export function entryPoints(paths) {
  const entries = [...paths].filter(path => path.startsWith(candidate) &&
    path.endsWith('.mjs') && !/(\.test|Fixture|Child)\.mjs$/.test(path));
  return [...entries, entry, 'src/server/leaderboard/main.ts'];
}

async function bundle(input, paths) {
  const build = await rolldown({
    input, platform: 'neutral', external: (id, importer) => /^(node:|cloudflare:)/.test(id) ||
      (importer === join(process.cwd(), entry) && ['better-auth', 'better-auth/plugins/magic-link'].includes(id)),
    onLog(level, log, forward) {
      if (level === 'warn') throw Error(log.message);
      forward(level, log);
    },
    plugins: [{
      name: 'check-d1-inputs',
      transform(code, id) {
        if (id === RUNTIME_MODULE_ID) return;
        assert(paths.has(relative(process.cwd(), id)), 'Untracked D1 input ' + id);
        if (/\.[cm]?[jt]sx?$/.test(id)) auditSource(id, code);
      },
    }],
  });
  try {
    return (await build.generate({ format: 'es' })).output;
  } finally {
    await build.close();
  }
}

export function workflowIdentity(env, head) {
  const { GITHUB_WORKFLOW_REF: workflow, GITHUB_WORKFLOW_SHA: revision,
    GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt } = env;
  assert.equal(workflow, 'luminari-gurus/tactics-guru-v2/.github/workflows/d1-candidate.yml@refs/heads/main');
  assert.equal(revision, head, 'Workflow must match the checked-out revision');
  assert.match(run, /^[1-9]\d*$/);
  assert.match(attempt, /^[1-9]\d*$/);
  return { workflow, revision, run, attempt };
}

async function main() {
  assert.equal(process.version, 'v26.12.1');
  assert.equal(VERSION, '1.2.19');
  const head = git('rev-parse', 'HEAD').trim();
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '', 'Use a clean checkout');
  const tree = git('ls-tree', '-rz', head).split('\0').filter(Boolean).map(entry => {
    const [mode, type, sha] = entry.slice(0, entry.indexOf('\t')).split(' ');
    return { mode, type, sha, path: entry.slice(entry.indexOf('\t') + 1) };
  });
  const { hash: current, paths } = manifest({ tree, truncated: false });
  let action = 'build', provenance = null;
  if (process.argv.includes('--ci')) {
    const { GITHUB_REPOSITORY: repository, GITHUB_REF: ref, GITHUB_EVENT_NAME: event,
      GITHUB_SHA: sha, D1_BASE: base, RUNNER_TEMP } = process.env;
    provenance = workflowIdentity(process.env, head);
    const previous = freshBuild(base) ? null :
      manifest(JSON.parse(readFileSync(join(RUNNER_TEMP, 'previous.json'), 'utf8'))).hash;
    action = decide({ repository, ref, event, sha, head, base, previous, current });
  }
  const receipt = { action, head, provenance, inputs: current, delivery: 'disabled' };
  // Audit even on skips, so a new resolution outside the boundary fails closed.
  await bundle(entryPoints(paths), paths);
  if (action === 'build') {
    const { combined } = await import('./combined.mjs');
    const { code, runtime, authSql } = await combined(paths, auditSource);
    receipt.worker = digest(code);
    receipt.runtime = runtime;
    console.error('Schema approval digest:', digest(JSON.stringify([runtime.authSchema, runtime.gameSchema])));
    if (process.argv.includes('--package')) {
      const result = await packageWorker(code, receipt);
      console.error('Local package directory:', result.dir);
      if (provenance && process.env.GITHUB_OUTPUT) {
        writeFileSync(join(result.dir, 'auth.sql'), authSql, { flag: 'wx' });
        const receipt = digest(readFileSync(join(result.dir, 'receipt.json')));
        appendFileSync(process.env.GITHUB_OUTPUT, `directory=${result.dir}\nreceipt=${receipt}\n`);
      }
      console.log(JSON.stringify(result.receipt));
      return;
    }
  }
  console.log(JSON.stringify(receipt));
}

if (import.meta.main) await main();
