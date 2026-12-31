import { expect, it, vi } from 'vitest';
import { encodeAccountInventory, type AccountInventory } from '../../src/domain/accountInventory';
import { createProfileAccountStorage, type InventoryRequest } from '../../src/persistence/profileAccountStorage';
import { accountStorageForEntry } from '../../src/persistence/accountStorage';
import { resolveAppEntry } from '../../src/app/routes';

const item = { materialId: 'material:arcane-dust', quantity: 2 } as const;
const before: AccountInventory = { materials: [item], dungeons: [] };
const after = { ...before, materials: [] };
const reply = (account: AccountInventory) => ({ ok: true, owner: 'a', repeated: false, envelope: encodeAccountInventory(account) });

it('uses profile ownership, sends only a debit and refuses client-created assets', async () => {
  const request = vi.fn<InventoryRequest>(async (_, command) => reply(command ? after : before));
  const store = createProfileAccountStorage('a', () => true, request);
  expect(await store.mutate(() => after)).toEqual({ ok: true });
  expect(request.mock.calls[1][1]).toMatchObject({ type: 'spend', owner: 'a', costs: [item] });
  for (const proposed of [{ ...after, progress: { xp: 10, recipes: [] } }, { ...before, materials: [{ ...item, quantity: 90 }] }])
    expect((await store.mutate(() => proposed)).ok).toBe(false);
  expect((await store.mutate(value => value)).ok).toBe(true);
  expect(request.mock.calls.filter(([, command]) => !!command)).toHaveLength(1);
  expect(await store.review()).toBeNull();
});

it('blocks offline or cross-account reads and never retries an uncertain write', async () => {
  let current = true;
  const request = vi.fn<InventoryRequest>(async () => reply(before));
  const store = createProfileAccountStorage('a', () => current, request);
  request.mockRejectedValueOnce(Error('offline'));
  expect((await store.load()).ok).toBe(false);
  request.mockResolvedValueOnce({ ...reply(before), owner: 'b' });
  expect((await store.load()).ok).toBe(false);
  request.mockResolvedValueOnce(reply(before)).mockRejectedValueOnce(Error('lost reply'));
  expect(await store.mutate(() => after)).toEqual({ ok: false, reason: 'uncertain' });
  expect(request.mock.calls.filter(([, command]) => !!command)).toHaveLength(1);
  request.mockImplementationOnce(async () => { current = false; return reply(before); });
  expect((await store.load()).ok).toBe(false);
});

it('never constructs either provider on testing routes', () => {
  const store = createProfileAccountStorage('a', () => true, vi.fn());
  const factories = { local: vi.fn(() => store), profile: vi.fn(() => store) };
  for (const path of ['/map','/battle','/run','/dungeon']) for (const signedIn of [true,false])
    expect(accountStorageForEntry(resolveAppEntry(path), { signedIn }, factories)).toBeNull();
  expect(factories.local).not.toHaveBeenCalled();
  expect(factories.profile).not.toHaveBeenCalled();
  expect(accountStorageForEntry(resolveAppEntry('/', '?game=dungeon'), { signedIn: true }, factories)).toBe(store);
});
