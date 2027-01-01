import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { encodeAccountInventory } from '../../src/domain/accountInventory.ts';
import { hashJson } from '../../src/domain/contentIdentity.ts';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';
import { account, login, request } from './cookieFixture.mjs';
import { localWorker } from './localFixture.mjs';

test('cookie inventory matches SQLite across rollback, competing spends and lost replies', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'owned-inventory-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = await localWorker(t, { d1Persist: join(dir, 'worker') });
  const email = 'finch@example.invalid';
  const alice = await login(f, email);
  const bob = await login(f, 'bob@example.invalid');
  const { id: owner } = await account(f, alice, 'session', 'POST', 200);
  const { id: other } = await account(f, bob, 'session', 'POST', 200);
  const read = (auth = alice, status = 200) => account(f, auth, 'inventory', 'GET', status);
  const post = (value, status, auth = alice) => account(f, auth, 'inventory', 'POST', status, JSON.stringify(value));

  const file = join(dir, 'reference.sqlite');
  const store = new LeaderboardStore(file);
  const sql = new DatabaseSync(file);
  t.after(() => { sql.close(); store.close(); });
  const session = { issuer: 'https://game.invalid/auth/v1', subject: alice['X-Expected-Auth-User'],
    sessionId: randomUUID(), expiresAt: Date.now() + 60000 };
  const player = store.ensurePlayer(session.issuer, session.subject);
  const reference = () => ({ owner, ...store.inventories.read(player, session) });
  const debit = value => ({ owner, ...store.inventories.spend(player, session, value.id, value.expected, value.costs) });
  const empty = reference();
  assert.deepEqual(await read(), empty);

  // Identical fictional opening balance in both stores. No guest transfer or grant route.
  const stack = quantity => ({ materialId: 'material:leather-scrap', quantity });
  const balance = quantity => ({ materials: [stack(quantity)], dungeons: [] });
  const insert = 'INSERT INTO profile_inventories(player_id,envelope) VALUES (?,?)';
  const opening = encodeAccountInventory(balance(9));
  sql.prepare(insert).run(player, opening);
  await f.game.prepare(insert).bind(owner, opening).run();
  assert.deepEqual(await read(), reference());
  const spend = { type: 'spend', owner, id: randomUUID(), expected: hashJson(balance(9)), costs: [stack(2)] };
  await account(f, alice, 'inventory', 'POST', 400, '{');
  await account(f, alice, 'inventory', 'POST', 413, 'x'.repeat(1201025));
  await post({ ...spend, owner: other }, 400);
  await post({ ...spend, grant: [] }, 400);
  await post({ ...spend, id: 'bad' }, 422);
  await post({ ...spend, costs: [stack(10)] }, 409);
  await post({ type: 'merge', owner, id: randomUUID(), snapshot: opening }, 400);
  await post(spend, 401, { ...bob, 'X-Expected-Auth-User': session.subject });
  await post(spend, 400, bob);
  assert.deepEqual(await read(bob), { ...empty, owner: other });

  await f.game.prepare(`CREATE TRIGGER refuse_receipt BEFORE INSERT ON profile_inventory_receipts
    BEGIN SELECT RAISE(ABORT, 'fixture interruption'); END`).run();
  assert.deepEqual(await post(spend, 503), { error: 'inventory-unavailable' });
  assert.deepEqual(await read(), reference());
  await f.game.prepare('DROP TRIGGER refuse_receipt').run();
  const pair = await Promise.all([post(spend, 200), post(spend, 200)]);
  assert.deepEqual(pair.sort((a, b) => a.repeated - b.repeated), [debit(spend), debit(spend)]);
  await f.restart();
  assert.deepEqual(await post(spend, 200), debit(spend));
  await post({ ...spend, costs: [stack(1)] }, 409);
  await post({ ...spend, owner: other }, 409, bob);
  const next = { ...spend, id: randomUUID(), expected: hashJson(balance(7)) };
  const competing = { ...next, id: randomUUID() };
  const race = await Promise.all([next, competing].map(value =>
    request(f, alice, 'inventory', 'POST', JSON.stringify(value))));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const winner = race.findIndex(r => r.ok);
  assert.deepEqual(await race[winner].json(), debit([next, competing][winner]));
  assert.deepEqual(await post(spend, 200), debit(spend));
  assert.deepEqual(await read(), reference());
  const count = table => f.game.prepare('SELECT count(*) AS n FROM ' + table).first('n');
  assert.equal(await count('profile_inventory_receipts'), 2);

  const fresh = await localWorker(t);
  const replacement = await login(fresh, email);
  const current = await account(fresh, replacement, 'session', 'POST', 200);
  assert.notEqual(current.id, owner);
  await account(fresh, alice, 'inventory', 'GET', 401);
  await account(fresh, replacement, 'inventory', 'POST', 400, JSON.stringify(spend));
  assert.deepEqual(await account(fresh, replacement, 'inventory', 'GET', 200), { ...empty, owner: current.id });

  const sibling = await login(f, email);
  await account(f, alice, 'session', 'DELETE', 204);
  await post(spend, 401);
  assert.deepEqual(await read(sibling), reference());
  await account(f, sibling, 'profile', 'DELETE', 204);
  assert.equal(await count('profile_inventory_receipts'), 0);
  assert.equal(await count('profile_inventories'), 0);
  assert.deepEqual([...f.outbound, ...fresh.outbound], []);
});
