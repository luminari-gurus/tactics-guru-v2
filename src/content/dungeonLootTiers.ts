import type { EncounterKind } from './encounterKinds';
import type { ItemId } from './itemTypes';

/** Percent chance of each item by the kind of encounter beaten (#174). Changing a number needs a new version,
 * because saved drops are checked against this table. */
export const DUNGEON_LOOT_TIERS = 'loot-tiers-v1';
export const dungeonLootOdds: Readonly<Record<EncounterKind, Readonly<Record<ItemId, number>>>> = {
  normal: { 'item:healing_draught': 50, 'item:revive_kit': 10, 'item:warding_charm': 20, 'item:aiming_charm': 20 },
  elite: { 'item:healing_draught': 30, 'item:revive_kit': 20, 'item:warding_charm': 25, 'item:aiming_charm': 25 },
  vault: { 'item:healing_draught': 0, 'item:revive_kit': 30, 'item:warding_charm': 35, 'item:aiming_charm': 35 },
  boss: { 'item:healing_draught': 20, 'item:revive_kit': 40, 'item:warding_charm': 20, 'item:aiming_charm': 20 },
};
/** `roll` is a whole number from 0 to 99. */
export function lootTierItem(kind: EncounterKind, roll: number): ItemId {
  let ceiling = 0;
  for (const [itemId, percent] of Object.entries(dungeonLootOdds[kind])) {
    ceiling += percent;
    if (roll < ceiling) return itemId as ItemId;
  }
  throw new RangeError('Loot roll is outside the table');
}
