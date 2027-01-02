import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { buildSync, version } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { config, entry } from './package.mjs';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';

const auth = 'candidates/leaderboard-auth/';
const game = 'candidates/leaderboard-d1/';
const sha = data => hash('sha256', data);
const required = [entry, game + 'worker.mjs', game + 'accountWorker.mjs', game + 'identity.mjs',
  auth + 'node_modules/better-auth/dist/auth/full.mjs',
  auth + 'node_modules/better-auth/dist/plugins/magic-link/index.mjs'];

export function checkInputs(meta, paths, packages) {
  const [output] = Object.values(meta.outputs);
  assert.equal(output.entryPoint, entry);
  for (const path of required) assert(output.inputs[path]?.bytesInOutput > 0, 'Missing runtime code ' + path);
  for (const path of Object.keys(meta.inputs)) {
    if (paths.has(path)) continue;
    assert(path.startsWith(auth + 'node_modules/'), 'Undeclared module ' + path);
    const key = path.slice(auth.length).match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)[0];
    assert(packages[key]?.integrity, 'Unlocked dependency ' + key);
  }
  for (const item of output.imports) assert.match(item.path, /^node:/);
}

// Run the very bytes sent to Wrangler. No mail, credentials, migrations or open routes.
async function smoke(code) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [{ type: 'ESModule', path: config.main, contents: code }],
    cf: false, compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    d1Databases: ['AUTH_DB', 'DB'], outboundService: () => new Response(null, { status: 403 }),
  }));
  try {
    const request = path => mf.dispatchFetch('https://game.invalid' + path);
    for (const path of ['/api/auth/get-session', '/leaderboard/account/session', '/leaderboard/healthz']) {
      assert.equal((await request(path)).status, 404, path);
    }
    const closed = await request('/leaderboard/standings');
    assert.equal(closed.status, 503);
    assert.deepEqual(await closed.json(), { error: 'publicLeaderboardClosed' });
    const { getMigrations } = createRequire(resolve(entry))('better-auth/db/migration');
    const plan = await getMigrations({ database: await mf.getD1Database('AUTH_DB'),
      advanced: { database: { generateId: 'uuid' } } });
    const sql = await plan.compileMigrations();
    assert(sql.includes('create table "session"'));
    return sql;
  } finally {
    await mf.dispose();
  }
}

export function expectedGameMigrations(withLogout, withInventory) {
  const expected = ['0001-standings', '0002-personal', '0003-alias', '0004-attempts', '0005-issuance',
    '0006-finish', '0007-processing', '0008-sweep', '0009-accounts'];
  if (withLogout) expected.push('0010-provider-logout');
  if (withInventory) {
    assert(withLogout);
    expected.push('0011-inventory');
  }
  return expected.map(name => game + name + '.sql');
}

// Accept the old Worker only with the original schema. The logout handler and
// its game-side retry table must enter the packaged runtime together.
export function gameMigrations(paths, inputs) {
  const migrations = [...paths].filter(path => path.startsWith(game) && path.endsWith('.sql')).sort();
  const logout = auth + 'logout.mjs';
  assert.equal(inputs[logout]?.bytesInOutput > 0, paths.has(logout), 'Logout module missing from runtime or manifest');
  const inventory = game + 'inventory.mjs';
  assert.equal(inputs[inventory]?.bytesInOutput > 0, paths.has(inventory), 'Inventory module missing from runtime or manifest');
  assert.deepEqual(migrations, expectedGameMigrations(paths.has(logout), paths.has(inventory)));
  return migrations;
}

export async function combined(paths, auditSource) {
  assert.equal(version, '0.28.2');
  const lock = readFileSync(auth + 'package-lock.json');
  const { packages } = JSON.parse(lock);
  const betterAuth = packages['node_modules/better-auth'].version;
  assert.equal(betterAuth, JSON.parse(readFileSync(auth + 'node_modules/better-auth/package.json')).version);
  const { outputFiles, metafile } = buildSync({
    entryPoints: [entry], format: 'esm', bundle: true, write: false, metafile: true,
    platform: 'node', external: ['node:*'], conditions: ['workerd'],
    // Fold the adapter's constant nodeSqlite specifier before auditing dynamic imports.
    minifySyntax: true,
  });
  assert.equal(outputFiles.length, 1);
  checkInputs(metafile, paths, packages);
  const code = outputFiles[0].text;
  auditSource(entry, code);
  const [output] = Object.values(metafile.outputs);
  const migrations = gameMigrations(paths, output.inputs);
  const authSql = await smoke(code);
  const release = /^\/\/ d1-release: fetch queue scheduled health-v1$/m.test(readFileSync(entry, 'utf8'));
  if (release) {
    for (const path of [auth + 'release.mjs', game + 'jobs.mjs']) {
      assert(output.inputs[path]?.bytesInOutput > 0, 'Missing release module ' + path);
    }
  }
  const runtime = {
    entry, betterAuth, lock: sha(lock), esbuild: version, conditions: ['workerd'],
    gameSchema: migrations.map(path => [path, sha(readFileSync(path))]),
    authSchema: sha(authSql),
    databases: ['AUTH_DB', 'DB'], queues: ['FINISH_QUEUE'],
    inventory: output.inputs[game + 'inventory.mjs']?.bytesInOutput > 0,
    ...(release ? {
      board: productionFeatBoard,
      handlers: 'fetch queue scheduled health-v1', versionMetadata: 'VERSION_METADATA', services: [],
      secrets: ['AUTH_SECRET', 'CHECKPOINT_KEY', 'BREVO_API_KEY'],
      flags: ['RELEASE_ENV', 'RELEASE_SHA', 'APP_ORIGIN', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME', 'BREVO_MODE', 'PUBLIC_READS', 'RANKED_ADMISSIONS'],
    } : {
      services: ['MAIL_SINK'], secrets: ['FIXTURE_SECRET'],
      flags: ['LOCAL_ACCOUNTS', 'PUBLIC_READS', 'ORIGINS', 'FIXTURE_TTL', 'FIXTURE_LINK_TTL'],
    }),
  };
  return { code, runtime, authSql };
}
