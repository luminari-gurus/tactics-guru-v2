import { assert, describe, expect, it } from 'vitest';
import type { MaterialId } from '../../src/content/craftingMaterials';
import { ACCOUNT_INVENTORY_MAX_CODE_UNITS, ACCOUNT_INVENTORY_SAVE_KIND, claimMaterialPickup, decodeAccountInventory, emptyAccountInventory,
  encodeAccountInventory, forgetDungeons, grantMaterials, materialQuantity, readAccountInventory, type AccountInventory } from '../../src/domain/accountInventory';
import { hashJson } from '../../src/domain/contentIdentity';

const ore = 'material:quarry-iron-ore' as MaterialId, dust = 'material:arcane-dust' as MaterialId;
const key = 'floor:1:reward:0:loot';
const pile = (dustLeft = 2, oreLeft = 3) => ({ key, materials: [{ materialId: dust, quantity: 2, remaining: dustLeft }, { materialId: ore, quantity: 3, remaining: oreLeft }] });
const claim = (inventory: AccountInventory, source = pile(), dungeon = 'run-1') => {
  const r = claimMaterialPickup(inventory, dungeon, source); assert(r.ok, JSON.stringify(r)); return r;
};
const owning = (quantity: number) => { const r = grantMaterials(emptyAccountInventory(), [{ materialId: ore, quantity }]); assert(r.ok); return r.inventory; };
const spend = (inventory: AccountInventory, quantity: number): AccountInventory => ({ ...inventory,
  materials: inventory.materials.map(stack => stack.materialId === ore ? { ...stack, quantity } : stack) });

describe('claimMaterialPickup', () => {
  it('grants once, then gives a retry or an older save nothing more', () => {
    const first = claim(emptyAccountInventory());
    expect(first).toMatchObject({ accepted: [{ materialId: dust, quantity: 2 }, { materialId: ore, quantity: 3 }], left: [] });
    expect(first.inventory.dungeons).toEqual([{ id: 'run-1', taken: { [key]: [2, 3] } }]);
    expect(claim(first.inventory)).toEqual({ ok: true, inventory: first.inventory, accepted: [], left: [] });
  });

  it('leaves overflow behind and gives only that when there is room again, from a current or an older save', () => {
    const first = claim(owning(98));
    expect(first).toMatchObject({ accepted: [{ materialId: dust, quantity: 2 }, { materialId: ore, quantity: 1 }], left: [{ materialId: ore, quantity: 2 }] });
    expect(claim(first.inventory)).toMatchObject({ inventory: first.inventory, accepted: [], left: [{ materialId: ore, quantity: 2 }] });
    for (const save of [pile(0, 2), pile()]) {
      const second = claim(spend(first.inventory, 90), save);
      expect(second).toMatchObject({ accepted: [{ materialId: ore, quantity: 2 }], left: [] });
      expect(materialQuantity(second.inventory, ore)).toBe(92);
      expect(second.inventory.dungeons).toEqual([{ id: 'run-1', taken: { [key]: [2, 3] } }]);
    }
  });

  it('records nothing when nothing fits', () => {
    const full: AccountInventory = { materials: [{ materialId: dust, quantity: 99 }, { materialId: ore, quantity: 99 }], dungeons: [] };
    expect(claim(full).inventory).toBe(full);
    expect(claim(full).left).toEqual([{ materialId: dust, quantity: 2 }, { materialId: ore, quantity: 3 }]);
  });

  it('does not repeat units the dungeon already gave up when the account goes back to an older copy', () => {
    const restored = emptyAccountInventory();
    expect(claim(restored, pile(0, 0))).toMatchObject({ inventory: restored, accepted: [], left: [] });
    const partial = claim(restored, pile(0, 2));
    expect(partial.accepted).toEqual([{ materialId: ore, quantity: 2 }]);
    expect(partial.inventory.dungeons).toEqual([{ id: 'run-1', taken: { [key]: [2, 3] } }]);
  });

  it('keeps each dungeon apart and can forget one', () => {
    const both = claim(claim(emptyAccountInventory()).inventory, pile(), 'run-2').inventory;
    expect(materialQuantity(both, ore)).toBe(6);
    expect(forgetDungeons(both, ['run-1'])).toEqual({ ...both, dungeons: [both.dungeons[1]] });
    expect(forgetDungeons(both, [])).toBe(both);
  });

  it('rejects malformed claims', () => {
    const [first] = pile().materials;
    for (const [dungeon, source] of [['bad id', pile()], ['run-1', { ...pile(), key: 'reward:0' }], ['run-1', { key, materials: [] }],
      ['run-1', { key, materials: [first, first] }], ['run-1', { key, materials: [{ ...first, remaining: 3 }] }],
      ['run-1', { key, materials: [{ ...first, materialId: 'material:nope' as MaterialId }] }]] as const)
      expect(claimMaterialPickup(emptyAccountInventory(), dungeon, source)).toEqual({ ok: false, reason: 'invalidPickup' });
    const lowered = { ...pile(), materials: [{ materialId: dust, quantity: 1, remaining: 1 }] };
    expect(claimMaterialPickup(claim(emptyAccountInventory()).inventory, 'run-1', lowered)).toEqual({ ok: false, reason: 'invalidPickup' });
  });
});

describe('account inventory format 3', () => {
  const sign = (format: number, inventory: unknown) => {
    const body = { kind: ACCOUNT_INVENTORY_SAVE_KIND, format, inventory };
    return JSON.stringify({ ...body, digest: hashJson(body) });
  };

  it('round-trips ledgers, reads format 1 and refuses the development-only format 2', () => {
    const { inventory } = claim(owning(4));
    expect(decodeAccountInventory(encodeAccountInventory(inventory)!)).toEqual({ ok: true, inventory });
    const materials = [{ materialId: ore, quantity: 4 }];
    expect(decodeAccountInventory(sign(1, { materials }))).toEqual({ ok: true, inventory: { materials, dungeons: [] } });
    expect(decodeAccountInventory(sign(1, { materials, dungeons: [] }))).toEqual({ ok: false, reason: 'invalid' });
    expect(decodeAccountInventory(sign(2, { materials, pickups: [] }))).toEqual({ ok: false, reason: 'unknownFormat' });
  });

  it('rejects malformed ledgers', () => {
    const ledger = { id: 'run-1', taken: { [key]: [2, 3] } };
    for (const dungeons of [[ledger, ledger], [{ ...ledger, id: 'bad id' }], [{ ...ledger, taken: {} }], [{ ...ledger, taken: { other: [1] } }],
      [{ ...ledger, taken: { [key]: [] } }], [{ ...ledger, taken: { [key]: [0, 0] } }], [{ ...ledger, taken: { [key]: [-1, 2] } }],
      [{ ...ledger, taken: { [key]: [100] } }], [{ ...ledger, taken: null }], [{ ...ledger, extra: 1 }], {}])
      expect(readAccountInventory({ materials: [], dungeons }), JSON.stringify(dungeons)).toBeNull();
  });

  it('fits every source of the longest dungeon a save can hold, twice over', () => {
    // A floor takes over 5 KB of the 1 MiB dungeon save, and holds at most four victories and two nodes.
    const taken = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [0, 1, 2, 3].map(r => [`floor:${i + 1}:reward:${r}:loot`, [3, 1]])
      .concat([0, 1].map(n => [`floor:${i + 1}:node:${n}`, [3]]))).flat());
    const text = encodeAccountInventory({ materials: [], dungeons: ['a', 'b'].map(id => ({ id, taken })) });
    assert(text, 'the ledger must fit');
    expect(text.length).toBeLessThanOrEqual(ACCOUNT_INVENTORY_MAX_CODE_UNITS);
  });
});
