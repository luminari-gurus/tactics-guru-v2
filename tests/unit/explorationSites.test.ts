import { assert, describe, expect, it } from 'vitest';
import { itemCatalog } from '../../src/content/items';
import type { ItemOwnership } from '../../src/content/itemTypes';
import { canonical } from '../../src/domain/contentIdentity';
import { currentFloor, canDisarmTraps, discoveredSites, dungeonBoundary, dungeonItem, floorMap, freshLocalDungeon, readDungeon, stepDungeon, trapsInReach, travelDungeon,
  withExplorationSites, type DungeonFloor, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { DISARM_ROLL, disarmRoll, planExplorationSites, type CacheSite, type TrapSite } from '../../src/domain/explorationSites';
import { atCell, atDownstairs, besideCell, checkedDungeon, clearedLocalDungeon } from '../helpers/dungeonFixtures';

const local = (seed: number) => checkedDungeon(readDungeon(withExplorationSites(freshLocalDungeon(`sites-${seed}`, seed))));
const cacheOf = (state: DungeonState) => currentFloor(state).sites!.find((site): site is CacheSite => site.kind === 'cache');
const trapOf = (state: DungeonState) => currentFloor(state).sites!.find((site): site is TrapSite => site.kind === 'trap');
/** The first dungeon that starts beside nothing and passes `accept`. */
function starting(accept: (state: DungeonState) => boolean): DungeonState {
  for (let seed = 0; seed < 64; seed++) {
    const state = local(seed);
    if (accept(state) && !discoveredSites(currentFloor(state)).length) return state;
  }
  throw Error('No such dungeon');
}
/** A first floor that hides such a cache and no traps. */
const hiding = (accept: (itemId: string) => boolean) => starting(state => {
  const cache = cacheOf(state);
  return !!cache && accept(cache.itemId) && !trapOf(state);
});
const step = (state: DungeonState, destination: number) => stepDungeon(state, { id: state.id, depth: state.depth, revision: state.revision, destination });
const scout = (state: DungeonState) => dungeonItem(state, { ...dungeonBoundary(state), type: 'scoutFloor' });
const patched = (state: DungeonState, patch: object): unknown => ({ ...state, floors: state.floors.map((floor, i) => i + 1 === state.depth ? { ...floor, ...patch } : floor) });
const reload = (state: DungeonState) => {
  const saved = encodeDungeon(state);
  assert(saved.ok);
  expect(JSON.parse(saved.text).format).toBe(24);
  return checkedDungeon(decodeDungeon(saved.text));
};
const statuses = (floor: DungeonFloor) => floor.sites!.map(site => site.status);

describe('exploration sites (#175)', () => {
  it('plans the same bounded sites every time, only on free open cells', () => {
    const cells = Array.from({ length: 100 }, (_, i) => i % 7 ? 1 : 0), counts = new Set<string>(), found = new Set<string>();
    for (let seed = 0; seed < 200; seed++) {
      const floor = { id: 'plan', seed, depth: 1 + seed % 4, cells, reserved: new Set([1, 2, 3, seed % 100]) };
      const sites = planExplorationSites(floor);
      expect(planExplorationSites(floor)).toEqual(sites);
      expect(new Set(sites.map(site => site.cell)).size).toBe(sites.length);
      for (const site of sites) {
        expect(cells[site.cell]).toBe(1);
        expect(floor.reserved.has(site.cell)).toBe(false);
        if (site.kind === 'cache') found.add(site.itemId);
      }
      counts.add(sites.map(site => site.kind).join());
    }
    expect([...counts].sort()).toEqual(['', 'cache', 'cache,trap', 'cache,trap,trap', 'trap', 'trap,trap']);
    expect([...found].sort()).toEqual(Object.keys(itemCatalog).sort());
    expect(planExplorationSites({ id: 'full', seed: 1, depth: 1, cells: [1, 1], reserved: new Set([0, 1]) })).toEqual([]);
  });

  it('changes nothing else about the floor, and keeps sites off stairs and encounters', () => {
    for (let seed = 0; seed < 16; seed++) {
      const { sites, scouted, ...floor } = currentFloor(local(seed));
      expect(scouted).toBe(false);
      expect(floor).toEqual(currentFloor(freshLocalDungeon(`sites-${seed}`, seed)));
      const map = floorMap(floor.descriptor);
      const taken = [floor.descriptor.upstairs, floor.descriptor.downstairs, ...floor.exploration.pois.map(poi => poi.y * map.width + poi.x)];
      for (const { cell } of sites!) { expect(map.cells[cell]).toBe(1); expect(taken).not.toContain(cell); }
    }
  });

  it('shows a cache from the next cell and collects it once', () => {
    const start = hiding(() => true), cache = cacheOf(start)!;
    const near = besideCell(start, cache.cell);
    expect(discoveredSites(currentFloor(near))).toEqual([cache]);
    const on = checkedDungeon(step(near, cache.cell));
    expect(statuses(currentFloor(on))).toEqual(['taken']);
    const owned = ({ consumables, equipment }: ItemOwnership) => [...consumables.map(item => item.itemId), ...equipment.map(item => item.itemId)];
    expect(owned(on.ownership)).toEqual([cache.itemId]);
    expect(reload(on)).toEqual(on);
    // Walking off and back finds nothing more.
    const again = checkedDungeon(step(besideCell(on, cache.cell), cache.cell));
    expect(again.ownership).toEqual(on.ownership);
  });

  it('leaves a cache in place until its item fits', () => {
    const start = hiding(itemId => itemId.endsWith('_charm')), cache = cacheOf(start)!;
    // Six charms from the first two floors fill the equipment space.
    const world = withExplorationSites(clearedLocalDungeon(start.seed, [[0, 1, 2], [0, 1, 2]], freshLocalDungeon(start.id, start.seed)));
    const equipment = [1, 2].flatMap(floor => [0, 1, 2].map(reward =>
      ({ itemId: 'item:aiming_charm' as const, instanceId: `${start.id}:floor:${floor}:reward:${reward}:option:0` })));
    const above = checkedDungeon(readDungeon({ ...world, depth: 1, ownership: { ...world.ownership, equipment } }));
    const full = checkedDungeon(step(besideCell(above, cache.cell), cache.cell));
    expect(statuses(currentFloor(full))).toEqual(['open']);
    expect(full.ownership).toEqual(above.ownership);
    const roomy = checkedDungeon(dungeonItem(full, { ...dungeonBoundary(full), type: 'discardEquipment', instanceId: equipment[0].instanceId }));
    expect(statuses(currentFloor(roomy))).toEqual(['taken']);
    expect(roomy.ownership.equipment).toContainEqual({ itemId: cache.itemId, instanceId: cache.id });
    expect(reload(roomy)).toEqual(roomy);
  });

  it('scouts one floor, once, without moving anything', () => {
    const start = hiding(() => true), scouted = checkedDungeon(scout(start));
    expect(discoveredSites(currentFloor(scouted))).toEqual(currentFloor(start).sites);
    expect(canonical({ ...scouted, revision: start.revision, floors: [{ ...currentFloor(scouted), scouted: false }] })).toBe(canonical(start));
    expect(scout(scouted)).toEqual({ ok: false, reason: 'alreadyScouted' });
    expect(scout(freshLocalDungeon('plain', 4)).ok).toBe(false);

    const cleared = withExplorationSites(clearedLocalDungeon(4, [[0, 1, 2]]));
    const known = checkedDungeon(scout(cleared));
    const below = checkedDungeon(travelDungeon(atDownstairs(known), 'descend', known.revision));
    expect(currentFloor(below).scouted).toBe(false);
    const back = checkedDungeon(travelDungeon(below, 'ascend', below.revision));
    expect(back.floors.map(floor => floor.scouted)).toEqual([true, false]);
    expect(reload(back)).toEqual(back);
  });

  it('rejects edited sites and items from caches nobody opened', () => {
    const start = hiding(itemId => itemId.endsWith('_charm')), cache = cacheOf(start)!;
    const refused = { ok: false, reason: 'invalidSites' };
    for (const patch of [{ cell: cache.cell + 1 }, { itemId: 'item:revive_kit' }, { status: 'armed' }, { id: 'other' }, { extra: 1 }])
      expect(readDungeon(patched(start, { sites: [{ ...cache, ...patch }] }))).toEqual(refused);
    for (const sites of [[], [cache, cache], null]) expect(readDungeon(patched(start, { sites }))).toEqual(refused);
    expect(readDungeon(patched(start, { scouted: 1 }))).toEqual(refused);
    expect(readDungeon({ ...start, explorationSites: 'exploration-sites-v2' }).ok).toBe(false);
    const { explorationSites: _, ...plain } = start;
    expect(readDungeon(plain).ok).toBe(false);

    const holding = (state: DungeonState, itemId: string, status: string) =>
      readDungeon({ ...patched(state, { sites: [{ ...cache, status }] }) as DungeonState,
        ownership: { ...state.ownership, equipment: [{ itemId, instanceId: cache.id }] } });
    expect(holding(start, cache.itemId, 'taken')).toEqual(refused);
    expect(holding(checkedDungeon(scout(start)), cache.itemId, 'taken')).toEqual(refused);
    expect(holding(start, cache.itemId, 'open').ok).toBe(false);

    const collected = checkedDungeon(step(besideCell(start, cache.cell), cache.cell));
    expect(reload(collected).ownership.equipment).toEqual([{ itemId: cache.itemId, instanceId: cache.id }]);
    expect(holding(collected, cache.itemId === 'item:aiming_charm' ? 'item:warding_charm' : 'item:aiming_charm', 'taken').ok).toBe(false);
  });
});

describe('traps (#175)', () => {
  const disarm = (state: DungeonState, siteId: string) => dungeonItem(state, { ...dungeonBoundary(state), type: 'disarmTrap', siteId });
  const unavailable = { ok: false, reason: 'unavailableTrap' };
  const withHp = (state: DungeonState, ...hp: number[]) => checkedDungeon(readDungeon({ ...state, party: state.party.map((hero, i) => ({ ...hero, hp: hp[i] })) }));
  const hps = (state: DungeonState) => state.party.map(hero => hero.hp);
  /** The party beside a hidden trap whose fixed roll succeeds or fails. */
  const besideTrap = (succeeds: boolean) => {
    const start = starting(state => { const trap = trapOf(state); return !!trap && disarmRoll(state.seed, 1, trap) >= DISARM_ROLL === succeeds; });
    const trap = trapOf(start)!;
    return { start, trap, near: besideCell(start, trap.cell) };
  };
  const statusOf = (state: DungeonState, { id }: TrapSite) => currentFloor(state).sites!.find(site => site.id === id)!.status;

  it('always shows a trap before the party can step on it', () => {
    const { start, trap, near } = besideTrap(true);
    expect(discoveredSites(currentFloor(start))).toEqual([]);
    expect(discoveredSites(currentFloor(near))).toContainEqual(trap);
    expect(trapsInReach(near)).toContainEqual(trap);
  });

  it('disarms next to the party with a roll that reloading cannot change', () => {
    const safe = besideTrap(true), disarmed = checkedDungeon(disarm(safe.near, safe.trap.id));
    expect(statusOf(disarmed, safe.trap)).toBe('disarmed');
    expect(disarmed.party).toEqual(safe.near.party);
    expect(disarm(reload(safe.near), safe.trap.id)).toEqual({ ok: true, state: disarmed });
    expect(reload(disarmed)).toEqual(disarmed);
    expect(checkedDungeon(step(disarmed, safe.trap.cell)).party).toEqual(safe.near.party);

    const hurt = besideTrap(false), sprung = checkedDungeon(disarm(hurt.near, hurt.trap.id));
    expect(statusOf(sprung, hurt.trap)).toBe('sprung');
    expect(hps(sprung)).toEqual(hps(hurt.near).map(hp => hp - 2));
    // One attempt finishes the trap.
    expect(disarm(sprung, hurt.trap.id)).toEqual(unavailable);
    expect(hps(checkedDungeon(step(sprung, hurt.trap.cell)))).toEqual(hps(sprung));
  });

  it('succeeds on 14 of 20 rolls', () => {
    const trap: TrapSite = { id: 'odds', kind: 'trap', cell: 0, status: 'armed' };
    const rolls = Array.from({ length: 2000 }, (_, seed) => disarmRoll(seed, 1, trap));
    expect(new Set(rolls).size).toBe(20);
    const rate = rolls.filter(roll => roll >= DISARM_ROLL).length / rolls.length;
    expect(rate).toBeGreaterThan(.66);
    expect(rate).toBeLessThan(.74);
  });

  it('needs a living Ranger and an armed trap directly beside the party', () => {
    const { start, trap, near } = besideTrap(true);
    expect(disarm(checkedDungeon(scout(start)), trap.id)).toEqual(unavailable);
    expect(disarm(near, 'other')).toEqual(unavailable);
    const map = floorMap(currentFloor(near).descriptor), { width } = map;
    const diagonal = [trap.cell - width - 1, trap.cell - width + 1, trap.cell + width - 1, trap.cell + width + 1]
      .find(cell => map.cells[cell] && Math.abs(cell % width - trap.cell % width) === 1);
    if (diagonal !== undefined) expect(disarm(atCell(start, diagonal), trap.id)).toEqual(unavailable);
    const [fighter, , mage] = hps(near), fallen = withHp(near, fighter, 0, mage);
    expect(canDisarmTraps(near)).toBe(true);
    expect(canDisarmTraps(fallen)).toBe(false);
    expect(disarm(fallen, trap.id)).toEqual(unavailable);
  });

  it('hurts living heroes when stepped on, once, and never defeats anyone', () => {
    const { near, trap } = besideTrap(true);
    const sprung = checkedDungeon(step(withHp(near, 2, 0, 1), trap.cell));
    expect(statusOf(sprung, trap)).toBe('sprung');
    expect(sprung.phase).toBe('ready');
    expect(hps(sprung)).toEqual([1, 0, 1]);
    expect(reload(sprung)).toEqual(sprung);
    const healthy = checkedDungeon(step(near, trap.cell));
    expect(hps(healthy)).toEqual(hps(near).map(hp => hp - 2));
    expect(hps(checkedDungeon(step(besideCell(healthy, trap.cell), trap.cell)))).toEqual(hps(healthy));
  });

  it('refuses trap outcomes that could not have happened on this floor', () => {
    const edited = (state: DungeonState, trap: TrapSite, status: TrapSite['status']) =>
      readDungeon(patched(state, { sites: currentFloor(state).sites!.map(site => site.id === trap.id ? { ...trap, status } : site) }));
    const safe = besideTrap(true), hurt = besideTrap(false);
    const refused = { ok: false, reason: 'invalidSites' };
    expect(edited(safe.start, safe.trap, 'disarmed')).toEqual(refused);
    expect(edited(hurt.near, hurt.trap, 'disarmed')).toEqual(refused);
    expect(edited(safe.near, safe.trap, 'sprung')).toEqual(refused);
    expect(edited(hurt.start, hurt.trap, 'sprung')).toEqual(refused);
    const failed = checkedDungeon(disarm(hurt.near, hurt.trap.id));
    expect(reload(failed)).toEqual(failed);
    const stepped = checkedDungeon(step(safe.near, safe.trap.cell));
    expect(edited(stepped, safe.trap, 'armed')).toEqual(refused);
  });

  it('rejects a cache status on a trap', () => {
    const { start, trap } = besideTrap(true);
    const sites = currentFloor(start).sites!.map(site => site.id === trap.id ? { ...trap, status: 'taken' } : site);
    expect(readDungeon(patched(start, { sites }))).toEqual({ ok: false, reason: 'invalidSites' });
  });
});
