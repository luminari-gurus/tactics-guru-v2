import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const version = '4.177.0';
export const entry = 'candidates/leaderboard-auth/worker.mjs';
export const config = Object.freeze({
  compatibility_flags: Object.freeze(['nodejs_compat']),
  name: 'd1-package-check', main: 'worker.mjs', compatibility_date: '2026-07-01',
  workers_dev: false, preview_urls: false, find_additional_modules: false,
});
const sha256 = bytes => hash('sha256', bytes);

// The pinned CLI writes a multipart upload body, including a random boundary.
// Qualify only a locally built, single ESM module with the dry-run defaults.
export async function qualify(bytes, source) {
  assert.equal(source.delivery, 'disabled');
  assert.equal(source.action, 'build');
  assert.match(source.head, /^[a-f0-9]{40}$/);
  assert.match(source.inputs, /^[a-f0-9]{64}$/);
  const first = bytes.subarray(0, bytes.indexOf('\r\n')).toString();
  assert.match(first, /^------formdata-undici-\d+$/);
  const boundary = first.slice(2);
  const form = await new Response(bytes, {
    headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary },
  }).formData();
  assert.deepEqual([...form.keys()], ['metadata', config.main]);
  const metadata = JSON.parse(form.get('metadata'));
  assert.deepEqual(metadata, {
    main_module: config.main, bindings: [], compatibility_date: config.compatibility_date,
    compatibility_flags: config.compatibility_flags, keep_bindings: ['secret_text', 'secret_key'],
  });
  const module = form.get(config.main);
  assert.equal(module.name, config.main);
  assert.equal(module.type, 'application/javascript+module');
  assert.equal(sha256(await module.bytes()), source.worker, 'Packaged Worker differs from probe');
  return {
    ...source, wrangler: version, config, metadata,
    multipart: { boundary, sha256: sha256(bytes), size: bytes.length },
  };
}

// Supply the expected checkout identity and a receipt from a trusted channel.
export async function verifyPackage(bytes, receipt, source) {
  assert.equal(sha256(bytes), receipt.multipart.sha256, 'Package digest mismatch');
  assert.deepEqual(await qualify(bytes, source), receipt);
}

export async function packageWorker(code, source) {
  const tool = join(import.meta.dirname, 'node_modules/wrangler');
  assert.equal(JSON.parse(readFileSync(join(tool, 'package.json'))).version, version);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'd1-check-')));
  const scratch = join(dir, 'build');
  try {
    mkdirSync(scratch);
    writeFileSync(join(scratch, config.main), code);
    writeFileSync(join(scratch, 'wrangler.json'), JSON.stringify(config));
    // No inherited credentials or user profile. Keep Node network permission off.
    execFileSync(process.execPath, [
      '--permission', '--allow-fs-read=*', '--allow-fs-write=' + dir, '--allow-worker',
      '--allow-child-process', join(tool, 'wrangler-dist/cli.js'),
      'deploy', '--dry-run', '--no-autoconfig', '--no-bundle',
      '--config', 'wrangler.json', '--outfile', '../package.bin',
    ], {
      cwd: scratch, timeout: 60000,
      env: { HOME: scratch, TMPDIR: scratch, CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
    });
    rmSync(scratch, { recursive: true });
    chmodSync(join(dir, 'package.bin'), 0o400);
    const receipt = await qualify(readFileSync(join(dir, 'package.bin')), source);
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o400 });
    return { dir, receipt };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
