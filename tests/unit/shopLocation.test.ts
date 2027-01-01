import { expect, it } from 'vitest';
import { atShop, currentFloor, floorMap, freshLocalDungeon, readDungeon, shopLocation, workshopLocation, withMaterials } from '../../src/domain/dungeon';
import { planShop, safeEncounterPois } from '../../src/domain/dungeonSpawn';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { neighbors, poiCell } from '../../src/domain/exploration';
import { MATERIAL_SHOP } from '../../src/domain/materialTrade';

it.each(['rooms-v1', 'arena-v1', 'sector-graph-v1'] as const)(
  'reserves stairs, encounters, caches, traps and gathering nodes without changing a %s floor', layout => {
    const presence = new Set<boolean>();
    for (let seed = 0; seed < 12; seed++) {
      const state = withMaterials(freshLocalDungeon('shop', seed, layout));
      const floor = currentFloor(state);
      const { descriptor } = floor;
      const { upstairs, downstairs } = descriptor;
      const map = floorMap(descriptor);
      const reserved = [upstairs, downstairs,
        ...safeEncounterPois(descriptor.seed, upstairs, map, descriptor.encounters.length).map(poi => poiCell(poi, map.width)),
        ...[...floor.sites!, ...floor.nodes!].map(site => site.cell)];
      const reachable = new Set([upstairs]);
      for (const cell of reachable) {
        for (const next of neighbors(cell, map.width, map.height)) if (map.cells[next]) reachable.add(next);
      }
      const cell = shopLocation(floor);
      expect(cell).not.toBeNull();
      expect(reserved).not.toContain(cell);
      expect(reachable.has(cell!)).toBe(true);
      expect(planShop(map, upstairs, reachable)).toBeNull();
      const repeat = withMaterials(freshLocalDungeon('another', seed, layout));
      const workshop = workshopLocation(floor);
      presence.add(workshop !== null);
      if (workshop !== null) {
        expect([...reserved, cell]).not.toContain(workshop);
        expect(reachable.has(workshop)).toBe(true);
      }
      expect(workshopLocation(currentFloor(repeat))).toBe(workshop);
      expect(shopLocation(currentFloor(repeat))).toBe(cell);
      expect(currentFloor(withMaterials(freshLocalDungeon('shop', seed, layout)))).toEqual(floor);
    }
    expect(presence.size).toBe(2);
  }, 5_000);

it('binds the shop to a new local rule while preserving earlier saves', () => {
  const old = withMaterials(freshLocalDungeon('local', 44));
  const original = encodeDungeon(old);
  const state = { ...old, shops: MATERIAL_SHOP } as const;
  const saved = encodeDungeon(state);
  if (!saved.ok || !original.ok) throw Error('expected valid saves');
  expect(JSON.parse(saved.text).identity).not.toBe(JSON.parse(original.text).identity);
  const restored = decodeDungeon(saved.text);
  if (!restored.ok) throw Error(restored.reason);
  const floor = currentFloor(restored.state);
  const position = shopLocation(floor)!;
  expect(position).toBe(shopLocation(currentFloor(state)));
  expect(atShop(state)).toBe(false);
  const present = { ...state, floors: [{ ...floor, position }] };
  expect(atShop(present)).toBe(true);
  expect(atShop({ ...present, phase: 'battle' })).toBe(false);
  expect(decodeDungeon(original.text)).toEqual({ ok: true, state: old });
  expect(readDungeon({ ...old, shops: 'unknown' }).ok).toBe(false);
  expect(readDungeon({ ...freshLocalDungeon('local', 44), shops: MATERIAL_SHOP }).ok).toBe(false);
});
