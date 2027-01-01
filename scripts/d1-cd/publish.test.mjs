import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';
import { entry, packageWorker } from './package.mjs';
import { publish, schema, target } from './publish.mjs';

const sha = data => hash('sha256', data);
const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const repo = 'luminari-gurus/tactics-guru-v2';
const head = 'a'.repeat(40);
const workflow = repo + '/.github/workflows/d1-candidate.yml@refs/heads/main';
const auth = 'CREATE TABLE session (id TEXT PRIMARY KEY);';
const game = 'CREATE TABLE player (id TEXT PRIMARY KEY);';
const sqlFile = 'candidates/leaderboard-d1/0001-standings.sql';
const runtime = { entry, handlers: 'fetch queue scheduled health-v1',
  authSchema: sha(auth), gameSchema: [[sqlFile, sha(game)]] };
const code = 'export default {fetch(_, {BREVO_API_KEY,BREVO_SENDER_EMAIL,BREVO_SENDER_NAME,BREVO_MODE}){},queue(){},scheduled(){}}';
const staging = { account: '1'.repeat(32), worker: 'api-staging', queue: 'finish-staging',
  queueId: '2'.repeat(32), AUTH_DB: id(1), DB: id(2), origin: 'https://stage.invalid',
  mode: 'sandbox', sender: 'Fixture', from: 'test@example.invalid' };
const env = {
  RELEASE_TARGET: 'staging', D1_DELIVERY: 'staging', D1_TARGETS: JSON.stringify({ staging }),
  D1_APPROVAL: 'staging:' + sha(JSON.stringify(staging)), D1_INITIALIZE: head, D1_ROLLBACK_TO: id(3),
  D1_SCHEMA: sha(JSON.stringify([runtime.authSchema, runtime.gameSchema])),
  GITHUB_SHA: head, GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: repo,
  GITHUB_WORKFLOW_REF: workflow, GITHUB_WORKFLOW_SHA: head, GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1',
  GH_TOKEN: 'fixture', CF_PUBLISH_TOKEN: 'worker-fixture', CF_D1_TOKEN: 'db-fixture',
  AUTH_SECRET: 'fixture-'.repeat(5), CHECKPOINT_KEY: '0'.repeat(64), BREVO_API_KEY: 'fixture',
};

test('release rejects unknown, unapproved and shared targets and destructive schema', () => {
  for (const change of [{ D1_DELIVERY: '' }, { RELEASE_TARGET: 'production' }, { D1_APPROVAL: '' },
    { D1_TARGETS: JSON.stringify({ staging, production: { ...staging, worker: 'api-production',
      queue: 'finish-production' } }) }]) assert.throws(() => target({ ...env, ...change }));
  assert.throws(() => target({ ...env, D1_TARGETS: JSON.stringify({ staging: { ...staging, mode: '' } }) }), /Brevo/);
  assert.throws(() => target({ ...env, D1_TARGETS: JSON.stringify({ staging: { ...staging, from: 'test@invalid' } }) }), /Invalid Brevo sender/);
  assert.throws(() => schema(game + 'DROP TABLE player;'));
  assert.throws(() => schema(game + 'DELETE FROM player;'));
});

test('protected launch against a fake API only', async t => {
  const source = { action: 'build', delivery: 'disabled', head, inputs: 'c'.repeat(64),
    provenance: { workflow, revision: head, run: '42', attempt: '1' }, runtime, worker: sha(code) };
  const { dir } = await packageWorker(code, source);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = { [entry]: '// d1-release: fetch queue scheduled health-v1', [sqlFile]: game,
    'auth.sql': auth, 'receipt.json': readFileSync(join(dir, 'receipt.json')),
    'package.bin': readFileSync(join(dir, 'package.bin')) };
  const read = path => files[path] ?? files[basename(path)];
  const inputs = { ...env, RUNNER_TEMP: dir, RECEIPT_SHA: sha(files['receipt.json']) };
  function fake(options = {}) {
    const writes = [];
    const tables = new Map();
    let active = id(3), message, refs = 0;
    const ok = result => Response.json({ success: true, result });
    async function request(url, { headers, body, redirect }) {
      assert.equal(redirect, 'error');
      if (url.startsWith('https://api.github.com/')) {
        refs++;
        return Response.json({ object: { sha: refs === options.stale ? 'stale' : head } });
      }
      if (url === staging.origin + '/leaderboard/healthz') {
        assert(!headers.Authorization);
        return Response.json({ ok: true, version: active, revision: head,
          environment: options.badHealth ? 'production' : 'staging' });
      }
      assert(url.startsWith('https://api.cloudflare.com/client/v4/accounts/' + staging.account + '/'));
      if (url.endsWith('/query')) {
        assert.equal(headers.Authorization, 'Bearer db-fixture');
        const { sql } = JSON.parse(body);
        if (sql.startsWith('SELECT')) return ok([{ success: true,
          results: options.drift ? [{ name: 'wrong' }] : tables.get(url) ?? [] }]);
        assert.equal(sql, url.includes(staging.DB) ? game : auth);
        writes.push('initialize');
        tables.set(url, schema(sql));
        return ok([{ success: true }]);
      }
      assert.equal(headers.Authorization, 'Bearer worker-fixture');
      if (url.endsWith('/deployments')) {
        if (body) {
          const change = JSON.parse(body);
          active = change.versions[0].version_id;
          message = change.annotations['workers/message'];
          writes.push(active);
          if (options.timeout && active === id(4)) throw Error('Activation timeout');
        }
        return ok({ deployments: [{ versions: [{ version_id: active, percentage: 100 }],
          annotations: { 'workers/message': message } }] });
      }
      if (url.endsWith('/consumers')) return ok([{ type: 'worker', script_name: staging.worker }]);
      if (url.endsWith(staging.queueId)) return ok({ queue_name: staging.queue });
      if (url.endsWith('/schedules')) return ok({ schedules: options.noCron ? [] : [{ cron: '*/5 * * * *' }] });
      assert(url.endsWith('/versions'));
      assert.equal(await body.get('worker.mjs').text(), code);
      const { bindings } = JSON.parse(body.get('metadata'));
      assert.equal(bindings.find(b => b.name === 'FINISH_QUEUE').queue_name, staging.queue);
      assert.equal(bindings.find(b => b.name === 'PUBLIC_READS').json, true);
      assert.equal(bindings.find(b => b.name === 'BREVO_MODE').text, 'sandbox');
      assert.equal(bindings.find(b => b.name === 'BREVO_API_KEY').type, 'secret_text');
      assert(!bindings.some(b => b.name === 'LOCAL_ACCOUNTS'));
      writes.push('upload');
      return ok({ id: id(4) });
    }
    return { writes, run: overrides => publish({ ...inputs, ...overrides }, request, async () => {}, read) };
  }
  const happy = fake();
  await happy.run();
  await assert.rejects(happy.run(), /Duplicate revision/);
  assert.deepEqual(happy.writes, ['initialize', 'initialize', 'upload', id(4)]);
  for (const options of [{ stale: 1 }, { noCron: true }, { drift: true }]) {
    const fixture = fake(options);
    await assert.rejects(fixture.run());
    assert.deepEqual(fixture.writes, []);
  }
  for (const change of [{ BREVO_API_KEY: 'bad key' }, { D1_INITIALIZE: '' }, { D1_SCHEMA: '' }, { RECEIPT_SHA: 'wrong' },
    { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_REF: 'refs/heads/topic' }, { CF_PUBLISH_TOKEN: '' }]) {
    const fixture = fake();
    await assert.rejects(fixture.run(change));
    assert.deepEqual(fixture.writes, []);
  }
  const stale = fake({ stale: 5 });
  await assert.rejects(stale.run(), /Superseded/);
  assert.equal(stale.writes.at(-1), 'upload');
  const ambiguous = fake({ timeout: true });
  await assert.rejects(ambiguous.run(), /Activation timeout/);
  assert.deepEqual(ambiguous.writes.slice(-2), [id(4), id(3)]);
  const rollback = fake({ badHealth: true });
  await assert.rejects(rollback.run(), /health/);
  await assert.rejects(rollback.run(), /quarantined/);
  assert.deepEqual(rollback.writes.slice(-2), [id(4), id(3)]);
  const stop = fake({ badHealth: true });
  await assert.rejects(stop.run({ D1_ROLLBACK_TO: '' }), /health/);
  assert.equal(stop.writes.at(-1), id(4));
  files[entry] = 'local only';
  await assert.rejects(fake().run(), /Local-only/);
});
