import { assert, describe, expect, it } from 'vitest';
import { GEAR_RARITIES, GEAR_RARITY_LABELS, GEAR_RARITY_VERSION, gearRarityRank, isGearRarity, keepsAcrossRuns,
  type GearRarity } from '../../src/content/gearRarity';
import { HEALING_DRAUGHT_ID, itemCatalog } from '../../src/content/items';
import type { ItemOwnership } from '../../src/content/itemTypes';
import { emptyItemOwnership, grantOwnedItem, keptEquipment, readItemOwnership } from '../../src/domain/items';

const runId = 'attempt-1';
const instance = (ordinal: number, rarity?: GearRarity) =>
  ({ instanceId: `${runId}:reward:${ordinal >> 1}:option:${ordinal & 1}`, itemId: 'item:warding_charm' as const, ...(rarity ? { rarity } : {}) });
const owned = (...equipment: ReturnType<typeof instance>[]): ItemOwnership => ({ ...emptyItemOwnership(), equipment });

describe('gear rarity ladder', () => {
  it('pins the decided tiers in ascending order and keeps Rare and above', () => {
    expect(GEAR_RARITY_VERSION).toBe('gear-rarity-v1');
    expect(GEAR_RARITIES).toEqual(['common', 'uncommon', 'rare', 'epic', 'legendary']);
    expect(GEAR_RARITIES.map(r => GEAR_RARITY_LABELS[r])).toEqual(['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary']);
    expect(GEAR_RARITIES.map(gearRarityRank)).toEqual([0, 1, 2, 3, 4]);
    expect(GEAR_RARITIES.filter(keepsAcrossRuns)).toEqual(['rare', 'epic', 'legendary']);
  });

  it('accepts only exact tier ids', () => {
    for (const rarity of GEAR_RARITIES) expect(isGearRarity(rarity)).toBe(true);
    for (const value of ['Rare', 'RARE', 'mythic', '', ' rare', 'rare ', 2, null, undefined, {}, ['rare']])
      expect(isGearRarity(value), JSON.stringify(value)).toBe(false);
  });
});

describe('equipment instance rarity', () => {
  it('older ownership stays unrated, and an unrated reader rejects any rarity field', () => {
    const plain = owned(instance(0));
    expect(readItemOwnership(plain, runId, itemCatalog)).toEqual({ ok: true, ownership: plain });
    expect(readItemOwnership(owned(instance(0, 'rare')), runId, itemCatalog).ok).toBe(false);
  });

  it('a rated reader requires a known tier on every instance and keeps it', () => {
    const rated = owned(instance(0, 'common'), instance(2, 'legendary'));
    expect(readItemOwnership(rated, runId, itemCatalog, undefined, 'required')).toEqual({ ok: true, ownership: rated });
    for (const bad of [
      owned(instance(0)),
      owned(instance(0, 'rare'), instance(2)),
      owned({ ...instance(0), rarity: 'mythic' as GearRarity }),
      owned({ ...instance(0), rarity: 'Rare' as GearRarity }),
      owned({ ...instance(0), rarity: null as unknown as GearRarity }),
    ]) expect(readItemOwnership(bad, runId, itemCatalog, undefined, 'required').ok, JSON.stringify(bad)).toBe(false);
  });

  it('grants rated equipment only when asked, and never rates consumables', () => {
    const def = itemCatalog['item:aiming_charm'];
    expect(grantOwnedItem(emptyItemOwnership(), def, 'x:loot')!.equipment).toEqual([{ itemId: def.id, instanceId: 'x:loot' }]);
    expect(grantOwnedItem(emptyItemOwnership(), def, 'x:loot', 'epic')!.equipment)
      .toEqual([{ itemId: def.id, instanceId: 'x:loot', rarity: 'epic' }]);
    expect(() => grantOwnedItem(emptyItemOwnership(), itemCatalog[HEALING_DRAUGHT_ID], 'x', 'rare')).toThrow(RangeError);
    const draught = grantOwnedItem(emptyItemOwnership(), itemCatalog[HEALING_DRAUGHT_ID], 'x');
    assert(draught);
    expect(draught.consumables).toEqual([{ itemId: HEALING_DRAUGHT_ID, quantity: 1 }]);
  });

  it('keeps only Rare and above at the end of a run; unrated and consumables never', () => {
    const ownership: ItemOwnership = { ...owned(instance(0, 'common'), instance(1, 'uncommon'), instance(2, 'rare'),
      instance(4, 'epic'), instance(6, 'legendary'), instance(8)), consumables: [{ itemId: HEALING_DRAUGHT_ID, quantity: 3 }] };
    expect(keptEquipment(ownership).map(e => e.rarity)).toEqual(['rare', 'epic', 'legendary']);
    expect(keptEquipment(emptyItemOwnership())).toEqual([]);
  });
});
