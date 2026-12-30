import { itemCatalog } from '../content/items.ts';
import type { ItemId } from '../content/itemTypes.ts';
import { hashJson } from './contentIdentity.ts';
import { rollDie, seedRng } from './rng.ts';

/**
 * Hidden item caches on a floor (#175). Placement and contents come only from the dungeon seed, depth and the floor's
 * fixed geometry, on their own random stream. Changing any rule here changes saved floors, so it needs a new version.
 */
export const EXPLORATION_SITES = 'exploration-sites-v1';

export interface CacheSite { readonly id: string; readonly kind: 'cache'; readonly cell: number; readonly itemId: ItemId; readonly status: 'open' | 'taken' }
export type ExplorationSite = CacheSite;
export const SITE_STATUSES: Record<ExplorationSite['kind'], readonly ExplorationSite['status'][]> = { cache: ['open', 'taken'] };

export interface SiteFloor {
  readonly id: string;
  readonly seed: number;
  readonly depth: number;
  /** Walkability per cell index (truthy = open). */
  readonly cells: readonly number[];
  /** Both stairs and every starting encounter cell. */
  readonly reserved: ReadonlySet<number>;
}

const siteRng = (seed: number, depth: number, purpose: string) =>
  seedRng(Number.parseInt(hashJson({ seed, depth, purpose, policy: EXPLORATION_SITES }).slice(-8), 16));

/** A floor's untouched sites: at most one cache. */
export function planExplorationSites(floor: SiteFloor): readonly ExplorationSite[] {
  let rng = siteRng(floor.seed, floor.depth, 'placement');
  const roll = (sides: number) => { const die = rollDie(rng, sides); rng = die.rng; return die.value - 1; };
  const caches = roll(2);
  const candidates = floor.cells.flatMap((open, cell) => open && !floor.reserved.has(cell) ? [cell] : []);
  const items = Object.keys(itemCatalog).sort() as ItemId[];
  const sites: ExplorationSite[] = [];
  const place = () => ({ id: `${floor.id}:floor:${floor.depth}:site:${sites.length}`, cell: candidates.splice(roll(candidates.length), 1)[0] });
  if (caches && candidates.length) sites.push({ ...place(), kind: 'cache', itemId: items[roll(items.length)], status: 'open' });
  return sites;
}
