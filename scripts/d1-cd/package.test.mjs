import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { relevant } from './check.mjs';
import { checkInputs, gameMigrations } from './combined.mjs';
import { entry, packageWorker, qualify, verifyPackage } from './package.mjs';

test('dry-run package matches the approved module and exact checkout', async t => {
  const code = 'export default {fetch() {return new Response("fixture")}};\n';
  const source = {
    head: 'a'.repeat(40), inputs: 'b'.repeat(64), action: 'build',
    runtime: { entry, authSchema: 'c'.repeat(64) },
    delivery: 'disabled', worker: hash('sha256', code),
  };
  const { dir, receipt } = await packageWorker(code, source);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(readdirSync(dir).sort(), ['package.bin', 'receipt.json']);
  const bytes = readFileSync(join(dir, 'package.bin'));
  const saved = JSON.parse(readFileSync(join(dir, 'receipt.json')));
  assert.deepEqual(saved, receipt);
  await verifyPackage(bytes, saved, source);
  await assert.rejects(verifyPackage(Buffer.concat([bytes, Buffer.of(0)]), saved, source), /digest/);
  assert.deepEqual(saved.metadata.compatibility_flags, ['nodejs_compat']);
  await assert.rejects(verifyPackage(bytes, saved, { ...source, runtime: { entry, authSchema: 'wrong' } }));
  await assert.rejects(verifyPackage(bytes, saved, { ...source, head: 'c'.repeat(40) }));
  await assert.rejects(verifyPackage(bytes, saved, { ...source, inputs: 'c'.repeat(64) }));
  await assert.rejects(verifyPackage(bytes, { ...saved, config: { ...saved.config, routes: ['*'] } }, source));
  await assert.rejects(qualify(bytes, { ...source, delivery: 'enabled' }));
  const edit = (from, to) => {
    assert(bytes.includes(from));
    return Buffer.from(bytes.toString().replace(from, to));
  };
  await assert.rejects(qualify(edit('fixture', 'altered'), source), /differs from probe/);
  await assert.rejects(qualify(edit('"bindings":[]', '"bindings":[{"name":"DB"}]'), source));
  await assert.rejects(qualify(edit('2026-07-01', '2026-07-02'), source));
  await assert.rejects(qualify(edit('name="metadata"', 'name="worker.mjs"'), source));
});

test('packaging toolchain and policy participate in change detection', () => {
  for (const file of ['package.json', 'package-lock.json', 'package.mjs']) {
    assert(relevant('scripts/d1-cd/' + file));
  }
});

test('standings alone and untracked or unlocked combined inputs fail qualification', () => {
  const game = 'candidates/leaderboard-d1/';
  const auth = 'candidates/leaderboard-auth/node_modules/better-auth/dist/';
  const paths = new Set([entry, game + 'accountWorker.mjs', game + 'identity.mjs', game + 'worker.mjs']);
  const inputs = Object.fromEntries([...paths, auth + 'auth/full.mjs', auth + 'plugins/magic-link/index.mjs']
    .map(path => [path, { bytesInOutput: 1 }]));
  const output = { entryPoint: entry, inputs, imports: [] };
  const meta = { inputs, outputs: { 'worker.mjs': output } };
  const lock = { 'node_modules/better-auth': { integrity: 'fixture' } };
  checkInputs(meta, paths, lock);
  assert.throws(() => checkInputs(meta, paths, {}), /Unlocked/);
  assert.throws(() => checkInputs(meta, new Set(), lock), /Undeclared/);
  output.inputs = { [game + 'worker.mjs']: { bytesInOutput: 1 } };
  assert.throws(() => checkInputs(meta, paths, lock), /Missing runtime/);
});

test('logout cleanup must ship together with its exact game migration', () => {
  const game = 'candidates/leaderboard-d1/';
  const logout = 'candidates/leaderboard-auth/logout.mjs';
  const migration = game + '0010-provider-logout.sql';
  const prior = ['0001-standings', '0002-personal', '0003-alias', '0004-attempts', '0005-issuance',
    '0006-finish', '0007-processing', '0008-sweep', '0009-accounts'].map(name => game + name + '.sql');
  const inputs = { [logout]: { bytesInOutput: 1 } };
  const current = new Set([...prior, logout, migration]);
  assert.deepEqual(gameMigrations(new Set(prior), {}), prior);
  assert.deepEqual(gameMigrations(current, inputs), [...prior, migration]);
  assert.throws(() => gameMigrations(new Set([...prior, migration]), {}));
  assert.throws(() => gameMigrations(new Set([...prior, logout]), inputs));
  assert.throws(() => gameMigrations(current, { [logout]: { bytesInOutput: 0 } }));
  assert.throws(() => gameMigrations(new Set([...prior, logout, game + '0010-other.sql']), inputs));
  assert.throws(() => gameMigrations(new Set([...current, game + '0011-extra.sql']), inputs));
  const inventory = game + 'inventory.mjs', schema = game + '0011-inventory.sql';
  const bundled = { ...inputs, [inventory]: { bytesInOutput: 1 } };
  const next = new Set([...current, inventory, schema]);
  assert.deepEqual(gameMigrations(next, bundled), [...prior, migration, schema]);
  assert.throws(() => gameMigrations(next, inputs));
  assert.throws(() => gameMigrations(new Set([...current, inventory]), bundled));
  assert.throws(() => gameMigrations(new Set([...current, schema]), inputs));
});
