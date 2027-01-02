// Only the protected job imports this entry point. No npm install or app execution here.
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, constants as sql } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { boardPresent, checkBoard, checkEmptyAuth, checkGameState, ensureBoard } from './board.mjs';
import { config, entry, verifyPackage } from './package.mjs';

const sha = data => hash('sha256', data);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const repo = 'luminari-gurus/tactics-guru-v2';
const catalog = "SELECT name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name";

export function schema(sqlText) {
  // Generate the expected catalog in memory. Only reviewed additive DDL is permitted.
  const db = new DatabaseSync(':memory:');
  try {
    db.setAuthorizer((op, table) => {
      const ddl = [sql.SQLITE_CREATE_TABLE, sql.SQLITE_CREATE_TRIGGER, sql.SQLITE_CREATE_INDEX,
        sql.SQLITE_ALTER_TABLE, sql.SQLITE_REINDEX, sql.SQLITE_READ, sql.SQLITE_SELECT, sql.SQLITE_FUNCTION];
      return ddl.includes(op) || (op === sql.SQLITE_PRAGMA && table === 'quick_check') ||
        (op === sql.SQLITE_INSERT && table === 'finish_sweep') ||
        (table === 'sqlite_master' && [sql.SQLITE_INSERT, sql.SQLITE_UPDATE].includes(op))
        ? sql.SQLITE_OK : sql.SQLITE_DENY;
    });
    db.exec(sqlText);
    const rows = db.prepare(catalog).all().map(row => ({ ...row }));
    assert(rows.length);
    return rows;
  } finally { db.close(); }
}

export function target(env) {
  const name = env.RELEASE_TARGET;
  assert(['production', 'staging'].includes(name) &&
    (env.D1_DELIVERY === name || (name === 'staging' && env.D1_DELIVERY === 'production')), 'Delivery disabled');
  const targets = JSON.parse(env.D1_TARGETS);
  const ids = [];
  for (const key of (env.D1_DELIVERY === 'production' || targets.production ? ['staging', 'production'] : ['staging'])) {
    const t = targets[key];
    assert.match(t.account, /^[0-9a-f]{32}$/);
    assert.equal(t.worker, 'tactics-guru-d1-' + key);
    assert.equal(t.queue, 'tactics-guru-finish-' + key);
    assert.match(t.queueId, /^[0-9a-f]{32}$/);
    assert.match(t.DB, uuid);
    assert.match(t.AUTH_DB, uuid);
    assert(new URL(t.origin).protocol === 'https:' && new URL(t.origin).origin === t.origin);
    assert(['sandbox', 'live'].includes(t.mode), 'Explicit Brevo mode required');
    assert(typeof t.sender === 'string' && t.sender.trim() && !/[\r\n]/.test(t.sender));
    assert.match(t.from, /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/, 'Invalid Brevo sender');
    ids.push(t.worker, t.queue, t.queueId, t.DB, t.AUTH_DB, t.origin, t.from.toLowerCase());
  }
  assert.equal(new Set(ids).size, ids.length, 'Shared target');
  assert.equal(env.D1_APPROVAL, name + ':' + sha(JSON.stringify(targets[name])), 'Unapproved environment');
  return targets[name];
}

export async function artifact(env, read = readFileSync) {
  const file = name => read(join(env.RUNNER_TEMP, 'candidate', name));
  const raw = file('receipt.json');
  assert.equal(sha(raw), env.RECEIPT_SHA, 'Unexpected artifact');
  const receipt = JSON.parse(raw);
  const { multipart, metadata, wrangler, config: _, ...source } = receipt;
  const { runtime, head } = source;
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_SHA, head);
  assert.equal(env.GITHUB_WORKFLOW_SHA, head);
  assert.equal(env.GITHUB_WORKFLOW_REF, repo + '/.github/workflows/d1-candidate.yml@refs/heads/main');
  assert.deepEqual(source.provenance, { revision: head, workflow: env.GITHUB_WORKFLOW_REF,
    run: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT });
  assert.equal(runtime.entry, entry);
  assert.equal(runtime.handlers, 'fetch queue scheduled health-v1', 'No release handlers');
  assert.equal(runtime.inventory, true, 'Missing emitted inventory implementation');
  assert(runtime.gameSchema.length === 11 &&
    runtime.gameSchema.at(-1)[0] === 'candidates/leaderboard-d1/0011-inventory.sql', 'Missing inventory migration');
  const bytes = file('package.bin');
  await verifyPackage(bytes, receipt, source);
  const form = await new Response(bytes, { headers: {
    'Content-Type': 'multipart/form-data; boundary=' + multipart.boundary,
  }}).formData();
  const code = await form.get(config.main).text();
  for (const key of ['BREVO_API_KEY', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME', 'BREVO_MODE']) {
    assert(code.includes(key), 'Missing Brevo runtime binding ' + key);
  }
  const auth = file('auth.sql').toString();
  assert.equal(sha(auth), runtime.authSchema);
  const game = runtime.gameSchema.map(pair => {
    assert(Array.isArray(pair) && pair.length === 2);
    assert.match(pair[0], /^candidates\/leaderboard-d1\/\d{4}-[a-z0-9-]+\.sql$/);
    const text = read(pair[0]).toString();
    assert.equal(sha(text), pair[1]);
    return text;
  }).join('\n');
  const digest = sha(JSON.stringify([runtime.authSchema, runtime.gameSchema]));
  assert.equal(digest, env.D1_SCHEMA, 'Unapproved schema');
  assert.match(read(entry, 'utf8'), /^\/\/ d1-release: fetch queue scheduled health-v1$/m, 'Local-only runtime');
  return { head, pins: runtime.board, inputs: source.inputs, module: form.get(config.main), auth, game };
}

function upload(t, env, module) {
  const text = { APP_ORIGIN: t.origin, BREVO_SENDER_EMAIL: t.from,
    BREVO_SENDER_NAME: t.sender, BREVO_MODE: t.mode,
    RELEASE_ENV: env.RELEASE_TARGET, RELEASE_SHA: env.GITHUB_SHA, RANKED_ADMISSIONS: t.admissions === 'open' ? 'open' : 'closed' };
  const bindings = [
    ...['DB', 'AUTH_DB'].map(name => ({ name, type: 'd1', database_id: t[name] })),
    { name: 'FINISH_QUEUE', type: 'queue', queue_name: t.queue },
    { name: 'VERSION_METADATA', type: 'version_metadata' },
    { name: 'PUBLIC_READS', type: 'json', json: true },
    ...Object.entries(text).map(([name, text]) => ({ name, type: 'plain_text', text })),
    ...['AUTH_SECRET', 'CHECKPOINT_KEY', 'BREVO_API_KEY'].map(name => ({ name, type: 'secret_text', text: env[name] })),
  ];
  const form = new FormData();
  form.set('metadata', JSON.stringify({ main_module: config.main, compatibility_date: config.compatibility_date,
    compatibility_flags: config.compatibility_flags, bindings }));
  form.set(config.main, module, config.main);
  return form;
}

function checkConsumer(consumers, queue, expectedWorker) {
  // A standalone object needs independent confirmation that it is the only consumer.
  const list = Array.isArray(consumers);
  if (!list || 'consumers_total_count' in queue) {
    assert.equal(queue.consumers_total_count, 1, 'Expected one queue consumer');
  }
  if (list) assert.equal(consumers.length, 1, 'Expected one queue consumer');
  const consumer = list ? consumers[0] : consumers;
  assert(consumer?.type === 'worker', 'Unexpected queue consumer type');
  // The API also emits script instead of the documented script_name.
  const aliases = ['script_name', 'script'].filter(key => Object.hasOwn(consumer, key));
  assert(aliases.length && aliases.every(key => consumer[key] === expectedWorker), 'Wrong queue consumer worker');
  if ('queue_id' in consumer) assert.equal(consumer.queue_id, queue.queue_id, 'Mismatched queue consumer ID binding');
  if ('queue_name' in consumer) assert.equal(consumer.queue_name, queue.queue_name, 'Mismatched queue consumer name binding');
  if ('settings' in consumer) {
    const s = consumer.settings;
    assert(s?.batch_size === 4 && s.max_wait_time_ms === 5000 && s.max_concurrency === 1,
      'Unexpected queue consumer batch settings');
    if ('max_retries' in s) assert.equal(s.max_retries, 3, 'Unexpected queue consumer retries');
    if ('retry_delay' in s) assert.equal(s.retry_delay, 0, 'Unexpected queue consumer delay');
  }
}

export async function publish(env, request = fetch, pause = wait, read = readFileSync) {
  const t = target(env);
  const { head, pins, inputs, module, game, auth } = await artifact(env, read);
  checkBoard(t.board, pins);
  if (env.D1_REGISTER_SEVEN) {
    assert.equal(env.D1_REGISTER_SEVEN, head, 'Wrong board registration revision');
    assert.equal(t.admissions, 'closed', 'Register only with admissions closed');
  }
  const required = ['GH_TOKEN', 'CF_PUBLISH_TOKEN', 'CF_D1_TOKEN', 'AUTH_SECRET', 'CHECKPOINT_KEY', 'BREVO_API_KEY'];
  if (env.RELEASE_TARGET === 'staging') required.push('ACCESS_CLIENT_ID', 'ACCESS_CLIENT_SECRET');
  const missing = required.filter(name => !env[name]?.trim());
  if (missing.length) throw Error('Missing ' + missing.join(', '));
  assert(/^[!-~]+$/.test(env.BREVO_API_KEY), 'Invalid Brevo key format');
  assert(env.AUTH_SECRET.length >= 32 && /^[a-f0-9]{64}$/.test(env.CHECKPOINT_KEY));
  const probeHeaders = {};
  if (env.RELEASE_TARGET === 'staging') {
    probeHeaders['CF-Access-Client-Id'] = env.ACCESS_CLIENT_ID;
    probeHeaders['CF-Access-Client-Secret'] = env.ACCESS_CLIENT_SECRET;
  }
  const script = '/workers/scripts/' + t.worker;
  async function json(url, token, body) {
    const headers = token ? { Authorization: 'Bearer ' + token } : {};
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const response = await request(url, { method: body ? 'POST' : 'GET', body, headers,
      redirect: 'error', signal: AbortSignal.timeout(30000) });
    assert(response.ok, 'HTTP ' + response.status);
    return response.json();
  }
  async function api(path, body) {
    const result = await json('https://api.cloudflare.com/client/v4/accounts/' + t.account + path,
      path.startsWith('/d1/') ? env.CF_D1_TOKEN : env.CF_PUBLISH_TOKEN, body);
    assert(result.success, 'Cloudflare request failed');
    return result.result;
  }
  async function fresh() {
    const ref = await json('https://api.github.com/repos/' + repo + '/git/ref/heads/main', env.GH_TOKEN);
    assert.equal(ref.object.sha, head, 'Superseded main');
  }
  async function active() {
    const [current] = (await api(script + '/deployments')).deployments;
    assert.equal(current.versions.length, 1);
    const [{ version_id, percentage }] = current.versions;
    assert.match(version_id, uuid);
    assert.equal(percentage, 100);
    return { id: version_id, message: current.annotations?.['workers/message'] };
  }
  async function switchTo(id, message) {
    await api(script + '/deployments', { strategy: 'percentage',
      versions: [{ version_id: id, percentage: 100 }], annotations: { 'workers/message': message } });
  }
  async function healthy(id, revision) {
    for (let n = 0; n < 6; n++) {
      try {
        const response = await request(t.origin + '/leaderboard/healthz', {
          headers: probeHeaders, redirect: 'error', signal: AbortSignal.timeout(8000),
        });
        if (!revision && response.status === 404) return;
        assert(revision && response.ok);
        const h = await response.json();
        if (h.ok === true && h.version === id && h.revision === revision && h.environment === env.RELEASE_TARGET) return;
      } catch { /* allow bounded propagation */ }
      if (n < 5) await pause(5000);
    }
    throw Error('Release health mismatch');
  }

  await fresh();
  const prior = await active();
  // Carry the ledger on the active deployment, outside both application databases.
  const maintenance = prior.id === env.D1_MAINTENANCE_VERSION;
  const initial = maintenance && !prior.message?.startsWith('d1:') && env.D1_INITIALIZE === head;
  const [prefix, revision, lastGood, ...blocked] = initial
    ? ['d1', '-', '-'] : (prior.message ?? '').split(':');
  assert.equal(prefix, 'd1', 'Unknown recovery state');
  assert(blocked.every(value => /^[a-f0-9]{64}$/.test(value)));
  assert(!blocked.includes(inputs), 'Failed inputs quarantined');
  if (lastGood === inputs) {
    assert(env.D1_LAUNCH_SHA === head && Number(env.GITHUB_RUN_ATTEMPT) > 1, 'Duplicate inputs');
  }
  if (maintenance) {
    assert(revision === '-' && lastGood === '-' && t.admissions !== 'open', 'Expected closed maintenance');
  } else {
    assert.equal(prior.id, env.D1_ROLLBACK_TO, 'Unapproved recovery version');
    assert.match(revision, /^[a-f0-9]{40}$/);
    assert.match(lastGood, /^[a-f0-9]{64}$/);
  }
  const rollback = ['d1', revision, lastGood, ...blocked, inputs].join(':');
  const verified = ['d1', head, inputs, ...blocked].join(':');
  assert(rollback.length <= 512 && verified.length <= 512, 'Review quarantine capacity');
  const checkRecovery = () => healthy(prior.id, maintenance ? null : revision);
  await checkRecovery();
  const queue = await api('/queues/' + t.queueId);
  assert.equal(queue.queue_id, t.queueId);
  assert.equal(queue.queue_name, t.queue);
  checkConsumer(await api('/queues/' + t.queueId + '/consumers'), queue, t.worker);
  assert.deepEqual((await api(script + '/schedules')).schedules.map(s => s.cron), ['*/5 * * * *']);

  const plans = new Map();
  let gameQuery, authQuery;
  for (const [id, ddl] of [[t.AUTH_DB, auth], [t.DB, game]]) {
    const db = await api('/d1/database/' + id);
    assert.equal(db.uuid, id);
    assert.equal(db.name, 'tactics-guru-' + (id === t.DB ? 'game-' : 'auth-') + env.RELEASE_TARGET);
    const query = async (sql, params) => {
      const results = await api('/d1/database/' + id + '/query', { sql, params });
      assert(results.length && results.every(r => r.success));
      return results.at(-1).results;
    };
    if (id === t.DB) gameQuery = query;
    else authQuery = query;
    const expected = schema(ddl);
    const rows = await query(catalog);
    assert(Array.isArray(rows));
    if (rows.length) assert.deepEqual(rows, expected, 'Schema drift');
    else {
      assert.equal(env.D1_INITIALIZE, head, 'Empty DB needs exact initialization approval');
      plans.set(id, async () => {
        await fresh();
        await query(ddl);
        assert.deepEqual(await query(catalog), expected, 'Incomplete initialization');
      });
    }
  }
  // A previous attempt may have registered the board before activation failed.
  // Maintenance still requires a clean first production launch on every retry.
  const production = env.RELEASE_TARGET === 'production';
  const firstProduction = production && maintenance;
  const missingBoard = plans.has(t.DB) || !await boardPresent(gameQuery, t.board);
  if (missingBoard) {
    assert(env.D1_REGISTER_SEVEN, 'Missing approved seven-feat board');
    if (production) assert(maintenance, 'First production board requires maintenance');
  }
  async function checkInitialState() {
    if (firstProduction && !plans.has(t.AUTH_DB)) await checkEmptyAuth(authQuery);
    if ((firstProduction || missingBoard) && !plans.has(t.DB)) await checkGameState(gameQuery, env.RELEASE_TARGET);
  }
  await checkInitialState();
  for (const initialize of plans.values()) await initialize();
  plans.clear();
  await ensureBoard(gameQuery, t.board, missingBoard ? {
    environment: env.RELEASE_TARGET,
    async beforeInsert() {
      await checkInitialState();
      assert.deepEqual(await active(), prior, 'Concurrent publication');
      await fresh();
      checkBoard(t.board, pins);
    },
  } : undefined);
  await fresh();
  const version = await api(script + '/versions', upload(t, env, module));
  assert.match(version.id, uuid);
  await checkRecovery();
  if (firstProduction) {
    await checkInitialState();
    await ensureBoard(gameQuery, t.board);
  }
  assert.deepEqual(await active(), prior, 'Concurrent publication');
  await fresh();
  checkBoard(t.board, pins);
  console.log('Activating', version.id, 'previous', prior.id);
  try {
    const pending = 'd1:pending:' + inputs;
    await switchTo(version.id, pending);
    await healthy(version.id, head);
    checkBoard(t.board, pins);
    await ensureBoard(gameQuery, t.board);
    assert.deepEqual(await active(), { id: version.id, message: pending });
    await fresh();
    await switchTo(version.id, verified);
    assert.deepEqual(await active(), { id: version.id, message: verified });
    await fresh();
  } catch (error) {
    const observed = await active().catch(async () => { await pause(2000); return active(); });
    console.error('Activation failed, observed version', observed.id);
    if (observed.id === version.id || (observed.id === prior.id && observed.message === prior.message)) {
      await switchTo(prior.id, rollback);
      assert.deepEqual(await active(), { id: prior.id, message: rollback }, 'Rollback not confirmed');
      await checkRecovery();
    }
    throw error;
  }
  console.log('Verified', env.RELEASE_TARGET, head, version.id);
}

if (import.meta.main) await publish(process.env);
