import { DatabaseSync } from 'node:sqlite';
import { assert, expect, it, vi } from 'vitest';
import { decodeAccountInventory, encodeAccountInventory } from '../../src/domain/accountInventory';
import { ACCOUNT_INVENTORY_KEYS as keys, GUEST_TRANSFER_KEY, createLocalAccountStorage } from '../../src/persistence/accountStorage';
import { GuestTransfer } from '../../src/persistence/guestTransfer';
import { type InventoryRequest } from '../../src/persistence/profileAccountStorage';
import { ProfileInventories } from '../../src/server/leaderboard/profileInventories';
import { migrate } from '../../src/server/leaderboard/migrations';

const stack = { materialId: 'material:leather-scrap', quantity: 3 } as const;
const snapshot = encodeAccountInventory({ materials: [stack], dungeons: [] })!;
function fixture() {
  const data = new Map([[keys.primary, snapshot], [keys.backup, snapshot]] as [string,string][]);
  const disk = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  const bridge = () => new GuestTransfer('test', () => disk, run => run());
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec("INSERT INTO player_profiles(id,issuer,subject,created_at) VALUES ('one','test','one',1),('two','test','two',1)");
  const accounts = new ProfileInventories(db);
  let login = 'first-login';
  const session = (subject: string) => ({ issuer: 'test', subject, sessionId: login, expiresAt: Date.now() + 100000 });
  const request: InventoryRequest = async (player, command) => {
    if (command?.type === 'resume') return { owner: player, ...accounts.importGuest(player, session(player), command.transfers) };
    assert(command?.type === 'merge');
    return { owner: player, ...accounts.merge(player, session(player), command.id, command.snapshot) };
  };
  const total = (player: string) => {
    const reply = accounts.read(player, session(player));
    assert(reply.ok);
    const result = decodeAccountInventory(reply.envelope);
    assert(result.ok);
    return result.inventory.materials[0]?.quantity ?? 0;
  };
  return { data, disk, bridge, total, request, changeLogin: (id: string) => { login = id; }, close: () => db.close() };
}
const current = () => true;
it('keeps the guest slots until commitment and resumes after losing an acknowledgement', async () => {
  const f = fixture();
  try {
    expect(await f.bridge().merge('one', current, async (...args) => { await f.request(...args); throw Error('lost response'); })).toBe(false);
    expect(f.total('one')).toBe(3);
    expect(f.data.get(keys.primary)).toBe(snapshot);
    const local = createLocalAccountStorage(() => f.disk, async task => task());
    expect((await local.mutate(value => value)).ok).toBe(false);
    expect(await f.bridge().merge('one', current, f.request)).toBe(true);
    expect(f.total('one')).toBe(3);
    expect(f.data.size).toBe(0);
  } finally { f.close(); }
});

it.each([keys.primary, keys.backup, GUEST_TRANSFER_KEY])('recovers a failed cleanup of %s without importing backup again', async key => {
  const f = fixture();
  try {
    const remove = f.disk.removeItem;
    f.disk.removeItem = k => { if (key === k) throw Error('blocked'); remove(k); };
    expect(await f.bridge().merge('one', current, f.request)).toBe(false);
    f.disk.removeItem = remove;
    expect(await f.bridge().merge('one', current, f.request)).toBe(true);
    expect(f.total('one')).toBe(3);
    expect(f.data.size).toBe(0);
  } finally { f.close(); }
});

it('parks an interrupted import on sign-out and never transfers it to another player', async () => {
  const f = fixture();
  try {
    const offline = vi.fn().mockRejectedValue(Error('offline'));
    expect(await f.bridge().merge('one', current, offline)).toBe(false);
    expect(await f.bridge().detach('one', current)).toBe(true);
    expect(f.data.has(keys.primary) || f.data.has(keys.backup)).toBe(false);
    f.changeLogin('second-login');
    f.data.set(keys.primary, snapshot);
    expect(await f.bridge().merge('two', current, f.request)).toBe(true);
    expect(f.total('two')).toBe(3);
    expect(f.total('one')).toBe(0);
    f.changeLogin('returning');
    f.data.set(keys.primary, snapshot);
    expect(await f.bridge().merge('one', current, f.request)).toBe(true);
    expect(f.total('one')).toBe(6);
    expect(f.total('two')).toBe(3);
    expect(f.data.size).toBe(0);
  } finally { f.close(); }
});

it('still imports everything once its owner returns after filling the offline archive', async () => {
  const f = fixture();
  try {
    let found = 1; // The fixture starts with one guest inventory.
    for (let visit = 0; visit < 40; visit++) {
      // A refused sign-out leaves the last guest inventory in place, so nothing new can be found.
      if (!f.data.has(keys.primary)) { f.data.set(keys.primary, snapshot); found++; }
      else if (visit) expect(await f.bridge().detach('one', current)).toBe(false);
      await f.bridge().merge('one', current, vi.fn().mockRejectedValue(Error('offline')));
      await f.bridge().detach('one', current);
    }
    f.changeLogin('returning');
    expect(await f.bridge().merge('one', current, f.request)).toBe(true);
    expect(f.total('one')).toBe(found * stack.quantity);
    expect(f.data.size).toBe(0);
  } finally { f.close(); }
});

it('reopens guest play when a session ends without a sign-out', async () => {
  const f = fixture();
  try {
    const local = createLocalAccountStorage(() => f.disk, async task => task());
    const found = () => local.mutate(value => ({ ...value, materials: [stack] }));
    expect(await f.bridge().merge('one', current, vi.fn().mockRejectedValue(Error('offline')))).toBe(false);
    expect((await found()).ok).toBe(false);
    expect(await f.bridge().release(() => false)).toBe(false);
    expect(f.data.get(keys.primary)).toBe(snapshot);
    expect(await f.bridge().release(() => true)).toBe(true);
    expect((await found()).ok).toBe(true);
    f.changeLogin('returning');
    expect(await f.bridge().merge('one', current, f.request)).toBe(true);
    expect(f.total('one')).toBe(6);
  } finally { f.close(); }
});

it.each(['the archive', 'the marker'])('keeps an unfinished import for its owner when a full device refuses %s', async refused => {
  const f = fixture();
  try {
    expect(await f.bridge().merge('one', current, async () => { throw Error('offline'); })).toBe(false);
    const write = f.disk.setItem;
    f.disk.setItem = (key, value) => {
      if ((key === GUEST_TRANSFER_KEY) === (refused === 'the marker')) throw Error('full');
      write(key, value);
    };
    expect(await f.bridge().release(() => true)).toBe(false);
    expect([f.data.get(keys.primary), f.data.get(keys.backup)]).toEqual([snapshot, snapshot]);
    f.disk.setItem = write;
    expect(await f.bridge().release(() => true)).toBe(true);
    expect(f.data.get(GUEST_TRANSFER_KEY)).toBeUndefined();
    expect(await f.bridge().merge('two', current, f.request)).toBe(true);
    expect(await f.bridge().merge('one', current, f.request)).toBe(true);
    expect([f.total('one'), f.total('two')]).toEqual([3, 0]);
  } finally { f.close(); }
});

it('blocks stale sessions, unknown sources and replacements during transfer', async () => {
  const f = fixture();
  try {
    const request = vi.fn(f.request);
    expect(await f.bridge().merge('one', () => false, request)).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(await f.bridge().merge('one', current, async (...args) => {
      f.data.set(keys.primary, 'future');
      return f.request(...args);
    })).toBe(false);
    expect(await f.bridge().merge('one', current, request)).toBe(false);
    expect(f.data.get(keys.primary)).toBe('future');
    expect(request).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it('keeps both slots available for reviewed recovery after signing out with a corrupt primary', async () => {
  const f = fixture();
  try {
    f.data.set(keys.primary, 'broken');
    const request = vi.fn(f.request);
    expect(await f.bridge().merge('one', current, request)).toBe(false);
    expect(await f.bridge().detach('one', current)).toBe(false);
    expect(await f.bridge().merge('two', current, request)).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(f.data.get(keys.backup)).toBe(snapshot);
    expect(f.data.get(keys.primary)).toBe('broken');
    const storage = createLocalAccountStorage(() => f.disk, async task => task());
    const review = await storage.review();
    assert(review && review.replacement === 'backup');
    expect((await storage.recover(review)).ok).toBe(true);
    expect(await f.bridge().merge('one', current, request)).toBe(true);
    expect(f.total('one')).toBe(3);
    expect(f.total('two')).toBe(0);
  } finally { f.close(); }
});

it('retains a guest copy and original server balance when the combined stash exceeds envelope capacity', async () => {
  const f = fixture();
  try {
    const gear = (prefix: string) => Array.from({ length: 2600 }, (_, i) => ({
      instanceId: prefix + ':floor:123456:reward:12345:piece:' + i, itemId: 'item:warding_charm' as const, rarity: 'rare' as const,
    }));
    const first = encodeAccountInventory({ materials: [stack], dungeons: [], gear: gear('old') });
    const second = encodeAccountInventory({ materials: [stack], dungeons: [], gear: gear('new') });
    assert(first && second);
    f.data.set(keys.primary, first);
    expect(await f.bridge().merge('one', current, f.request)).toBe(true);
    f.changeLogin('next');
    f.data.set(keys.primary, second);
    expect(await f.bridge().merge('one', current, f.request)).toBe(false);
    expect(f.data.get(keys.primary)).toBe(second);
    expect(f.total('one')).toBe(3);
  } finally { f.close(); }
});

it('allows an empty device without Web Locks and refuses a transfer with no writer lock', async () => {
  const f = fixture();
  try {
    const transfer = new GuestTransfer('test', () => f.disk, null);
    const request = vi.fn(f.request);
    expect(await transfer.merge('one', current, request)).toBe(false);
    expect(f.data.get(keys.primary)).toBe(snapshot);
    f.data.clear();
    expect(await transfer.merge('one', current, request)).toBe(true);
    expect(await transfer.detach('one', current)).toBe(true);
    expect(request).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it('keeps a lost response recoverable across quota failure, release and a change of player', async () => {
  const f = fixture();
  try {
    expect(await f.bridge().merge('one', current, async (...args) => { await f.request(...args); throw Error('offline'); })).toBe(false);
    const marker = f.data.get(GUEST_TRANSFER_KEY);
    const write = f.disk.setItem;
    f.disk.setItem = (key, value) => {
      if (key.startsWith(GUEST_TRANSFER_KEY + ':guest:')) throw new DOMException('full', 'QuotaExceededError');
      write(key, value);
    };
    expect(await f.bridge().release(current)).toBe(false);
    expect(f.data.get(keys.primary)).toBe(snapshot);
    expect(f.data.get(GUEST_TRANSFER_KEY)).toBe(marker);
    f.disk.setItem = write;
    expect(await f.bridge().release(current)).toBe(true);
    expect(f.data.has(keys.primary)).toBe(false);
    f.changeLogin('different-owner');
    expect(await f.bridge().merge('two', current, f.request)).toBe(true);
    expect(f.total('two')).toBe(0);
    f.changeLogin('original-owner');
    expect(await f.bridge().merge('one', current, f.request)).toBe(true);
    expect(f.total('one')).toBe(3);
    expect(f.data.size).toBe(0);
  } finally { f.close(); }
});
