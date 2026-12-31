import { assert, expect, it } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { currentFloor, freshLocalDungeon, shopLocation, withMaterials } from '../../src/domain/dungeon';
import { MATERIAL_SHOP, quoteTrade } from '../../src/domain/materialTrade';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { ACCOUNT_INVENTORY_KEYS, createLocalAccountStorage } from '../../src/persistence/accountStorage';
import { encodeAccountInventory, type AccountInventory } from '../../src/domain/accountInventory';
import { atCell } from '../helpers/dungeonFixtures';

const id = 'material:arcane-dust';
const start: AccountInventory = { materials: [{ materialId: id, quantity: 2 }], dungeons: [] };
const quote = quoteTrade(start, id, 'sell');
const initial = { ...withMaterials(freshLocalDungeon('shop-save', 44)), shops: MATERIAL_SHOP } as const;
const here = atCell(initial, shopLocation(currentFloor(initial))!);

function setup(state = here) {
  const data = new Map<string, string>([[ACCOUNT_INVENTORY_KEYS.primary, encodeAccountInventory(start)!]]);
  let beforeWrite = () => {};
  const disk = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, text: string) => { data.set(key, text); },
    removeItem: (key: string) => { data.delete(key); },
  };
  const storage = createDungeonStorage(() => disk);
  const account = createLocalAccountStorage(() => disk, async action => { beforeWrite(); return action(); });
  assert(storage.save(state).ok);
  const owner = new DungeonSession(state, storage, null, undefined, action => { void action(); });
  owner.setMaterialAccount(() => account);
  assert(owner.continue(owner.inspect()));
  return { data, owner, disk, account, before: (fn: () => void) => { beforeWrite = fn; } };
}

it('trades against a saved visit, survives Continue and never rotates Dungeon saves', async () => {
  const { owner, data, account } = setup();
  const primary = data.get(DUNGEON_KEYS.primary);
  const shop = owner.materialShop();
  assert(shop);
  expect(await shop.load()).toEqual(start);
  expect(await shop.exchange(quote)).toMatchObject({ ok: true });
  expect(await shop.exchange(quote)).toEqual({ ok: false, reason: 'changed' });
  expect(data.get(DUNGEON_KEYS.primary)).toBe(primary);
  owner.dispose();
  expect(await shop.exchange(quote)).toEqual({ ok: false, reason: 'changed' });
  const inventory = await account.load();
  assert(inventory.ok);
  expect(inventory.inventory).toMatchObject({ materials: [{ quantity: 1 }], wallet: { silver: 4, revision: 1 } });
});

it('keeps testing, older and off-tile saves out of the shop', () => {
  const isolated = new DungeonSession(here, null, null);
  expect(isolated.materialShop()).toBeNull();
  expect(setup(initial).owner.materialShop()).toBeNull();
  const { shops, ...old } = here;
  expect(shops).toBe(MATERIAL_SHOP);
  expect(setup(old).owner.materialShop()).toBeNull();
});

it.each(['account', 'primary', 'backup', 'dispose'] as const)('rechecks %s after the account lock wait', async change => {
  const { owner, before, data } = setup();
  const shop = owner.materialShop()!;
  before(() => {
    if (change === 'account') owner.setMaterialAccount(null);
    else if (change === 'dispose') owner.dispose();
    else data.set(DUNGEON_KEYS[change], 'changed elsewhere');
  });
  expect(await shop.exchange(quote)).toEqual({ ok: false, reason: 'changed' });
  expect(data.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe(encodeAccountInventory(start));
});

it('preserves both balances on a failed primary write', async () => {
  const { owner, disk, account } = setup();
  const write = disk.setItem;
  disk.setItem = (key, value) => {
    if (key === ACCOUNT_INVENTORY_KEYS.primary) throw Error('full');
    write(key, value);
  };
  expect(await owner.materialShop()!.exchange(quote)).toEqual({ ok: false, reason: 'uncertain' });
  expect(await account.load()).toMatchObject({ ok: true, inventory: start });
});
