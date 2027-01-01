import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { getMigrations } from 'better-auth/db/migration';

const tooling = createRequire(join(process.env.MF_ROOT, 'package.json'));
const { Miniflare } = tooling('miniflare');
const { buildSync } = tooling('esbuild');
const script = buildSync({ entryPoints: ['worker.mjs'], format: 'esm', bundle: true, write: false,
  platform: 'node', external: ['node:*'], conditions: ['workerd'] }).outputFiles[0].text;
const origin = 'https://game.invalid';
const base = origin + '/api/auth/';

export async function localWorker(t) {
  const mailbox = [], outbound = [];
  const options = {
    modules: [{ type: 'ESModule', path: 'local.mjs', contents: script }], cf: false, compatibilityDate: '2026-07-01', compatibilityFlags: ['nodejs_compat'],
    d1Databases: { AUTH_DB: 'auth', DB: 'game' },
    bindings: { FIXTURE_SECRET: randomBytes(48).toString('base64url') },
    serviceBindings: { MAIL_SINK: async request => {
      mailbox.push(await request.json());
      return new Response(null, { status: 204 });
    } },
    outboundService: () => { outbound.push(true); return new Response(null, { status: 403 }); },
  };
  const mf = new Miniflare(options);
  t.after(() => mf.dispose());
  assert.equal((await mf.dispatchFetch(base + 'get-session')).status, 404);
  assert.equal((await mf.dispatchFetch(origin + '/leaderboard/account/session')).status, 404);
  options.bindings.LOCAL_ACCOUNTS = true;
  await mf.setOptions(options);
  const game = await mf.getD1Database('DB');
  for (const migration of ['0001-standings', '0002-personal', '0003-alias', '0004-attempts',
    '0005-issuance', '0006-finish', '0007-processing', '0008-sweep', '0009-accounts', '0010-provider-logout']) {
    const sql = await readFile(new URL('../leaderboard-d1/' + migration + '.sql', import.meta.url), 'utf8');
    await game.batch(sql.split(/;(?=\s*$)/m).filter(s => s.trim()).map(s => game.prepare(s)));
  }
  assert.equal((await mf.dispatchFetch(origin + '/leaderboard/standings')).status, 503);
  const database = await mf.getD1Database('AUTH_DB');
  const { runMigrations } = await getMigrations({ database, advanced: { database: { generateId: 'uuid' } } });
  await runMigrations();
  return { mf, game, database, mailbox, outbound, options };
}
