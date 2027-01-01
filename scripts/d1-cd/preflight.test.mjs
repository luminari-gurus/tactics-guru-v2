import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { expectedGameMigrations } from './combined.mjs';
import { entry, packageWorker } from './package.mjs';
import { preflight } from './preflight.mjs';

const target = name => ({
  environment: name, account: name + '/account', worker: name + '/api', credentialSlot: name + '/publisher',
  databases: { AUTH_DB: name + '/auth', DB: name + '/game' },
  queues: { FINISH_QUEUE: name + '/finish' }, services: {}, versionMetadata: 'VERSION_METADATA',
});

test('offline handoff binds both files, main, environment and applied schemas', async t => {
  const main = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const code = 'export default {fetch() {return new Response(null, {status:404})}}';
  const gameSchema = expectedGameMigrations(true, true).map(path => [path, hash('sha256', readFileSync(path))]);
  const authSchema = 'b'.repeat(64);
  const source = {
    action: 'build', delivery: 'disabled', head: main, inputs: 'c'.repeat(64), worker: hash('sha256', code),
    provenance: { workflow: 'luminari-gurus/tactics-guru-v2/.github/workflows/d1-candidate.yml@refs/heads/main',
      revision: main, run: '11', attempt: '2' },
    runtime: { entry, authSchema, gameSchema, databases: ['AUTH_DB', 'DB'], services: [],
      inventory: true, handlers: 'fetch queue scheduled health-v1', versionMetadata: 'VERSION_METADATA',
      queues: ['FINISH_QUEUE'], secrets: ['AUTH_SECRET', 'CHECKPOINT_KEY', 'BREVO_API_KEY'],
      flags: ['RELEASE_ENV', 'RELEASE_SHA', 'APP_ORIGIN', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME', 'BREVO_MODE',
        'PUBLIC_READS', 'RANKED_ADMISSIONS'] },
  };
  const { dir } = await packageWorker(code, source);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const packageBytes = readFileSync(join(dir, 'package.bin'));
  const receiptBytes = readFileSync(join(dir, 'receipt.json'));
  const packageSha256 = hash('sha256', packageBytes), receiptSha256 = hash('sha256', receiptBytes);
  const expected = { environment: 'staging', main, source, packageSha256, receiptSha256 };
  const inventory = { ...target('staging'), authSchema, gameSchema, pending: [] };
  const evidence = { inventory, packageBytes, receiptBytes };
  assert.equal((await preflight(expected, evidence)).delivery, 'disabled');

  for (const change of [{ environment: 'dev' }, { main: 'd'.repeat(40) }, { receiptSha256: '' },
    { packageSha256: '' }, { source: { ...source, provenance: null } },
    { source: { ...source, provenance: { ...source.provenance, attempt: '1' } } }]) {
    await assert.rejects(preflight({ ...expected, ...change }, evidence));
  }
  const stale = 'd'.repeat(40);
  await assert.rejects(preflight({ ...expected, main: stale, source: { ...source, head: stale } }, evidence), /Wrong checkout/);
  for (const field of ['packageBytes', 'receiptBytes']) {
    await assert.rejects(preflight(expected, { ...evidence, [field]: Buffer.concat([evidence[field], Buffer.of(0)]) }));
  }
  for (const change of [{ environment: 'production' }, { account: 'production/account' },
    { worker: 'production/api' }, { credentialSlot: 'production/publisher' },
    { databases: { ...inventory.databases, DB: 'staging/auth' } }, { services: { MAIL_SINK: 'fixture' } },
    { queues: { FINISH_QUEUE: 'production/finish' } }, { extra: true }, { pending: ['0011'] },
    { authSchema: 'd'.repeat(64) }, { gameSchema: gameSchema.slice(0, -1) }, { gameSchema: [...gameSchema].reverse() }]) {
    await assert.rejects(preflight(expected, { ...evidence, inventory: { ...inventory, ...change } }));
  }

  await t.test('reject invalid release records even when all supplied copies agree', async () => {
    assert.equal(gameSchema.length, 11);
    const extra = structuredClone(gameSchema);
    extra.at(-1).push('extra');
    const wrong = structuredClone(gameSchema);
    wrong.at(-1)[1] = '0'.repeat(64);
    for (const change of [{ gameSchema: extra }, { gameSchema: wrong }, { gameSchema: gameSchema.slice(0, -1) },
      { gameSchema: [...gameSchema].reverse() }, { inventory: false }, { versionMetadata: 'other' },
      { secrets: ['FIXTURE_SECRET'] }, { services: ['MAIL_SINK'] }, { handlers: 'fetch' }, { flags: ['LOCAL_ACCOUNTS'] }]) {
      const runtime = { ...source.runtime, ...change };
      const bytes = Buffer.from(JSON.stringify({ ...JSON.parse(receiptBytes), runtime }));
      await assert.rejects(preflight({
        ...expected, receiptSha256: hash('sha256', bytes), source: { ...source, runtime },
      }, { ...evidence, receiptBytes: bytes, inventory: { ...inventory, gameSchema: runtime.gameSchema } }));
    }
  });

  const production = { ...expected, environment: 'production' };
  const prodEvidence = { ...evidence, inventory: { ...inventory, ...target('production') } };
  await assert.rejects(preflight(production, prodEvidence));
  const staging = { target: target('staging'), main, receiptSha256, packageSha256,
    health: 'passed', rollbackDrill: 'passed' };
  await assert.rejects(preflight(production, { ...prodEvidence, staging }));
  assert.equal((await preflight({ ...production, staging }, prodEvidence)).delivery, 'disabled');
  for (const change of [{ target: target('production') }, { packageSha256: 'other' },
    { health: 'failed' }, { rollbackDrill: 'missing' }]) {
    await assert.rejects(preflight({ ...production, staging: { ...staging, ...change } }, prodEvidence));
  }
});
