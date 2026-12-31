import { describe, expect, it } from 'vitest';
import { MATERIAL_DEFINITIONS } from '../../src/content/craftingMaterials';
import { type AccountInventory, decodeAccountInventory, encodeAccountInventory, materialQuantity } from '../../src/domain/accountInventory';
import { materialPrice, quoteTrade, tradeMaterial } from '../../src/domain/materialTrade';
import { createIsolatedAccountStorage } from '../../src/persistence/accountStorage';

const id = 'material:leather-scrap';
const start: AccountInventory = { materials: [{ materialId: id, quantity: 2 }], dungeons: [] };
const sell = quoteTrade(start, id, 'sell');

describe('material exchange', () => {
  it('prices each tier and charges more to buy every material', () => {
    expect(materialPrice(id, 'sell')).toBe(1);
    expect(materialPrice('material:forest-oakheart-wood', 'sell')).toBe(2);
    expect(materialPrice('material:arcane-dust', 'sell')).toBe(4);
    for (const def of MATERIAL_DEFINITIONS) expect(materialPrice(def.id, 'buy')).toBe(materialPrice(def.id, 'sell') * 2);
  });

  it('loads an older balance, sells the last unit, buys back at a markup and keeps the revision at zero silver', () => {
    const before = encodeAccountInventory(start)!;
    expect(JSON.parse(before).format).toBe(3);
    expect(decodeAccountInventory(before)).toEqual({ ok: true, inventory: start });
    let inventory = start;
    for (const side of ['sell', 'sell', 'buy'] as const) {
      const result = tradeMaterial(inventory, quoteTrade(inventory, id, side));
      if (!result.ok) throw Error(result.reason);
      inventory = result.inventory;
      const encoded = encodeAccountInventory(inventory)!;
      expect(JSON.parse(encoded).format).toBe(5);
      expect(decodeAccountInventory(encoded)).toEqual({ ok: true, inventory });
    }
    expect(materialQuantity(inventory, id)).toBe(1);
    expect(inventory.wallet).toEqual({ silver: 0, revision: 3 });
    expect(encodeAccountInventory(start)).toBe(before);
  });

  it('refuses an unknown material, self-priced input, stale quote, unfunded purchase or overflow without mutation', () => {
    for (const bad of [null, { ...sell, price: 1 }, { ...sell, materialId: 'material:fake' }, { ...sell, side: 'steal' }])
      expect(tradeMaterial(start, bad)).toEqual({ ok: false, reason: 'invalid' });
    expect(tradeMaterial(start, { ...sell, owned: 1 })).toEqual({ ok: false, reason: 'changed' });
    expect(tradeMaterial(start, { ...sell, side: 'buy' })).toEqual({ ok: false, reason: 'insufficientSilver' });
    expect(tradeMaterial({ materials: [], dungeons: [] }, { ...sell, owned: 0 })).toEqual({ ok: false, reason: 'empty' });
    const full = { ...start, wallet: { silver: 10, revision: 3 }, materials: [{ materialId: id, quantity: 99 }] as const };
    expect(tradeMaterial(full, quoteTrade(full, id, 'buy'))).toEqual({ ok: false, reason: 'full' });
    expect(full.wallet.silver).toBe(10);
    const rich = { ...start, wallet: { silver: Number.MAX_SAFE_INTEGER, revision: 2 } };
    expect(tradeMaterial(rich, quoteTrade(rich, id, 'sell'))).toEqual({ ok: false, reason: 'limit' });
    for (const wallet of [{ silver: -1, revision: 1 }, { silver: 0.5, revision: 1 }, { silver: 2, revision: 0 }])
      expect(encodeAccountInventory({ ...start, wallet })).toBeNull();
  });

  it('serializes competing confirmations and credits only one', async () => {
    const { storage } = createIsolatedAccountStorage(start);
    const apply = () => storage.mutate(inventory => {
      const trade = tradeMaterial(inventory, sell);
      return trade.ok ? trade.inventory : inventory;
    });
    await Promise.all([apply(), apply()]);
    const after = await storage.load();
    if (!after.ok) throw Error(after.reason);
    expect(after.inventory.wallet).toEqual({ silver: 1, revision: 1 });
    expect(materialQuantity(after.inventory, id)).toBe(1);
    expect(tradeMaterial(after.inventory, sell)).toEqual({ ok: false, reason: 'changed' });
  });
});
