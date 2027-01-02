import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';
import { entry, packageWorker } from './package.mjs';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';
import { publish, schema, target } from './publish.mjs';

const sha = data => hash('sha256', data);
const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const repo = 'luminari-gurus/tactics-guru-v2';
const head = 'a'.repeat(40);
const workflow = repo + '/.github/workflows/d1-candidate.yml@refs/heads/main';
const auth = 'CREATE TABLE session (id TEXT PRIMARY KEY);';
const game = 'CREATE TABLE player (id TEXT PRIMARY KEY);';
const sqlFile = 'candidates/leaderboard-d1/0001-standings.sql';
const migrations = Array.from({ length: 11 }, (_, i) => [
  i === 10 ? 'candidates/leaderboard-d1/0011-inventory.sql' : sqlFile.replace('0001', String(i + 1).padStart(4, '0')),
  sha(i ? '' : game),
]);
const board = { ...productionFeatBoard, opensAt: 0, closesAt: Date.now() + 60000, finishBy: Date.now() + 120000 };
const runtime = { entry, board: productionFeatBoard, inventory: true, handlers: 'fetch queue scheduled health-v1',
  authSchema: sha(auth), gameSchema: migrations };
const code = 'export default {fetch(_, {BREVO_API_KEY,BREVO_SENDER_EMAIL,BREVO_SENDER_NAME,BREVO_MODE}){},queue(){},scheduled(){}}';
const staging = { board, admissions: 'closed', account: '1'.repeat(32), worker: 'tactics-guru-d1-staging', queue: 'tactics-guru-finish-staging',
  queueId: '2'.repeat(32), AUTH_DB: id(1), DB: id(2), origin: 'https://stage.invalid',
  mode: 'sandbox', sender: 'Fixture', from: 'test@example.invalid' };
const production = { ...staging, worker: 'tactics-guru-d1-production', queue: 'tactics-guru-finish-production',
    queueId: '3'.repeat(32), DB: id(8), AUTH_DB: id(9), origin: 'https://prod.invalid', from: 'prod@example.invalid' };
const env = {
  RELEASE_TARGET: 'staging', D1_DELIVERY: 'staging', D1_TARGETS: JSON.stringify({ staging }),
  D1_APPROVAL: 'staging:' + sha(JSON.stringify(staging)), D1_INITIALIZE: head, D1_MAINTENANCE_VERSION: id(3),
  ACCESS_CLIENT_ID: 'access-id', ACCESS_CLIENT_SECRET: 'access-secret',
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
  const both = change => target({ ...env, D1_DELIVERY: 'production',
    D1_TARGETS: JSON.stringify({ staging, production: { ...production, ...change } }) });
  assert.deepEqual(both({}), staging);
  for (const key of ['worker', 'queue', 'queueId', 'DB', 'AUTH_DB', 'origin', 'from']) {
    assert.throws(() => both({ [key]: key === 'from' ? staging[key].toUpperCase() : staging[key] }));
  }
  assert.throws(() => schema(game + 'DROP TABLE player;'));
  assert.throws(() => schema(game + 'DELETE FROM player;'));
});

test('protected launch against a fake API only', async t => {
  const source = { action: 'build', delivery: 'disabled', head, inputs: 'c'.repeat(64),
    provenance: { workflow, revision: head, run: '42', attempt: '1' }, runtime, worker: sha(code) };
  const { dir } = await packageWorker(code, source);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = { ...Object.fromEntries(migrations.map(([path]) => [path, ''])), [entry]: '// d1-release: fetch queue scheduled health-v1', [sqlFile]: game,
    'auth.sql': auth, 'receipt.json': readFileSync(join(dir, 'receipt.json')),
    'package.bin': readFileSync(join(dir, 'package.bin')) };
  const read = path => files[path] ?? files[basename(path)];
  const inputs = { ...env, RUNNER_TEMP: dir, RECEIPT_SHA: sha(files['receipt.json']) };
  await t.test('missing or blank protected inputs report names only before any request', async () => {
    const names = ['CF_PUBLISH_TOKEN', 'CF_D1_TOKEN', 'AUTH_SECRET', 'CHECKPOINT_KEY', 'BREVO_API_KEY',
      'ACCESS_CLIENT_ID', 'ACCESS_CLIENT_SECRET'];
    const request = t.mock.fn(assert.fail);
    for (const name of ['GH_TOKEN', ...names]) {
      for (const value of [undefined, '', '  ']) {
        await assert.rejects(publish({ ...inputs, [name]: value }, request, assert.fail, read),
          { message: 'Missing ' + name });
      }
    }
    const empty = Object.fromEntries(names.map(name => [name, '']));
    await assert.rejects(publish({ ...inputs, ...empty }, request, assert.fail, read),
      { message: 'Missing ' + names.join(', ') });
    assert.equal(request.mock.callCount(), 0);
  });
  function fake(options = {}) {
    const destination = options.prod ? production : staging;
    const label = options.prod ? 'production' : 'staging';
    const writes = [];
    const tables = new Map();
    let registered = !options.empty && !options.noGame;
    const row = { ...board, materialLoot: null, gathering: null, rollover: 0 };
    let active = id(3), message = options.message, refs = 0;
    const ok = result => Response.json({ success: true, result });
    async function request(url, { headers, body, redirect }) {
      assert.equal(redirect, 'error');
      if (url !== destination.origin + '/leaderboard/healthz') {
        assert(!Object.keys(headers).some(key => key.startsWith('CF-Access')));
      }
      if (url.startsWith('https://api.github.com/')) {
        refs++;
        return Response.json({ object: { sha: refs === options.stale ? 'stale' : options.head ?? head } });
      }
      if (url === destination.origin + '/leaderboard/healthz') {
        assert.deepEqual(headers, options.prod ? {} : { 'CF-Access-Client-Id': 'access-id', 'CF-Access-Client-Secret': 'access-secret' });
        if (active === id(3) && !options.app) return new Response(null, { status: options.redirect ? 302 : 404 });
        return Response.json({ ok: true, version: active, revision: head,
          environment: options.badHealth && active === id(4) ? 'wrong' : label });
      }
      assert(url.startsWith('https://api.cloudflare.com/client/v4/accounts/' + destination.account + '/'));
      if (url.endsWith('/query')) {
        assert.equal(headers.Authorization, 'Bearer db-fixture');
        const { sql, params } = JSON.parse(body);
        if (sql.startsWith('SELECT 1 WHERE NOT')) {
          assert(url.includes(destination.DB));
          assert.deepEqual(params, [label]);
          return ok([{ success: true, results: options.oldGame ? [{ 1: 1 }] : [] }]);
        }
        if (sql.startsWith('SELECT 1 FROM user')) {
          assert(url.includes(destination.AUTH_DB));
          return ok([{ success: true, results: options.users ? [{ 1: 1 }] : [] }]);
        }
        if (sql.includes('FROM rulesets LIMIT 2')) return ok([{ success: true, results: registered ? [options.wrongBoard ? { ...row, id: "wrong" } : row] : [] }]);
        if (sql.startsWith('INSERT INTO rulesets')) {
          assert(url.includes(destination.DB));
          assert.deepEqual(params, [board.id, board.encounterPolicy, board.replayVersion, board.rulesVersion,
            board.rngVersion, board.contentVersion, board.scoringVersion, board.opensAt, board.closesAt, board.finishBy, label]);
          writes.push('register');
          registered = true;
          return ok([{ success: true }]);
        }
        if (sql.startsWith('SELECT')) return ok([{ success: true,
          results: options.drift ? [{ name: 'wrong' }] : tables.get(url) ?? (url.includes(destination.DB)
            ? options.noGame ? [] : schema(game)
            : options.noAuth ? [] : schema(auth)) }]);
        assert.equal(sql, url.includes(destination.DB) ? game + '\n'.repeat(10) : auth);
        writes.push('initialize');
        tables.set(url, schema(sql));
        return ok([{ success: true }]);
      }
      if (url.includes('/d1/database/')) {
        const uuid = url.split('/').at(-1);
        return ok({ uuid, name: options.wrongDB ? 'wrong' : 'tactics-guru-' + (uuid === destination.DB ? 'game' : 'auth') + '-' + label });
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
      if (url.endsWith('/consumers')) return ok(options.consumers ?? [{ type: 'worker', script_name: destination.worker }]);
      if (url.endsWith(destination.queueId)) return ok({ queue_id: destination.queueId,
        queue_name: destination.queue, consumers_total_count: options.count });
      if (url.endsWith('/schedules')) return ok({ schedules: options.noCron ? [] : [{ cron: '*/5 * * * *' }] });
      assert(url.endsWith('/versions'));
      assert.equal(await body.get('worker.mjs').text(), code);
      const { bindings } = JSON.parse(body.get('metadata'));
      assert.equal(bindings.find(b => b.name === 'FINISH_QUEUE').queue_name, destination.queue);
      assert.equal(bindings.find(b => b.name === 'PUBLIC_READS').json, true);
      assert.equal(bindings.find(b => b.name === 'BREVO_MODE').text, 'sandbox');
      assert.equal(bindings.find(b => b.name === 'BREVO_API_KEY').type, 'secret_text');
      assert(!bindings.some(b => b.name === 'LOCAL_ACCOUNTS'));
      writes.push('upload');
      return ok({ id: id(4) });
    }
    return { writes, ledger: () => message, run: overrides => publish({ ...inputs, ...overrides }, request, async () => {}, read) };
  }
  const prod = { ACCESS_CLIENT_ID: undefined, ACCESS_CLIENT_SECRET: undefined,
    RELEASE_TARGET: 'production', D1_DELIVERY: 'production',
    D1_TARGETS: JSON.stringify({ staging, production }), D1_APPROVAL: 'production:' + sha(JSON.stringify(production)) };
  await fake({ prod: true }).run(prod);
  await t.test('first production board requires clean auth and maintenance', async () => {
    const register = { ...prod, D1_REGISTER_SEVEN: head };
    const populated = fake({ prod: true, empty: true, users: true });
    await assert.rejects(populated.run(register), /empty production auth/);
    assert.deepEqual(populated.writes, []);
    const app = fake({ prod: true, empty: true, app: true, message: 'd1:' + head + ':' + 'b'.repeat(64) });
    await assert.rejects(app.run({ ...register, D1_MAINTENANCE_VERSION: '', D1_ROLLBACK_TO: id(3) }), /requires maintenance/);
    const fresh = fake({ prod: true, noAuth: true, noGame: true });
    await fresh.run(register);
    assert.deepEqual(fresh.writes, ['initialize', 'initialize', 'register', 'upload', id(4), id(4)]);
  });
  await t.test('first production activation checks existing exact board retries with or without a registration pin', async () => {
    for (const pin of ['', head]) {
      const retry = { ...prod, D1_REGISTER_SEVEN: pin, D1_INITIALIZE: '' };
      const baseline = { prod: true, message: 'd1:-:-:' + 'b'.repeat(64) };
      for (const dirty of [{ users: true }, { oldGame: true }]) {
        const fixture = fake({ ...baseline, ...dirty });
        await assert.rejects(fixture.run(retry), /empty production auth|Unexpected game state/);
        assert.deepEqual(fixture.writes, []);
      }
      const clean = fake(baseline);
      await clean.run(retry);
      assert.deepEqual(clean.writes, ['upload', id(4), id(4)]);
    }
  });
  await t.test('mixed catalogs reject ineligible state before any schema writes', async () => {
    for (const change of [{ noGame: true, users: true }, { noAuth: true, oldGame: true },
      { noAuth: true, wrongBoard: true }, { noAuth: true, empty: true, oldGame: true }]) {
      const fixture = fake({ prod: true, ...change });
      await assert.rejects(fixture.run({ ...prod, D1_REGISTER_SEVEN: head }),
        /empty production auth|Unexpected game state|approved seven-feat board/);
      assert.deepEqual(fixture.writes, []);
    }
    const staging = fake({ noAuth: true, empty: true, oldGame: true });
    await assert.rejects(staging.run({ D1_REGISTER_SEVEN: head }), /Unexpected game state/);
    assert.deepEqual(staging.writes, []);
    const unapproved = fake({ noAuth: true, noGame: true });
    await assert.rejects(unapproved.run(), /approved seven-feat board/);
    assert.deepEqual(unapproved.writes, []);
  });
  await t.test('ordinary production releases preserve existing users and game data', async () => {
    const app = fake({ prod: true, users: true, oldGame: true, app: true, message: 'd1:' + head + ':' + 'b'.repeat(64) });
    await app.run({ ...prod, D1_INITIALIZE: '', D1_MAINTENANCE_VERSION: '', D1_ROLLBACK_TO: id(3) });
    assert.deepEqual(app.writes, ['upload', id(4), id(4)]);
  });
  await t.test('queue worker aliases and supplied settings must agree before any writes', async () => {
    const settings = { batch_size: 4, max_retries: 3, max_wait_time_ms: 5000, max_concurrency: 1, retry_delay: 0 };
    const consumer = { type: 'worker', script: staging.worker, queue_name: staging.queue,
      queue_id: staging.queueId, consumer_id: '4'.repeat(32), settings };
    await fake({ consumers: [consumer] }).run();
    await fake({ consumers: consumer, count: 1 }).run();
    const extra = fake({ consumers: [consumer], count: 2 });
    await assert.rejects(extra.run(), /one queue consumer/);
    assert.deepEqual(extra.writes, []);
    await fake({ consumers: [{ ...consumer, script_name: staging.worker }] }).run();
    const wrong = production.worker;
    const invalid = [
      consumer, [], [consumer, consumer], [{ type: 'worker' }], [{ type: 'worker', script_name: wrong }],
      ...[{ type: 'http_pull' }, { script: '' }, { script: wrong }, { script_name: wrong },
        { script_name: staging.worker, script: wrong }, { script_name: '' }, { script_name: null },
        { queue_id: production.queueId }, { queue_name: production.queue }, { settings: null },
        ...Object.keys(settings).map(key => ({ settings: { ...settings, [key]: settings[key] + 1 } })),
      ].map(change => [{ ...consumer, ...change }]),
    ];
    for (const consumers of invalid) {
      const fixture = fake({ consumers });
      await assert.rejects(fixture.run(), /queue consumer/);
      assert.deepEqual(fixture.writes, []);
    }
  });
  await t.test('registration needs separate current approval and closed admissions', async () => {
    const empty = fake({ empty: true, app: true, message: 'd1:' + head + ':' + 'b'.repeat(64) });
    const prior = { D1_MAINTENANCE_VERSION: '', D1_ROLLBACK_TO: id(3) };
    await assert.rejects(empty.run(prior), /approved seven-feat board/);
    assert.deepEqual(empty.writes, []);
    await empty.run({ ...prior, D1_REGISTER_SEVEN: head, D1_INITIALIZE: '' });
    assert.deepEqual(empty.writes, ['register', 'upload', id(4), id(4)]);
    const denied = fake({ empty: true });
    await assert.rejects(denied.run({ D1_REGISTER_SEVEN: 'f'.repeat(40) }), /registration revision/);
    await assert.rejects(denied.run({ D1_TARGETS: JSON.stringify({ staging: {
      ...staging, board: { ...board, finishBy: board.finishBy + 1 },
    } }) }), /Unapproved environment/);
    for (const change of [{ admissions: 'open' }, { board: { ...board, replayVersion: 1 } },
      { board: { ...board, closesAt: 1 } }, { board: { ...board, finishBy: 'never' } }]) {
      const t = { ...staging, ...change };
      await assert.rejects(denied.run({ D1_REGISTER_SEVEN: head, D1_TARGETS: JSON.stringify({ staging: t }),
        D1_APPROVAL: 'staging:' + sha(JSON.stringify(t)) }));
    }
    assert.deepEqual(denied.writes, []);
  });
  const happy = fake();
  await happy.run();
  await assert.rejects(happy.run(), /Duplicate inputs/);
  assert.deepEqual(happy.writes, ['upload', id(4), id(4)]);
  assert.equal(happy.ledger(), 'd1:' + head + ':' + source.inputs);
  const previous = 'd1:' + head + ':' + 'b'.repeat(64);
  const app = fake({ message: previous, app: true });
  await assert.rejects(app.run({ D1_MAINTENANCE_VERSION: '' }), /Unapproved/);
  await app.run({ D1_MAINTENANCE_VERSION: '', D1_ROLLBACK_TO: id(3) });
  const failedApp = fake({ message: previous, app: true, badHealth: true });
  await assert.rejects(failedApp.run({ D1_MAINTENANCE_VERSION: '', D1_ROLLBACK_TO: id(3) }), /health/);
  assert.equal(failedApp.ledger(), previous + ':' + source.inputs);
  for (const options of [{ redirect: true }, { wrongDB: true }, { stale: 1 }, { noCron: true }, { drift: true }]) {
    const fixture = fake(options);
    await assert.rejects(fixture.run());
    assert.deepEqual(fixture.writes, []);
  }
  for (const change of [{ ACCESS_CLIENT_ID: '' }, { ACCESS_CLIENT_SECRET: '' }, { BREVO_API_KEY: 'bad key' }, { D1_INITIALIZE: '' }, { D1_SCHEMA: '' }, { RECEIPT_SHA: 'wrong' },
    { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_REF: 'refs/heads/topic' }, { CF_PUBLISH_TOKEN: '' }]) {
    const fixture = fake({ noGame: change.D1_INITIALIZE === '' });
    await assert.rejects(fixture.run(change));
    assert.deepEqual(fixture.writes, []);
  }
  const stale = fake({ stale: 3 });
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
  await assert.rejects(stop.run({ D1_MAINTENANCE_VERSION: '' }), /Unknown recovery/);
  assert.deepEqual(stop.writes, []);
  const raw = JSON.parse(files['receipt.json']);
  async function changed(change) {
    files['receipt.json'] = Buffer.from(JSON.stringify({ ...raw, ...change }));
    const fixture = fake({ head: change.head, message: rollback.ledger() });
    try {
      await fixture.run({ RECEIPT_SHA: sha(files['receipt.json']), GITHUB_SHA: change.head ?? head,
        GITHUB_WORKFLOW_SHA: change.head ?? head });
    } finally {
      assert.deepEqual(fixture.writes, []);
    }
  }
  const next = 'f'.repeat(40);
  await assert.rejects(changed({ head: next, provenance: { ...source.provenance, revision: next } }), /quarantined/);
  await assert.rejects(changed({ runtime: { ...runtime, inventory: false } }), /emitted inventory/);
  await assert.rejects(changed({ runtime: { ...runtime, gameSchema: migrations.slice(0, 10) } }), /inventory migration/);
  files['receipt.json'] = readFileSync(join(dir, 'receipt.json'));
  files[entry] = 'local only';
  await assert.rejects(fake().run(), /Local-only/);
});
