import { describe, expect, it } from 'vitest';
import { emptyAccountInventory, decodeAccountInventory, encodeAccountInventory, type AccountInventory } from '../../src/domain/accountInventory';
import { mergeProfileInventory, applyInventoryEffect, type InventoryEffect } from '../../src/domain/profileInventory';
import { hashJson } from '../../src/domain/contentIdentity';

const stack = { materialId: 'material:leather-scrap', quantity: 60 } as const;
const charm = { instanceId: 'old:reward:1', itemId: 'item:warding_charm', rarity: 'rare' } as const;
const profile: AccountInventory = {
  materials: [stack], dungeons: [{ id: 'floor-a', taken: { 'floor:2:node:0': [2, 1] } }],
  gear: [charm], wallet: { revision: 4, silver: 3 }, progress: { xp: 31, recipes: ['recipe:aiming-charm'] },
};
const guest: AccountInventory = {
  materials: [stack], dungeons: [{ id: 'floor-a', taken: { 'floor:2:node:0': [1, 3] } }],
  gear: [charm, { ...charm, instanceId: 'other:reward:2' }], wallet: { revision: 1, silver: 7 },
  progress: { xp: 11, recipes: ['recipe:aiming-charm', 'recipe:revive-kit'] },
};
const effect: InventoryEffect = { grant: [], spend: [stack], xp: 9, learn: ['recipe:healing-draught'], deposit: [], remove: [charm.instanceId] };

describe('profile inventory', () => {
  it('unions by stable identity, caps counts, merges pickup evidence and preserves the higher XP', () => {
    const merged = mergeProfileInventory(profile, guest);
    expect(merged).toEqual({ materials: [{ ...stack, quantity: 99 }], gear: guest.gear,
      dungeons: [{ id: 'floor-a', taken: { 'floor:2:node:0': [2, 3] } }],
      progress: { xp: 31, recipes: ['recipe:aiming-charm', 'recipe:revive-kit'] }, wallet: { silver: 10, revision: 5 } });
    expect(mergeProfileInventory(guest, profile)?.progress).toEqual(merged?.progress);
    expect(profile.materials[0].quantity).toBe(60);
    expect(mergeProfileInventory(emptyAccountInventory(), { ...guest, gear: Array.from({ length: 160 }, (_, i) =>
      ({ ...charm, instanceId: 'held:piece:' + i })) })?.gear).toHaveLength(160);
  });

  it('rejects identity collisions and arithmetic overflow without changing the account', () => {
    expect(mergeProfileInventory(profile, { ...guest, gear: [{ ...charm, rarity: 'epic' }] })).toBeNull();
    expect(mergeProfileInventory(profile, { ...guest, wallet: { silver: Number.MAX_SAFE_INTEGER, revision: 1 } })).toBeNull();
    expect(mergeProfileInventory(profile, { ...guest, dungeons: [{ id: 'floor-a', taken: { 'floor:2:node:0': [1] } }] })).toBeNull();
  });

  it('keeps legacy writer identities until progress is present and rejects version smuggling', () => {
    const { progress: _, ...previous } = profile;
    expect(JSON.parse(encodeAccountInventory(previous)!).format).toBe(5);
    const encoded = encodeAccountInventory(profile)!;
    expect(JSON.parse(encoded).format).toBe(6);
    expect(decodeAccountInventory(encoded)).toEqual({ ok: true, inventory: profile });
    const { digest: ignored, ...body } = JSON.parse(encoded);
    body.format = 5;
    expect(decodeAccountInventory(JSON.stringify({ ...body, digest: hashJson(body) })).ok).toBe(false);
    for (const progress of [{ xp: -1, recipes: [] }, { xp: 0, recipes: ['recipe:bad'] },
      { xp: 0, recipes: ['recipe:revive-kit', 'recipe:aiming-charm'] },
      { xp: 4, recipes: ['recipe:revive-kit', 'recipe:revive-kit'] }, { xp: 1.5, recipes: [] }])
      expect(encodeAccountInventory({ ...guest, progress } as AccountInventory)).toBeNull();
  });

  it('applies trusted effects as a single change or refuses all fields', () => {
    const updated = applyInventoryEffect(profile, effect)!;
    expect(updated.progress).toEqual({ xp: 40, recipes: ['recipe:aiming-charm', 'recipe:healing-draught'] });
    expect(updated.gear).toBeUndefined();
    expect(updated.materials).toEqual([]);
    expect(applyInventoryEffect(updated, { ...effect, remove: [], spend: [], deposit: [charm], grant: [stack] })?.gear).toEqual([charm]);
    for (const bad of [{ grant: [stack], spend: [] }, { xp: -1 }, { remove: ['missing'] }, { remove: [], deposit: [{ ...charm, rarity: 'common' }] },
      { learn: ['recipe:nope'] }, { spend: [{ ...stack, quantity: 100 }] }])
      expect(applyInventoryEffect(profile, { ...effect, ...bad } as InventoryEffect)).toBeNull();
  });
});
