import { HERO_IDS } from './constants.ts';
import type { EquipmentDef, EquipmentSlot, EquipmentStat, ItemCatalog, ItemId } from './itemTypes.ts';
import type { HeroId } from './types.ts';
import { validateItems } from './validateItems.ts';

export const HEALING_DRAUGHT_ID = 'item:healing_draught';
export const HEALING_DRAUGHT_HP = 6;

const previousItems = {
  [HEALING_DRAUGHT_ID]: {
    id: HEALING_DRAUGHT_ID, label: 'Healing Draught', kind: 'consumable',
    eligibleHeroes: HERO_IDS, context: 'betweenEncounters', effect: { kind: 'restoreHp', amount: HEALING_DRAUGHT_HP },
  },
  'item:warding_charm': {
    id: 'item:warding_charm', label: 'Warding Charm', kind: 'equipment', slot: 'charm',
    eligibleHeroes: HERO_IDS, context: 'betweenEncounters', effect: { kind: 'statBonus', stat: 'armorClass', amount: 1 },
  },
  'item:aiming_charm': {
    id: 'item:aiming_charm', label: 'Aiming Charm', kind: 'equipment', slot: 'charm',
    eligibleHeroes: HERO_IDS, context: 'betweenEncounters', effect: { kind: 'statBonus', stat: 'accuracy', amount: 1 },
  },
} satisfies ItemCatalog;

function checked(items: ItemCatalog): ItemCatalog {
  const result = validateItems(items);
  if (!result.ok) throw new Error(`Invalid authored items: ${JSON.stringify(result.errors)}`);
  return result.catalog;
}

/** Exact catalog for the preceding save and pending reward formats. */
export const previousItemCatalog = checked(previousItems);
/** Separate from battleCatalog: item changes must not invalidate single-battle saves. */
export const itemCatalog = checked({
  ...previousItems,
  [HEALING_DRAUGHT_ID]: { ...previousItems[HEALING_DRAUGHT_ID], context: 'preparationAndCombat' },
  'item:revive_kit': {
    id: 'item:revive_kit', label: 'Revive Kit', kind: 'consumable', eligibleHeroes: HERO_IDS,
    context: 'betweenEncounters', effect: { kind: 'revive', percent: 35 },
  },
});

const gear = (id: ItemId, label: string, hero: HeroId, slot: EquipmentSlot, stat: EquipmentStat, amount: number): Record<ItemId, EquipmentDef> =>
  ({ [id]: { id, label, kind: 'equipment', slot, eligibleHeroes: [hero], context: 'betweenEncounters', effect: { kind: 'statBonus', stat, amount } } });
/** Items for one hero each (#173). Kept out of `itemCatalog`, whose contents identify existing saves and their drops. */
export const classGearCatalog = checked({
  ...itemCatalog,
  ...gear('item:training_blade', 'Training Blade', 'fighter', 'weapon', 'power', 1),
  ...gear('item:iron_sword', 'Iron Sword', 'fighter', 'weapon', 'power', 2),
  ...gear('item:padded_cuirass', 'Padded Cuirass', 'fighter', 'armor', 'armorClass', 1),
  ...gear('item:whetstone', 'Whetstone', 'fighter', 'charm', 'power', 1),
  ...gear('item:practice_bow', 'Practice Bow', 'ranger', 'weapon', 'accuracy', 1),
  ...gear('item:leather_jerkin', 'Leather Jerkin', 'ranger', 'armor', 'armorClass', 1),
  ...gear('item:trail_kit', 'Trail Kit', 'ranger', 'charm', 'move', 1),
  ...gear('item:apprentice_focus', 'Apprentice Focus', 'mage', 'weapon', 'power', 1),
  ...gear('item:traveling_garb', 'Traveling Garb', 'mage', 'armor', 'maxHp', 2),
});
