import { assert, describe, expect, it } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { classGearCatalog, itemCatalog } from '../../src/content/items';
import type { EquipmentSlot, ItemId, ItemOwnership } from '../../src/content/itemTypes';
import type { HeroId } from '../../src/content/types';
import { changePreparation, preparationItemTarget, projectOwnedCatalog, readItemOwnership, refitParty, wornMaxHp } from '../../src/domain/items';
import { awardHero, progressHero, readProgressHero, type ProgressHero } from '../../src/domain/progression';
import { itemCatalogIdentity } from '../../src/domain/rewards';
import { itemEffectText } from '../../src/ui/itemEffectText';

const items = classGearCatalog, base = dungeonContent.catalog;
const boundary = { runId: 'gear', revision: 0, encounterId: 'e', boundaryId: 'b', itemRevision: 0 };
interface Party { readonly party: readonly ProgressHero[]; readonly ownership: ItemOwnership }
/** One owned copy of each item, with its item ID as the instance ID. */
const start = (...itemIds: ItemId[]): Party => ({
  party: (['fighter', 'ranger', 'mage'] as const).map(id => progressHero(id, 0, base.heroes[id].stats.maxHp, base)),
  ownership: { consumables: [], equipment: itemIds.map(itemId => ({ itemId, instanceId: itemId })), assignments: [] },
});
function change({ party, ownership }: Party, type: 'equipItem' | 'unequipItem', itemId: ItemId, heroId: HeroId) {
  const def = items[itemId];
  assert(def.kind === 'equipment');
  return changePreparation(ownership, party, { ...boundary, type, instanceId: itemId, heroId, slot: def.slot }, base, items);
}
function accepted(state: Party, type: 'equipItem' | 'unequipItem', itemId: ItemId, heroId: HeroId): Party {
  const result = change(state, type, itemId, heroId);
  assert(result.ok, JSON.stringify(result));
  return result;
}
const worn = (state: Party, heroId: HeroId) => state.ownership.assignments.filter(a => a.heroId === heroId).map(a => [a.slot, a.instanceId]);
const stats = (state: Party, heroId: HeroId) => projectOwnedCatalog(state.ownership, state.party, base, items).heroes[heroId].stats;
const mage = (state: Party) => state.party[2];

describe('equipment slots and class gear (#173)', () => {
  it('keeps the existing item catalog, and gives each class item one hero and one described effect', () => {
    expect(itemCatalogIdentity(itemCatalog)).toBe('sha256:ce7d3c77deae70f4f73e00e86e2e99178567daec0a4cd0e284b1d3af00a4129b');
    const added = Object.values(classGearCatalog).filter(item => !Object.hasOwn(itemCatalog, item.id));
    expect(added).toHaveLength(9);
    for (const item of added) expect(item).toMatchObject({ kind: 'equipment', eligibleHeroes: [expect.any(String)] });
    expect(added.map(itemEffectText)).toEqual(['+1 power', '+2 power', '+1 armor class', '+1 power', '+1 accuracy', '+1 armor class',
      '+1 movement', '+1 power', '+2 max HP']);
  });

  it('fills three slots independently and replaces only the matching one', () => {
    let state = start('item:training_blade', 'item:iron_sword', 'item:padded_cuirass', 'item:whetstone');
    for (const item of ['item:training_blade', 'item:padded_cuirass', 'item:whetstone'] as const) state = accepted(state, 'equipItem', item, 'fighter');
    expect(stats(state, 'fighter')).toEqual({ ...base.heroes.fighter.stats, power: base.heroes.fighter.stats.power + 2, armorClass: base.heroes.fighter.stats.armorClass + 1 });
    state = accepted(state, 'equipItem', 'item:iron_sword', 'fighter');
    expect(worn(state, 'fighter')).toEqual([['armor', 'item:padded_cuirass'], ['charm', 'item:whetstone'], ['weapon', 'item:iron_sword']]);
    expect(stats(state, 'fighter').power).toBe(base.heroes.fighter.stats.power + 3);
    state = accepted(state, 'unequipItem', 'item:padded_cuirass', 'fighter');
    expect(worn(state, 'fighter')).toEqual([['charm', 'item:whetstone'], ['weapon', 'item:iron_sword']]);
    // Projecting twice from the base gives the same numbers.
    expect(stats(state, 'fighter')).toEqual(stats(state, 'fighter'));
    expect(stats(accepted(start('item:trail_kit'), 'equipItem', 'item:trail_kit', 'ranger'), 'ranger').move).toBe(base.heroes.ranger.stats.move + 1);
  });

  it('refuses another class, the wrong slot and saved duplicates of a slot', () => {
    const state = start('item:iron_sword', 'item:training_blade');
    expect(change(state, 'equipItem', 'item:iron_sword', 'mage').ok).toBe(false);
    expect(changePreparation(state.ownership, state.party, { ...boundary, type: 'equipItem', instanceId: 'item:iron_sword', heroId: 'fighter', slot: 'charm' }, base, items).ok).toBe(false);
    const read = (assignments: { heroId: HeroId; slot: EquipmentSlot; instanceId: string }[]) =>
      readItemOwnership({ ...state.ownership, assignments }, 'gear', items, () => true).ok;
    const sword = { heroId: 'fighter', slot: 'weapon', instanceId: 'item:iron_sword' } as const;
    expect(read([sword])).toBe(true);
    expect(read([sword, { ...sword, instanceId: 'item:training_blade' }])).toBe(false);
    expect(read([{ ...sword, slot: 'armor' }])).toBe(false);
    expect(read([{ ...sword, heroId: 'mage' }])).toBe(false);
  });

  it('raises max HP without healing, and never gains HP from swapping', () => {
    const bare = start('item:traveling_garb');
    let state = accepted(bare, 'equipItem', 'item:traveling_garb', 'mage');
    expect(mage(state)).toMatchObject({ hp: 11, maxHp: 13 });
    expect(stats(state, 'mage').maxHp).toBe(13);
    const draught = items['item:healing_draught'];
    expect(preparationItemTarget(draught, mage(state), state.party)).toEqual({ ok: true, hp: 13 });
    // Taking it off at full HP lowers current HP to the old maximum.
    state = { ...state, party: state.party.map(hero => ({ ...hero, hp: hero.maxHp })) };
    for (let i = 0; i < 3; i++) {
      state = accepted(state, 'unequipItem', 'item:traveling_garb', 'mage');
      expect(mage(state)).toMatchObject({ hp: 11, maxHp: 11 });
      state = accepted(state, 'equipItem', 'item:traveling_garb', 'mage');
      expect(mage(state)).toMatchObject({ hp: 11, maxHp: 13 });
    }
    const discarded = { ...state.ownership, equipment: [], assignments: [] };
    expect(refitParty(state.party, state.ownership, discarded, items)).toEqual(bare.party);
  });

  it('revives, levels up and reads saves with the worn maximum', () => {
    const { party, ownership } = accepted(start('item:traveling_garb'), 'equipItem', 'item:traveling_garb', 'mage');
    const hero = party[2], fallen = { ...hero, hp: 0 };
    expect(preparationItemTarget(items['item:revive_kit'], fallen, party)).toEqual({ ok: true, hp: Math.floor(13 * 0.35) });
    const levelled = awardHero({ ...hero, hp: 1 }, 90, base), plain = awardHero(progressHero('mage', 0, 1, base), 90, base);
    expect(levelled).toMatchObject({ level: 2, maxHp: plain.maxHp + 2, hp: plain.maxHp + 2 });
    const bonus = wornMaxHp('mage', ownership, items);
    expect(bonus).toBe(2);
    expect(readProgressHero({ ...hero, hp: 13 }, 'mage', base, bonus)).toEqual({ ...hero, hp: 13 });
    expect(readProgressHero({ ...hero, hp: 14 }, 'mage', base, bonus)).toBeNull();
    // The bonus and the equipment that gives it always travel together.
    expect(readProgressHero(hero, 'mage', base)).toBeNull();
    expect(readProgressHero({ ...hero, maxHp: 11 }, 'mage', base, bonus)).toBeNull();
  });
});
