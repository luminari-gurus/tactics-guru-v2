import { itemCatalog } from '../content/items.ts';
import type { ItemId } from '../content/itemTypes.ts';
import { hashJson } from './contentIdentity.ts';
import { rollDie, seedRng } from './rng.ts';

/**
 * Hidden item caches and traps on a floor (#175). Placement, contents and disarm rolls come only from the dungeon seed,
 * depth and the floor's fixed geometry, on their own random streams. Changing any rule here changes saved floors, so it needs a new version.
 */
export const EXPLORATION_SITES = 'exploration-sites-v1';

export interface CacheSite { readonly id: string; readonly kind: 'cache'; readonly cell: number; readonly itemId: ItemId; readonly status: 'open' | 'taken' }
/** A trap is finished after one attempt, whatever the result. */
export interface TrapSite { readonly id: string; readonly kind: 'trap'; readonly cell: number; readonly status: 'armed' | 'disarmed' | 'sprung' }
export type ExplorationSite = CacheSite | TrapSite;
export const TRAP_DAMAGE = 2;
/** Lowest d20 roll that disarms a trap. */
export const DISARM_ROLL = 7;
export const SITE_STATUSES: Record<ExplorationSite['kind'], readonly ExplorationSite['status'][]> = { cache: ['open', 'taken'], trap: ['armed', 'disarmed', 'sprung'] };

export const SITE_LABELS: Record<ExplorationSite['status'], string> = { open: 'Item cache', taken: 'Empty cache',
  armed: 'Armed trap', disarmed: 'Disarmed trap', sprung: 'Sprung trap' };
export const TRAP_HARM = `Each living hero loses ${TRAP_DAMAGE} HP but keeps at least 1.`;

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

/** The same trap always gives the same roll, so reloading cannot change it. */
export const disarmRoll = (seed: number, depth: number, trap: TrapSite): number =>
  rollDie(siteRng(seed, depth, `disarm:${trap.cell}`), 20).value;

/** A floor's untouched sites: at most one cache and two traps. */
export function planExplorationSites(floor: SiteFloor): readonly ExplorationSite[] {
  let rng = siteRng(floor.seed, floor.depth, 'placement');
  const roll = (sides: number) => { const die = rollDie(rng, sides); rng = die.rng; return die.value - 1; };
  const caches = roll(2), traps = roll(3);
  const candidates = floor.cells.flatMap((open, cell) => open && !floor.reserved.has(cell) ? [cell] : []);
  const items = Object.keys(itemCatalog).sort() as ItemId[];
  const sites: ExplorationSite[] = [];
  const place = () => ({ id: `${floor.id}:floor:${floor.depth}:site:${sites.length}`, cell: candidates.splice(roll(candidates.length), 1)[0] });
  if (caches && candidates.length) sites.push({ ...place(), kind: 'cache', itemId: items[roll(items.length)], status: 'open' });
  for (let n = 0; n < traps && candidates.length; n++) sites.push({ ...place(), kind: 'trap', status: 'armed' });
  return sites;
}
