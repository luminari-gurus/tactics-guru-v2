// Only the protected job imports this entry point. No npm install or app execution here.
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, constants as sql } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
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
    assert.match(t.worker, /^[a-z0-9-]+$/);
    assert.match(t.queue, /^[a-z0-9-]+$/);
    assert(t.worker.endsWith('-' + key) && t.queue.endsWith('-' + key));
    assert.match(t.queueId, /^[0-9a-f]{32}$/);
    assert.match(t.DB, uuid);
    assert.match(t.AUTH_DB, uuid);
    assert(new URL(t.origin).protocol === 'https:' && new URL(t.origin).origin === t.origin);
    assert(['sandbox', 'live'].includes(t.mode), 'Explicit Brevo mode required');
    assert(typeof t.sender === 'string' && t.sender.trim() && !/[\r\n]/.test(t.sender));
    assert.match(t.from, /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/, 'Invalid Brevo sender');
    ids.push(t.account, t.queueId, t.DB, t.AUTH_DB, t.origin);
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
  return { head, module: form.get(config.main), auth, game };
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

export async function publish(env, request = fetch, pause = wait, read = readFileSync) {
  const t = target(env);
  const { head, module, game, auth } = await artifact(env, read);
  for (const name of ['GH_TOKEN', 'CF_PUBLISH_TOKEN', 'CF_D1_TOKEN', 'AUTH_SECRET', 'BREVO_API_KEY']) {
    assert(env[name]?.trim(), 'Missing ' + name);
  }
  assert(/^[!-~]+$/.test(env.BREVO_API_KEY), 'Invalid Brevo key format');
  assert(env.AUTH_SECRET.length >= 32 && /^[a-f0-9]{64}$/.test(env.CHECKPOINT_KEY));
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
  async function healthy(id) {
    for (let n = 0; n < 6; n++) {
      try {
        const h = await json(t.origin + '/leaderboard/healthz');
        if (h.ok === true && h.version === id && h.revision === head && h.environment === env.RELEASE_TARGET) return;
      } catch { /* allow bounded propagation */ }
      if (n < 5) await pause(5000);
    }
    throw Error('Release health mismatch');
  }

  await fresh();
  const prior = await active();
  assert.notEqual(prior.message, 'blocked ' + head, 'Failed revision quarantined');
  // A deployment message cannot establish module or binding identity.
  if (prior.message === 'release ' + head) {
    assert(env.D1_LAUNCH_SHA === head && Number(env.GITHUB_RUN_ATTEMPT) > 1, 'Duplicate revision');
  }
  const queue = await api('/queues/' + t.queueId);
  assert.equal(queue.queue_name, t.queue);
  const consumers = await api('/queues/' + t.queueId + '/consumers');
  assert.equal(consumers.length, 1);
  assert(consumers[0].type === 'worker' && consumers[0].script_name === t.worker);
  assert.deepEqual((await api(script + '/schedules')).schedules.map(s => s.cron), ['*/5 * * * *']);

  const plans = [];
  for (const [id, ddl] of [[t.AUTH_DB, auth], [t.DB, game]]) {
    const query = async sql => {
      const results = await api('/d1/database/' + id + '/query', { sql });
      assert(results.length && results.every(r => r.success));
      return results.at(-1).results;
    };
    const expected = schema(ddl);
    const rows = await query(catalog);
    if (rows.length) assert.deepEqual(rows, expected, 'Schema drift');
    else {
      assert.equal(env.D1_INITIALIZE, head, 'Empty DB needs exact initialization approval');
      plans.push(async () => {
        await fresh();
        await query(ddl);
        assert.deepEqual(await query(catalog), expected, 'Incomplete initialization');
      });
    }
  }
  for (const initialize of plans) await initialize();
  await fresh();
  const version = await api(script + '/versions', upload(t, env, module));
  assert.match(version.id, uuid);
  assert.equal((await active()).id, prior.id, 'Concurrent publication');
  await fresh();
  console.log('Activating', version.id, 'previous', prior.id);
  try {
    await switchTo(version.id, 'release ' + head);
    await healthy(version.id);
    assert.equal((await active()).id, version.id);
    await fresh();
  } catch (error) {
    const observed = await active();
    console.error('Activation failed, observed version', observed.id);
    if (env.D1_ROLLBACK_TO === prior.id && observed.id === version.id) {
      await switchTo(prior.id, 'blocked ' + head);
      assert.equal((await active()).id, prior.id, 'Rollback not confirmed');
    }
    throw error;
  }
  console.log('Verified', env.RELEASE_TARGET, head, version.id);
}

if (import.meta.main) await publish(process.env);
