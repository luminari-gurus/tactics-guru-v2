import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rolldown } from 'rolldown';
import { exactOrigin } from '../../candidates/leaderboard-auth/pages.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sha = data => hash('sha256', data);

export function checkSource(origin, revision) {
  assert(exactOrigin(origin) && !origin.includes('*'), 'Expected exact HTTPS staging origin');
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.equal(git('rev-parse', 'HEAD'), revision, 'Wrong revision');
  assert(!git('status', '--porcelain', '--untracked-files=all'), 'Clean checkout required');
  for (const file of ['.env', '.env.local', '.env.production', '.env.production.local']) {
    assert(!existsSync(file), 'Use a clean build without Vite env files');
  }
}

export function digest(directory) {
  const files = [];
  for (const path of readdirSync(directory, { recursive: true }).sort()) {
    const file = join(directory, path);
    const stat = lstatSync(file);
    if (stat.isDirectory()) continue;
    assert(stat.isFile() && !path.endsWith('.map'), 'Unexpected output');
    files.push([path, sha(readFileSync(file))]);
  }
  return sha(JSON.stringify(files));
}

if (import.meta.main) {
  const [origin, revision] = process.argv.slice(2);
  assert.equal(process.version, 'v26.12.1');
  checkSource(origin, revision);
  const root = mkdtempSync(join(tmpdir(), 'pages-stage-'));
  const out = join(root, 'site');
  execFileSync('npm', ['run', 'build', '--', '--outDir', out, '--base', '/'], {
    stdio: 'inherit',
    env: { PATH: process.env.PATH, HOME: root, npm_config_offline: 'true', VITE_D1_ACCOUNT_ORIGIN: origin },
  });
  const bundle = await rolldown({ input: 'scripts/pages-staging/worker.mjs',
    transform: { define: { STAGING_ORIGIN: JSON.stringify(origin) } } });
  const { output } = await bundle.generate({ format: 'es' });
  await bundle.close();
  assert.equal(output.length, 1);
  const [worker] = output;
  assert(!worker.imports.length && !worker.dynamicImports.length);
  const routes = { version: 1, include: ['/api/auth', '/api/auth/*', '/leaderboard', '/leaderboard/*'], exclude: [] };
  for (const [path, text] of [['_worker.js', worker.code], ['_routes.json', JSON.stringify(routes)]]) {
    writeFileSync(join(out, path), text, { flag: 'wx' });
  }
  checkSource(origin, revision);
  const receipt = { target: 'staging', revision, tree: git('rev-parse', 'HEAD^{tree}'), origin, digest: digest(out) };
  writeFileSync(join(root, 'receipt.json'), JSON.stringify(receipt) + '\n');
  execFileSync(process.execPath, ['--test', 'scripts/pages-staging/package.test.mjs'], {
    stdio: 'inherit', env: { PATH: process.env.PATH, HOME: root, SITE: out, ORIGIN: origin, REVISION: revision },
  });
  console.log('Staging package', root, receipt);
}
