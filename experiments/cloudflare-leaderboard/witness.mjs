import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { fixtures } from './model.mjs';
import { reference } from './reference.mjs';

const { Miniflare } = createRequire(join(process.env.MF_ROOT, 'package.json'))('miniflare');
const dir = await mkdtemp(join(tmpdir(), 'fictional-boards-'));
const oracle = reference();
const engines = ['do', 'd1'];

async function runtime(run) {
  const mf = new Miniflare({
    host: '127.0.0.1', port: 0, cf: false, modules: true,
    scriptPath: fileURLToPath(new URL('./worker.mjs', import.meta.url)),
    compatibilityDate: '2026-07-01',
    outboundService: () => new Response(null, { status: 403 }),
    durableObjects: { BOARDS: { className: 'Board', useSQLite: true } },
    durableObjectsPersist: join(dir, 'objects'),
    d1Databases: { DB: 'fictional' }, d1Persist: join(dir, 'd1'),
  });
  async function call(path, method = 'GET', status = 200) {
    const response = await mf.dispatchFetch('https://fictional.invalid/' + path, { method });
    if (status === 404) return assert.equal(response.status, status);
    if (!response.ok) throw Error(path + ' ' + await response.text());
    return response.json();
  }
  try {
    await run(call);
  } finally {
    await mf.dispose();
  }
}

async function compare(call) {
  for (const engine of engines) {
    for (const board of [undefined, 'moon', 'sun', 'future']) {
      assert.deepEqual(await call(board ? engine + '/' + board : engine), oracle.read(board));
    }
  }
}

async function benchmark(call) {
  for (let round = 1; round <= 3; round++) {
    for (const engine of round % 2 ? engines : [...engines].reverse()) {
      for (const operation of ['read', 'repeat']) {
        const read = operation === 'read';
        const expected = read ? oracle.read() : { runId: 'b', status: 'verified' };
        const samples = [];
        for (let i = -10; i < 100; i++) {
          const start = performance.now();
          const actual = read ? await call(engine) : await call(engine + '/moon/0', 'POST');
          const elapsed = performance.now() - start;
          assert.deepEqual(actual, expected);
          if (i >= 0) samples.push(elapsed);
        }
        samples.sort((a, b) => a - b);
        console.log(round, engine, operation, 'p50/p95 ms', samples[49].toFixed(3), samples[94].toFixed(3));
      }
    }
  }
}

try {
  await runtime(async call => {
    await call('init', 'POST');
    await compare(call);
    for (const engine of engines) {
      await call(engine + '/moon/999', 'POST', 404);
      await call(engine + '/future/0', 'POST', 404);
    }
    for (const board of ['moon', 'sun']) {
      const count = board === 'moon' ? fixtures.length : 1;
      for (let i = 0; i < count; i++) {
        oracle.finish(board, i);
        for (const engine of engines) {
          const receipt = await call(engine + '/' + board + '/' + i, 'POST');
          assert.deepEqual(receipt, { runId: fixtures[i].id, status: 'verified' });
        }
        if (i === 0) {
          for (const engine of engines) {
            assert.deepEqual(await call(engine + '/' + board + '/0', 'POST'), { runId: 'b', status: 'verified' });
          }
        }
        if (i < 10) await compare(call);
      }
      await compare(call);
    }
  });
  await runtime(async call => {
    await compare(call);
    console.log('Worker parity before and after restart passed');
    await benchmark(call);
    await compare(call);
  });
} finally {
  oracle.close();
  await rm(dir, { recursive: true, force: true });
}
