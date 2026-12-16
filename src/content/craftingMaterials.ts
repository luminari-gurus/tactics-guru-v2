import { BIOMES, type Biome } from '../map/biomes.ts';

/** Account-level crafting materials (#889). Not `ItemDef`s and not run-owned; unrelated to battle-terrain `src/terrain/materials.ts`. */
export type MaterialId = `material:${string}`;
export type MaterialOrigin = Biome | 'universal';
export interface MaterialDef {
  readonly id: MaterialId;
  readonly label: string;
  readonly origin: MaterialOrigin;
  /** Relative draw weight among materials of the same origin; higher is more common. */
  readonly rarityWeight: number;
  readonly stackMax: number;
}
export type MaterialCatalog = Readonly<Record<MaterialId, MaterialDef>>;

export const MATERIAL_CATALOG_VERSION = 'materials-v1';
export const MATERIAL_BOUNDS = {
  definitions: { min: 1, max: 256 },
  // Includes the material: prefix. Even 256 full stacks with maximum-length ids fit the save envelope.
  idLength: { min: 10, max: 64 },
  labelLength: { min: 1, max: 48 },
  rarityWeight: { min: 1, max: 100 },
  stack: { min: 1, max: 99 },
} as const;
const MATERIAL_ID = /^material:[a-z0-9]+(?:-[a-z0-9]+)*$/;

const COMMON = 60, UNCOMMON = 30, RARE = 10;
const STACK = MATERIAL_BOUNDS.stack.max;
const def = (origin: MaterialOrigin, slug: string, label: string, rarityWeight: number): MaterialDef =>
  ({ id: `material:${origin === 'universal' ? '' : `${origin}-`}${slug}`, label, origin, rarityWeight, stackMax: STACK });

export const MATERIAL_DEFINITIONS: readonly MaterialDef[] = [
  def('universal', 'leather-scrap', 'Leather Scrap', 50),
  def('universal', 'arcane-dust', 'Arcane Dust', 15),
  def('grassland', 'meadow-fiber', 'Meadow Fiber', COMMON),
  def('grassland', 'sunpetal', 'Sunpetal', UNCOMMON),
  def('grassland', 'golden-clover', 'Golden Clover', RARE),
  def('forest', 'pine-resin', 'Pine Resin', COMMON),
  def('forest', 'oakheart-wood', 'Oakheart Wood', UNCOMMON),
  def('forest', 'spirit-moss', 'Spirit Moss', RARE),
  def('desert', 'glass-sand', 'Glass Sand', COMMON),
  def('desert', 'scarab-chitin', 'Scarab Chitin', UNCOMMON),
  def('desert', 'mirage-pearl', 'Mirage Pearl', RARE),
  def('wetlands', 'bog-reed', 'Bog Reed', COMMON),
  def('wetlands', 'leech-oil', 'Leech Oil', UNCOMMON),
  def('wetlands', 'marsh-lotus', 'Marsh Lotus', RARE),
  def('underdeep-caverns', 'cave-lichen', 'Cave Lichen', COMMON),
  def('underdeep-caverns', 'glowcap-spore', 'Glowcap Spore', UNCOMMON),
  def('underdeep-caverns', 'deep-crystal', 'Deep Crystal', RARE),
  def('quarry', 'rough-stone', 'Rough Stone', COMMON),
  def('quarry', 'iron-ore', 'Iron Ore', UNCOMMON),
  def('quarry', 'veined-marble', 'Veined Marble', RARE),
  def('graveyard', 'grave-dust', 'Grave Dust', COMMON),
  def('graveyard', 'bone-shard', 'Bone Shard', UNCOMMON),
  def('graveyard', 'wraith-silk', 'Wraith Silk', RARE),
  def('ember-wastes', 'cinder-ash', 'Cinder Ash', COMMON),
  def('ember-wastes', 'obsidian-flake', 'Obsidian Flake', UNCOMMON),
  def('ember-wastes', 'ember-core', 'Ember Core', RARE),
  def('winter-tundra', 'frost-lichen', 'Frost Lichen', COMMON),
  def('winter-tundra', 'mammoth-wool', 'Mammoth Wool', UNCOMMON),
  def('winter-tundra', 'rime-crystal', 'Rime Crystal', RARE),
  def('storm-coast', 'driftwood', 'Driftwood', COMMON),
  def('storm-coast', 'sea-salt', 'Sea Salt', UNCOMMON),
  def('storm-coast', 'storm-pearl', 'Storm Pearl', RARE),
  def('shattered-citadel', 'masonry-chip', 'Masonry Chip', COMMON),
  def('shattered-citadel', 'rusted-plate', 'Rusted Plate', UNCOMMON),
  def('shattered-citadel', 'sigil-fragment', 'Sigil Fragment', RARE),
];

const intIn = (value: unknown, range: { readonly min: number; readonly max: number }): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= range.min && value <= range.max;
const biomeIds: ReadonlySet<string> = new Set(BIOMES.map(biome => biome.id));
export const isMaterialId = (value: unknown): value is MaterialId =>
  typeof value === 'string' && intIn(value.length, MATERIAL_BOUNDS.idLength) && MATERIAL_ID.test(value);

export type MaterialCatalogResult = { readonly ok: true; readonly catalog: MaterialCatalog } | { readonly ok: false; readonly errors: readonly string[] };

/** Rejects duplicate ids, unknown biomes and stacks outside 1–99; requires every biome (with more than one rarity) plus a universal material. */
export function validateMaterialCatalog(definitions: readonly MaterialDef[]): MaterialCatalogResult {
  const errors: string[] = [];
  if (!intIn(definitions.length, MATERIAL_BOUNDS.definitions)) errors.push('definition count out of bounds');
  const catalog: Record<MaterialId, MaterialDef> = {};
  const weights = new Map<MaterialOrigin, Set<number>>();
  for (const entry of definitions) {
    const where = String(entry.id);
    if (!isMaterialId(entry.id)) { errors.push(`${where}: invalid id`); continue; }
    if (Object.hasOwn(catalog, entry.id)) errors.push(`${where}: duplicate id`);
    if (typeof entry.label !== 'string' || !intIn(entry.label.length, MATERIAL_BOUNDS.labelLength)) errors.push(`${where}: invalid label`);
    if (entry.origin !== 'universal' && !biomeIds.has(entry.origin)) errors.push(`${where}: unknown biome ${String(entry.origin)}`);
    if (!intIn(entry.rarityWeight, MATERIAL_BOUNDS.rarityWeight)) errors.push(`${where}: rarity weight out of bounds`);
    if (!intIn(entry.stackMax, MATERIAL_BOUNDS.stack)) errors.push(`${where}: stack outside ${MATERIAL_BOUNDS.stack.min}-${MATERIAL_BOUNDS.stack.max}`);
    catalog[entry.id] = Object.freeze({ id: entry.id, label: entry.label, origin: entry.origin, rarityWeight: entry.rarityWeight, stackMax: entry.stackMax });
    weights.set(entry.origin, (weights.get(entry.origin) ?? new Set()).add(entry.rarityWeight));
  }
  for (const biome of biomeIds) {
    const seen = weights.get(biome as Biome);
    if (!seen) errors.push(`${biome}: no materials`);
    else if (seen.size < 2) errors.push(`${biome}: needs more than one rarity weight`);
  }
  if (!weights.has('universal')) errors.push('no universal material');
  return errors.length ? { ok: false, errors } : { ok: true, catalog: Object.freeze(catalog) };
}

function authoredCatalog(): MaterialCatalog {
  const result = validateMaterialCatalog(MATERIAL_DEFINITIONS);
  if (!result.ok) throw new Error(`Invalid material catalog: ${result.errors.join('; ')}`);
  return result.catalog;
}
export const MATERIAL_CATALOG: MaterialCatalog = authoredCatalog();

/** Materials that can appear in a biome: its own plus universal, in canonical id order. */
export function materialsForBiome(biome: Biome, catalog: MaterialCatalog = MATERIAL_CATALOG): readonly MaterialDef[] {
  return Object.values(catalog).filter(entry => entry.origin === biome || entry.origin === 'universal')
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
