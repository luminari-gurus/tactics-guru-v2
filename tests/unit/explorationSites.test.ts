import { assert, describe, expect, it } from 'vitest';
import { itemCatalog } from '../../src/content/items';
import type { ItemOwnership } from '../../src/content/itemTypes';
import { canonical } from '../../src/domain/contentIdentity';
import { currentFloor, discoveredSites, dungeonBoundary, dungeonItem, floorMap, freshLocalDungeon, readDungeon, stepDungeon, travelDungeon,
  withExplorationSites, type DungeonFloor, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { planExplorationSites } from '../../src/domain/explorationSites';
import { atDownstairs, besideCell, checkedDungeon, clearedLocalDungeon } from '../helpers/dungeonFixtures';

const local = (seed: number) => checkedDungeon(readDungeon(withExplorationSites(freshLocalDungeon(`sites-${seed}`, seed))));
const siteOf = (state: DungeonState, kind: 'cache') => currentFloor(state).sites!.find(site => site.kind === kind);
/** The first dungeon whose first floor hides such a cache. */
function hiding(accept: (itemId: string) => boolean): DungeonState {
  for (let seed = 0; seed < 64; seed++) {
    const state = local(seed), cache = siteOf(state, 'cache');
    if (cache && accept(cache.itemId) && !discoveredSites(currentFloor(state)).length) return state;
  }
  throw Error('No such cache');
}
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
    const cells = Array.from({ length: 100 }, (_, i) => i % 7 ? 1 : 0), counts = new Set<number>(), found = new Set<string>();
    for (let seed = 0; seed < 200; seed++) {
      const floor = { id: 'plan', seed, depth: 1 + seed % 4, cells, reserved: new Set([1, 2, 3, seed % 100]) };
      const sites = planExplorationSites(floor);
      expect(planExplorationSites(floor)).toEqual(sites);
      expect(new Set(sites.map(site => site.cell)).size).toBe(sites.length);
      for (const site of sites) {
        expect(cells[site.cell]).toBe(1);
        expect(floor.reserved.has(site.cell)).toBe(false);
        found.add(site.itemId);
      }
      counts.add(sites.length);
    }
    expect([...counts].sort()).toEqual([0, 1]);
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
    const start = hiding(() => true), cache = siteOf(start, 'cache')!;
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
    const start = hiding(itemId => itemId.endsWith('_charm')), cache = siteOf(start, 'cache')!;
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
    const start = hiding(itemId => itemId.endsWith('_charm')), cache = siteOf(start, 'cache')!;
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
