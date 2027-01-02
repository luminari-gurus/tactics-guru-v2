import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { rolldown } from 'rolldown';
import { digest } from '../pages-staging/build.mjs';

export const origin = 'https://tactics-guru-v2.pages.dev';
export const routes = { version: 1, include: ['/api/auth', '/api/auth/*', '/leaderboard', '/leaderboard/*'], exclude: [] };

export function modeFor(env, head) {
  assert(env.CF_PAGES_BRANCH);
  const mode = env.D1_PAGES_MODE;
  if (env.CF_PAGES_BRANCH !== 'main') {
    assert(!mode && !env.VITE_D1_ACCOUNT_ORIGIN, 'No D1 previews');
    return 'preview';
  }
  assert.equal(env.CF_PAGES_COMMIT_SHA, head);
  assert(['health', 'active'].includes(mode), 'Explicit production mode required');
  assert.equal(env.APP_ORIGIN, origin);
  assert.equal(env.RELEASE_ENV, 'production');
  assert(!Object.keys(env).some(key => key.startsWith('VITE_LEADERBOARD_') ||
    key === 'VITE_LOCAL_FEAT_PLAYTEST' || key === 'VITE_D1_ACCOUNT_ORIGIN'), 'Remove conflicting build settings');
  return mode;
}

export async function adapter(mode) {
  assert(['health', 'active'].includes(mode));
  const bundle = await rolldown({ input: 'scripts/pages-production/worker.mjs',
    transform: { define: { PRODUCTION_ORIGIN: JSON.stringify(origin), HEALTH_ONLY: String(mode === 'health') } } });
  const { output } = await bundle.generate({ format: 'es' });
  await bundle.close();
  assert.equal(output.length, 1);
  assert(!output[0].imports.length && !output[0].dynamicImports.length);
  return output[0].code;
}

if (import.meta.main) {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const mode = modeFor(process.env, head);
  if (mode !== 'preview') {
    for (const file of ['.env', '.env.local', '.env.production', '.env.production.local']) assert(!existsSync(file));
    if (mode === 'active') process.env.VITE_D1_ACCOUNT_ORIGIN = origin;
  }
  execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
  if (mode !== 'preview') {
    writeFileSync('dist/_worker.js', await adapter(mode), { flag: 'wx' });
    writeFileSync('dist/_routes.json', JSON.stringify(routes), { flag: 'wx' });
    console.log('Production Pages', { head, mode, origin, digest: digest('dist') });
  }
}
