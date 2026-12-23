/** Gear rarity (#892). Equipment instances carry a tier; consumables never do. */
export const GEAR_RARITY_VERSION = 'gear-rarity-v1';

/** Ascending order. Persisted saves store the id; never reorder or rename a tier. */
export const GEAR_RARITIES = ['common', 'uncommon', 'rare', 'epic', 'legendary'] as const;
export type GearRarity = typeof GEAR_RARITIES[number];

export const GEAR_RARITY_LABELS: Readonly<Record<GearRarity, string>> = {
  common: 'Common', uncommon: 'Uncommon', rare: 'Rare', epic: 'Epic', legendary: 'Legendary',
};

/** The lowest tier that survives the end of a run in the account stash. */
export const KEPT_GEAR_RARITY: GearRarity = 'rare';

export function isGearRarity(value: unknown): value is GearRarity {
  return typeof value === 'string' && (GEAR_RARITIES as readonly string[]).includes(value);
}

export const gearRarityRank = (rarity: GearRarity): number => GEAR_RARITIES.indexOf(rarity);

/** Rare and above persist across runs; Common and Uncommon end with the run. */
export const keepsAcrossRuns = (rarity: GearRarity): boolean => gearRarityRank(rarity) >= gearRarityRank(KEPT_GEAR_RARITY);
