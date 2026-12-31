import { isGearRarity, keepsAcrossRuns, type GearRarity } from '../content/gearRarity.ts';
import { classGearCatalog } from '../content/items.ts';
import type { ItemId, OwnedEquipment } from '../content/itemTypes.ts';
import { hasShape } from './validation.ts';

/** Rare or better gear that outlives its dungeon (#892). It keeps the instance ID it was made with, so one piece can
 * never be stored twice. The account stash still lists a piece while a dungeon is using it. */
export type KeptGear = OwnedEquipment & { readonly rarity: GearRarity };

/** The dungeon that made the piece, then the place inside it. */
const KEPT_GEAR_ID = /^[A-Za-z0-9-]{1,64}:[a-z0-9:-]{1,64}$/;
export function isKeptGear(input: unknown): input is KeptGear {
  return hasShape(input, ['instanceId', 'itemId', 'rarity']) && typeof input.instanceId === 'string' && KEPT_GEAR_ID.test(input.instanceId) &&
    typeof input.itemId === 'string' && Object.hasOwn(classGearCatalog, input.itemId) && classGearCatalog[input.itemId as ItemId].kind === 'equipment' &&
    isGearRarity(input.rarity) && keepsAcrossRuns(input.rarity);
}
/** Every piece found or made in a dungeon has that dungeon's ID first. Anything else came from the stash. */
export const isStashGear = (dungeonId: string, instanceId: string): boolean => !instanceId.startsWith(dungeonId + ':');
