import { assert, describe, expect, it } from 'vitest';
import type { MaterialId } from '../../src/content/craftingMaterials';
import { ACCOUNT_INVENTORY_SAVE_KIND, claimMaterialPickup, decodeAccountInventory, emptyAccountInventory, encodeAccountInventory, grantMaterials,
  materialQuantity, PICKUP_RECEIPT_LIMIT, readAccountInventory, type AccountInventory } from '../../src/domain/accountInventory';
import { hashJson } from '../../src/domain/contentIdentity';
import { createLocalAccountStorage, type AccountLock } from '../../src/persistence/accountStorage';

const ore = 'material:quarry-iron-ore' as MaterialId, dust = 'material:arcane-dust' as MaterialId;
const pile = [{ materialId: dust, quantity: 2 }, { materialId: ore, quantity: 3 }];
const key = (n = 5) => `run-1:floor:1:reward:0:loot:${n}`;
const claim = (inventory: AccountInventory, k = key(), offered = pile) => {
  const r = claimMaterialPickup(inventory, k, offered); assert(r.ok, JSON.stringify(r)); return r;
};
const owning = (quantity: number) => { const r = grantMaterials(emptyAccountInventory(), [{ materialId: ore, quantity }]); assert(r.ok); return r.inventory; };

describe('claimMaterialPickup', () => {
  it('grants once and replays the recorded grant for a repeated key', () => {
    const first = claim(emptyAccountInventory());
    expect(first).toMatchObject({ replayed: false, accepted: pile, refused: [] });
    expect(first.inventory.pickups).toEqual([{ key: key(), accepted: pile }]);
    const retry = claim(first.inventory);
    expect(retry).toEqual({ ok: true, inventory: first.inventory, accepted: pile, refused: [], replayed: true });
    expect(materialQuantity(retry.inventory, ore)).toBe(3);
  });

  it('refuses overflow, leaves it with the pile, and lets a later claim with a lower remaining key take it', () => {
    const near = owning(98);
    const first = claim(near);
    expect(first.accepted).toEqual([{ materialId: dust, quantity: 2 }, { materialId: ore, quantity: 1 }]);
    expect(first.refused).toEqual([{ materialId: ore, quantity: 2 }]);
    expect(claim(first.inventory).refused).toEqual([{ materialId: ore, quantity: 2 }]);
    // Spending makes room; the pile now holds 2 units, so the next claim has a new key.
    const room = { ...first.inventory, materials: first.inventory.materials.map(s => s.materialId === ore ? { ...s, quantity: 90 } : s) };
    const second = claim(room, key(2), [{ materialId: ore, quantity: 2 }]);
    expect(second).toMatchObject({ replayed: false, accepted: [{ materialId: ore, quantity: 2 }], refused: [] });
    expect(second.inventory.pickups.map(r => r.key)).toEqual([key(), key(2)]);
  });

  it('records nothing when nothing fits', () => {
    const full = { ...owning(99), materials: [{ materialId: dust, quantity: 99 }, { materialId: ore, quantity: 99 }] };
    const result = claim(full);
    expect(result).toMatchObject({ replayed: false, accepted: [], refused: pile });
    expect(result.inventory).toBe(full);
  });

  it('retains all retry identities, refuses new grants at capacity and rejects malformed claims', () => {
    let inventory = emptyAccountInventory();
    for (let i = 0; i < PICKUP_RECEIPT_LIMIT; i++) inventory = claim({ ...inventory, materials: [] }, `k${i}`, [{ materialId: ore, quantity: 1 }]).inventory;
    expect(inventory.pickups).toHaveLength(PICKUP_RECEIPT_LIMIT);
    expect(inventory.pickups[0].key).toBe('k0');
    const one=[{materialId:ore,quantity:1}];
    expect(claimMaterialPickup(inventory,'new',one)).toEqual({ok:false,reason:'receiptCapacity'});
    expect(claim(inventory,'k0',one)).toMatchObject({inventory,accepted:one,replayed:true});
    const full={...inventory,materials:[{materialId:ore,quantity:99}]};
    expect(claim(full,'new',one)).toEqual({ok:true,inventory:full,accepted:[],refused:one,replayed:false});
    for (const [k, offered] of [['', pile], ['bad key', pile], ['x'.repeat(161), pile], [key(), [{ materialId: ore, quantity: 0 }]],
      [key(), [{ materialId: 'material:nope', quantity: 1 }]]] as const)
      expect(claimMaterialPickup(emptyAccountInventory(), k, offered as never)).toEqual({ ok: false, reason: 'invalidPickup' });
    // A replay whose recorded grant exceeds what is offered now is inconsistent, not a silent success.
    const done = claim(emptyAccountInventory()).inventory;
    expect(claimMaterialPickup(done, key(), [{ materialId: ore, quantity: 1 }])).toEqual({ ok: false, reason: 'invalidPickup' });
  });
});

describe('account inventory format 2', () => {
  it('round-trips receipts and reads format 1 saves as accounts with no receipts', () => {
    const withReceipt = claim(owning(4)).inventory;
    expect(decodeAccountInventory(encodeAccountInventory(withReceipt)!)).toEqual({ ok: true, inventory: withReceipt });
    const v1Body = { kind: ACCOUNT_INVENTORY_SAVE_KIND, format: 1, inventory: { materials: [{ materialId: ore, quantity: 4 }] } };
    expect(decodeAccountInventory(JSON.stringify({ ...v1Body, digest: hashJson(v1Body) })))
      .toEqual({ ok: true, inventory: { ...emptyAccountInventory(), materials: [{ materialId: ore, quantity: 4 }] } });
    const v1WithReceipts = { ...v1Body, inventory: { ...v1Body.inventory, pickups: [] } };
    expect(decodeAccountInventory(JSON.stringify({ ...v1WithReceipts, digest: hashJson(v1WithReceipts) }))).toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects duplicate, empty, oversized or out-of-range receipts', () => {
    const r = { key: key(), accepted: pile };
    for (const pickups of [[r, r], [{ key: key(), accepted: [] }], [{ key: 'bad key', accepted: pile }],
      Array.from({ length: PICKUP_RECEIPT_LIMIT + 1 }, (_, i) => ({ key: `k${i}`, accepted: pile })),
      [{ key: key(), accepted: [{ materialId: ore, quantity: 100 }] }], [{ key: key(), accepted: [...pile].reverse() }]])
      expect(readAccountInventory({ ...emptyAccountInventory(), pickups }), JSON.stringify(pickups).slice(0, 80)).toBeNull();
  });

  it('upgrades a stored format 1 save on the first receipt write', async () => {
    const data = new Map<string, string>(), direct: AccountLock = async action => action();
    const v1Body = { kind: ACCOUNT_INVENTORY_SAVE_KIND, format: 1, inventory: { materials: [{ materialId: ore, quantity: 4 }] } };
    data.set('tactics-guru:account:inventory:primary:v1', JSON.stringify({ ...v1Body, digest: hashJson(v1Body) }));
    const store = createLocalAccountStorage(() => ({ getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: k => { data.delete(k); } }), direct);
    expect(await store.mutate(inventory => claim(inventory).inventory)).toEqual({ ok: true });
    const primary = JSON.parse(data.get('tactics-guru:account:inventory:primary:v1')!);
    expect(primary.format).toBe(2);
    expect(primary.inventory.pickups).toHaveLength(1);
    expect(JSON.parse(data.get('tactics-guru:account:inventory:backup:v1')!).format).toBe(1);
  });
});
