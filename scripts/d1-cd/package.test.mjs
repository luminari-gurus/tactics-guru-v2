import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { relevant } from './check.mjs';
import { packageWorker, qualify, verifyPackage } from './package.mjs';

test('dry-run package matches the approved module and exact checkout', async t => {
  const code = 'export default {fetch() {return new Response("fixture")}};\n';
  const source = {
    head: 'a'.repeat(40), inputs: 'b'.repeat(64), action: 'build',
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
