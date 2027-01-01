import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localWorker } from './localFixture.mjs';
import { staging } from './releaseFixture.mjs';

test('release issuance shares a rolling budget across requests and Worker restarts', async t => {
  const d1Persist = await mkdtemp(join(tmpdir(), 'mail-limit-'));
  t.after(() => rm(d1Persist, { recursive: true, force: true }));
  const f = await localWorker(t, { d1Persist });
  const origin = 'https://stage.invalid';
  const messages = staging(f.options, origin);
  await f.restart();
  const issue = email => f.mf.dispatchFetch(origin + '/api/auth/sign-in/magic-link', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, callbackURL: origin + '/?account=verify' }),
  });
  const email = 'player@example.invalid';
  const replies = await Promise.all(Array.from({ length: 6 }, () => issue(email)));
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 200, 200, 200, 200, 429]);
  assert.equal(messages.length, 5);
  const count = () => f.database.prepare("SELECT count(*) AS n FROM verification WHERE identifier LIKE 'magic-link:%'").first('n');
  assert.equal(await count(), 5);
  await f.restart();
  const refused = await issue(email.toUpperCase());
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('Retry-After'), '60');
  assert.equal(refused.headers.has('Set-Cookie'), false);
  const link = origin + '/api/auth/confirm';
  assert.equal((await f.mf.dispatchFetch(link)).status, 200);
  assert.equal((await f.mf.dispatchFetch(link, { method: 'POST', headers: { Origin: origin,
    'Content-Type': 'application/x-www-form-urlencoded' }, body: 'code=' + messages[0].message.textContent.split('\n')[3] })).status, 400);
  assert.equal(await count(), 5);
  assert.equal(messages.length, 5);
  assert.equal((await issue('other@example.invalid')).status, 200);
  assert.equal(messages.length, 6);
  // Expire only the throttle records in this disposable store.
  await f.database.prepare("UPDATE verification SET expiresAt='2000-01-01T00:00:00.000Z' WHERE identifier='tg-mail-attempt-v1'").run();
  assert.equal((await issue(email)).status, 200);
  assert.equal(messages.length, 7);
  assert.equal(await count(), 7);
  assert.equal(await f.database.prepare("SELECT count(*) AS n FROM verification WHERE identifier='tg-mail-attempt-v1'").first('n'), 1);
});

test('source and installation ceilings also cover distinct recipients', async t => {
  const { reserveIssue } = await import('./issuanceLimit.mjs');
  const { database } = await localWorker(t);
  const env = { AUTH_DB: database, AUTH_SECRET: 'fixture-only' };
  const reserve = (n, ip) => reserveIssue(env, 'p' + n + '@example.invalid', ip);
  for (let n = 0; n < 10; n++) assert.equal(await reserve(n, '192.0.2.1'), true);
  assert.equal(await reserve(10, '192.0.2.1'), false);
  assert.equal(await reserve(10, '192.0.2.2'), true);
  // Fill the remainder with unexpired anonymous attempts in one local statement.
  await database.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<49)
    INSERT INTO verification(id,identifier,value,expiresAt,createdAt,updatedAt)
    SELECT 'fixture-'||i,'tg-mail-attempt-v1','{}','2099-01-01T00:00:00.000Z',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM n`).run();
  assert.equal(await reserve(11, null), false);
});
