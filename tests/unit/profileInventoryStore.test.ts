import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { afterEach, assert, beforeEach, expect, it } from 'vitest';
import { decodeAccountInventory, encodeAccountInventory, type AccountInventory } from '../../src/domain/accountInventory';
import { hashJson } from '../../src/domain/contentIdentity';
import { type InventoryEffect } from '../../src/domain/profileInventory';
import { leaderboardMigrations, migrate } from '../../src/server/leaderboard/migrations';
import { ProfileInventories } from '../../src/server/leaderboard/profileInventories';

let db: DatabaseSync;
let store: ProfileInventories;
const session = { issuer: 'first', subject: 'one', expiresAt: Date.now() + 600_000, sessionId: 'session' };
const stack = { materialId: 'material:leather-scrap', quantity: 60 } as const;
const known: AccountInventory = { materials: [stack], dungeons: [], progress: { xp: 12, recipes: ['recipe:revive-kit'] } };
const envelope = encodeAccountInventory(known)!;
const reward: InventoryEffect = { xp: 10, learn: ['recipe:aiming-charm'], grant: [stack], spend: [], remove: [],
  deposit: [{ instanceId: 'kept:reward:1', itemId: 'item:warding_charm', rarity: 'rare' }] };

function read(): AccountInventory {
  const result = store.read('one', session);
  assert(result.ok);
  const decoded = decodeAccountInventory(result.envelope);
  assert(decoded.ok);
  return decoded.inventory;
}

/** The deployed schema before this table was adopted, as a private shop database left it. */
function previousSchema() {
  db = new DatabaseSync(':memory:');
  for (const migration of leaderboardMigrations.slice(0,10)) db.exec(migration);
  db.exec(`PRAGMA user_version = 10;
    INSERT INTO player_profiles(id,issuer,subject,created_at) VALUES ('one','first','one',1), ('two','first','two',1);
    CREATE TABLE profile_inventories(player_id TEXT PRIMARY KEY REFERENCES player_profiles(id), envelope TEXT NOT NULL) STRICT;`);
}

beforeEach(() => {
  previousSchema();
  migrate(db);
  store = new ProfileInventories(db);
});
afterEach(() => db.close());

it('shares existing shop balances and preserves receipts across provider replacements', () => {
  db.prepare("INSERT INTO profile_inventories VALUES ('one',?)").run(envelope);
  const id = randomUUID();
  expect(store.merge('one', session, id, envelope)).toMatchObject({ ok: true, repeated: false });
  store = new ProfileInventories(db);
  expect(store.merge('one', session, id, envelope)).toMatchObject({ ok: true, repeated: true });
  expect(read().materials[0].quantity).toBe(99);
  expect(store.merge('one', session, randomUUID(), envelope).ok).toBe(false);
  expect(store.merge('one', session, id, encodeAccountInventory({ materials: [], dungeons: [] })!).ok).toBe(false);
  expect(store.merge('two', { ...session, sessionId: 'other', subject: 'two' }, id, envelope).ok).toBe(false);
});

it('keeps a balance saved before the upgrade and drops one left by a deleted player', () => {
  db.close();
  previousSchema();
  db.prepare("INSERT INTO profile_inventories VALUES ('one', ?), ('two', ?)").run(envelope, envelope);
  db.exec("UPDATE player_profiles SET deleted_at = 5 WHERE id = 'two'");
  migrate(db);
  migrate(db); // A restart must not repeat the upgrade.
  store = new ProfileInventories(db);
  expect(read()).toEqual(known);
  expect(db.prepare('SELECT player_id FROM profile_inventories').all()).toEqual([{ player_id: 'one' }]);
});

it('posts server rewards once and refuses stale spends, wrong owners and revoked sessions', () => {
  expect(store.applyVerified('one', 'run:1:grant', reward).ok).toBe(true);
  expect(store.applyVerified('one', 'run:1:grant', reward)).toMatchObject({ ok: true, repeated: true });
  expect(store.applyVerified('one', 'run:1:grant', { ...reward, xp: 30 }).ok).toBe(false);
  const before = read(), request = randomUUID();
  expect(before).toMatchObject({ progress: { xp: 10, recipes: reward.learn }, gear: reward.deposit });
  expect(store.read('two', session).ok).toBe(false);
  expect(store.spend('two', session, request, hashJson(before), [stack]).ok).toBe(false);
  expect(store.spend('one', session, request, hashJson(before), [stack]).ok).toBe(true);
  expect(store.spend('one', session, request, hashJson(before), [stack])).toMatchObject({ ok: true, repeated: true });
  expect(store.spend('one', session, randomUUID(), hashJson(before), [stack]).ok).toBe(false);
  expect(read().materials).toEqual([]);
  db.exec("INSERT INTO revoked_provider_sessions VALUES ('first','session')");
  expect(store.read('one', session).ok).toBe(false);
  expect(store.merge('one', session, randomUUID(), envelope).ok).toBe(false);
});

it('rolls back both sides on a failed receipt, and removes data when the account is deleted', () => {
  db.exec("CREATE TRIGGER interrupt BEFORE INSERT ON profile_inventory_receipts BEGIN SELECT RAISE(ABORT,'full'); END");
  expect(store.applyVerified('one', 'win', reward).ok).toBe(false);
  expect(read().materials).toEqual([]);
  db.exec('DROP TRIGGER interrupt');
  expect(store.applyVerified('one', 'win', reward).ok).toBe(true);
  db.exec("UPDATE player_profiles SET deleted_at = 10 WHERE id='one'");
  expect(db.prepare('SELECT * FROM profile_inventories').all()).toEqual([]);
  expect(db.prepare('SELECT * FROM profile_inventory_receipts').all()).toEqual([]);
  expect(store.applyVerified('one', 'second', reward).ok).toBe(false);
});

it('refuses unknown account formats instead of starting over', () => {
  const future = JSON.parse(envelope);
  future.format = 100;
  db.prepare("INSERT INTO profile_inventories VALUES ('one',?)").run(JSON.stringify(future));
  expect(store.read('one', session)).toEqual({ ok: false, reason: 'unavailable' });
  expect(store.applyVerified('one', 'new', reward).ok).toBe(false);
  expect(db.prepare('SELECT envelope FROM profile_inventories').get()?.envelope).toBe(JSON.stringify(future));
});

it('recognizes a restored guest snapshot before its transfer ID existed and distinguishes an independent pickup', () => {
  const snapshot = (id: string) => encodeAccountInventory({ materials: [{ ...stack, quantity: 2 }],
    dungeons: [{ id, taken: { 'floor:1:node:0': [2] } }], wallet: { silver: 6, revision: 1 } })!;
  const first = snapshot('first-dungeon');
  expect(store.importGuest('one', session, [{ id: randomUUID(), snapshot: first }, { id: randomUUID(), snapshot: first }]))
    .toMatchObject({ ok: true, repeated: false });
  expect(read()).toMatchObject({ materials: [{ quantity: 2 }], wallet: { silver: 6 } });
  const restoredId = randomUUID();
  store = new ProfileInventories(db);
  expect(store.merge('one', { ...session, sessionId: 'restore' }, restoredId, first))
    .toMatchObject({ ok: true, repeated: true });
  const later = { ...session, sessionId: 'new' }, other = snapshot('another-dungeon');
  expect(store.merge('one', later, restoredId, other)).toEqual({ ok: false, reason: 'conflict' });
  expect(store.merge('one', later, randomUUID(), other)).toMatchObject({ ok: true, repeated: false });
  expect(read()).toMatchObject({ materials: [{ quantity: 4 }], wallet: { silver: 12 } });
});

it('combines previously deposited gear with new earnings without reversing an intervening spend', () => {
  const gearOnly = { materials: [], dungeons: [], gear: reward.deposit };
  const snapshot = encodeAccountInventory(gearOnly)!;
  expect(store.merge('one', session, randomUUID(), snapshot).ok).toBe(true);
  expect(store.applyVerified('one', 'earned', { ...reward, deposit: [] }).ok).toBe(true);
  expect(store.spend('one', session, randomUUID(), hashJson(read()), [{ ...stack, quantity: 10 }]).ok).toBe(true);
  const later = encodeAccountInventory({ ...gearOnly, materials: [{ ...stack, quantity: 3 }],
    dungeons: [{ id: 'new-dungeon', taken: { 'floor:1:node:0': [3] } }] })!;
  expect(store.importGuest('one', { ...session, sessionId: 'return' },
    [{ id: randomUUID(), snapshot }, { id: randomUUID(), snapshot: later }]).ok).toBe(true);
  expect(read()).toMatchObject({ gear: reward.deposit, materials: [{ quantity: 53 }] });
});
