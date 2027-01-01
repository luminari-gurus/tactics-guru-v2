import assert from 'node:assert/strict';
import test from 'node:test';
import { localWorker } from './localFixture.mjs';

const origin = 'https://game.invalid';
const auth = '/api/auth/';
const account = '/leaderboard/account/';
const routes = [account + 'session', account + 'profile', auth + 'sign-out'];

for (const path of routes) test('durable logout for ' + path, async t => {
  const { mf, database, game, mailbox, outbound } = await localWorker(t);
  const request = (path, method, cookie, body) => mf.dispatchFetch(origin + path, {
    method, headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie && { cookie }) },
    body: JSON.stringify(body),
  });
  async function login(email) {
    const sent = await request(auth + 'sign-in/magic-link', 'POST', null,
      { email, callbackURL: origin + '/?account=verify' });
    assert.equal(sent.status, 200);
    const res = await mf.dispatchFetch(mailbox.shift().url, { redirect: 'manual' });
    assert.equal(res.status, 302);
    return res.headers.get('set-cookie').split(';')[0];
  }
  const sessions = () => database.prepare('SELECT count(*) AS n FROM session').first('n');
  const jobs = () => game.prepare('SELECT count(*) AS n FROM provider_logout_jobs').first('n');
  const tick = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *' });
  const profile = cookie => request(account + 'profile', 'GET', cookie);
  const open = cookie => request(account + 'session', 'POST', cookie);
  const direct = path.startsWith(auth);
  const deleting = path === account + 'profile';
  const logout = cookie => request(path, direct ? 'POST' : 'DELETE', cookie, direct ? {} : undefined);

  const alice = 'alice@example.invalid';
  const original = await login(alice);
  assert.equal((await open(original)).status, 200);
  const other = await login('bob@example.invalid');
  const bob = await (await open(other)).json();
  const sibling = await login(alice);
  assert.equal(await sessions(), 3);

  // The game operation must roll back if its retry record cannot commit.
  await game.prepare(`CREATE TRIGGER refuse_job BEFORE INSERT ON provider_logout_jobs
    BEGIN SELECT RAISE(ABORT, 'fixture refuses job'); END`).run();
  const refused = await logout(original);
  assert.equal(refused.status, 500);
  assert.equal(refused.headers.has('set-cookie'), false);
  assert.equal((await profile(original)).status, 200);
  assert.equal(await jobs(), 0);
  await game.prepare('DROP TRIGGER refuse_job').run();

  // A successful Better Auth response is insufficient proof of deletion.
  await database.prepare(`CREATE TRIGGER refuse_logout BEFORE DELETE ON session
    BEGIN SELECT RAISE(ABORT, 'fixture refuses session delete'); END`).run();
  const response = await logout(original);
  assert.equal(response.status, 202);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/);
  assert.deepEqual(await response.json(), { providerLogout: 'pending' });
  assert.equal(await sessions(), 3);
  assert.equal(await jobs(), 1);
  // Model a lost response in a second tab. This cookie is only a negative probe.
  assert.equal((await profile(original)).status, deleting ? 410 : 401);
  assert.equal(await (await request(auth + 'get-session', 'GET', original)).json(), null);
  assert.deepEqual(await (await profile(other)).json(), bob);

  // No cookie, caller-supplied session ID or browser retry enters recovery.
  assert.equal((await tick()).outcome, 'exception');
  assert.equal(await jobs(), 1);
  assert.equal(await sessions(), 3);
  await database.prepare('DROP TRIGGER refuse_logout').run();
  // Lose acknowledgement after a successful provider deletion.
  await game.prepare(`CREATE TRIGGER refuse_ack BEFORE DELETE ON provider_logout_jobs
    BEGIN SELECT RAISE(ABORT, 'fixture refuses acknowledgement'); END`).run();
  assert.equal((await tick()).outcome, 'exception');
  assert.equal(await sessions(), 2);
  assert.equal(await jobs(), 1);
  await game.prepare('DROP TRIGGER refuse_ack').run();
  assert.equal((await tick()).outcome, 'ok');
  assert.equal((await tick()).outcome, 'ok');
  assert.equal(await jobs(), 0);
  assert.equal(await sessions(), 2);
  assert.equal((await profile(original)).status, 401);
  assert.deepEqual(await (await profile(other)).json(), bob);
  assert.ok((await (await request(auth + 'get-session', 'GET', sibling)).json()).user);
  assert.equal((await profile(sibling)).status, deleting ? 410 : 200);
  assert.equal((await open(await login(alice))).status, deleting ? 410 : 200);

  // Discard a successful response entirely. A later sweep must be harmless.
  const lost = await login('lost@example.invalid');
  assert.equal((await open(lost)).status, 200);
  await logout(lost);
  assert.equal((await tick()).outcome, 'ok');
  assert.equal((await profile(lost)).status, 401);
  assert.equal(await jobs(), 0);
  assert.deepEqual(await (await profile(other)).json(), bob);
  assert.deepEqual(outbound, []);
});

test('bounded retry rotates persistent failures and leaves other sessions alone', async t => {
  const { mf, database, game } = await localWorker(t);
  const ids = Array.from({ length: 17 }, (_, i) => 'missing-' + String(i).padStart(2, '0'));
  await game.batch(ids.map(id => game.prepare('INSERT INTO provider_logout_jobs (session_id) VALUES (?)').bind(id)));
  const pending = async () => (await game.prepare(
    'SELECT session_id, attempts FROM provider_logout_jobs ORDER BY session_id'
  ).all()).results;
  const tick = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *' });
  await game.prepare(`CREATE TRIGGER delay_ack BEFORE DELETE ON provider_logout_jobs
    WHEN OLD.session_id = 'missing-00' BEGIN SELECT RAISE(ABORT, 'fixture delays one acknowledgement'); END`).run();
  assert.equal((await tick()).outcome, 'exception');
  assert.deepEqual(await pending(), [
    { session_id: ids[0], attempts: 1 }, { session_id: ids[16], attempts: 0 },
  ]);
  await game.prepare('DROP TRIGGER delay_ack').run();
  assert.equal((await tick()).outcome, 'ok');
  assert.deepEqual(await pending(), []);
  assert.equal(await database.prepare('SELECT count(*) AS n FROM session').first('n'), 0);
});
