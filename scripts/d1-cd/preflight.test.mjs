import assert from 'node:assert/strict';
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
  queues: { FINISH_QUEUE: name + '/finish' }, services: { MAIL_SINK: name + '/fictional-mail' },
});

test('offline handoff binds both files, main, environment and applied schemas', async t => {
  const main = 'a'.repeat(40);
  const code = 'export default {fetch() {return new Response(null, {status:404})}}';
  const gameSchema = expectedGameMigrations(true).map(path => [path, hash('sha256', path)]);
  const authSchema = 'b'.repeat(64);
  const source = {
    action: 'build', delivery: 'disabled', head: main, inputs: 'c'.repeat(64), worker: hash('sha256', code),
    provenance: { workflow: 'luminari-gurus/tactics-guru-v2/.github/workflows/d1-candidate.yml@refs/heads/main',
      revision: main, run: '11', attempt: '2' },
    runtime: { entry, authSchema, gameSchema, databases: ['AUTH_DB', 'DB'], services: ['MAIL_SINK'],
      queues: ['FINISH_QUEUE'], secrets: ['FIXTURE_SECRET'],
      flags: ['LOCAL_ACCOUNTS', 'PUBLIC_READS', 'ORIGINS', 'FIXTURE_TTL', 'FIXTURE_LINK_TTL'] },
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
  for (const field of ['packageBytes', 'receiptBytes']) {
    await assert.rejects(preflight(expected, { ...evidence, [field]: Buffer.concat([evidence[field], Buffer.of(0)]) }));
  }
  for (const change of [{ environment: 'production' }, { account: 'production/account' },
    { worker: 'production/api' }, { credentialSlot: 'production/publisher' },
    { databases: { ...inventory.databases, DB: 'staging/auth' } }, { services: {} },
    { queues: { FINISH_QUEUE: 'production/finish' } }, { extra: true }, { pending: ['0010'] },
    { authSchema: 'd'.repeat(64) }, { gameSchema: gameSchema.slice(0, -1) }, { gameSchema: [...gameSchema].reverse() }]) {
    await assert.rejects(preflight(expected, { ...evidence, inventory: { ...inventory, ...change } }));
  }

  await t.test('reject a three-field migration even when all three records agree', async () => {
    const malformed = structuredClone(gameSchema);
    malformed.at(-1).push('extra');
    const receipt = JSON.parse(receiptBytes);
    receipt.runtime.gameSchema = malformed;
    const bytes = Buffer.from(JSON.stringify(receipt));
    await assert.rejects(preflight({
      ...expected, receiptSha256: hash('sha256', bytes),
      source: { ...source, runtime: { ...source.runtime, gameSchema: malformed } },
    }, { ...evidence, receiptBytes: bytes, inventory: { ...inventory, gameSchema: malformed } }),
    /Expected a migration path and digest pair/);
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
