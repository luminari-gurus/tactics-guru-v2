import { assert, describe, expect, it } from 'vitest';
import { MATERIAL_CATALOG } from '../../src/content/craftingMaterials';
import { BIOMES } from '../../src/map/biomes';
import { hashJson } from '../../src/domain/contentIdentity';
import { currentFloor, dungeonGatherNodes, floorMap, freshDungeon, freshLocalDungeon, readDungeon, travelDungeon,
  withDungeonGathering, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon, GATHERING_SAVE_FORMAT, MATERIAL_LOOT_SAVE_FORMAT } from '../../src/domain/dungeonSaveEnvelope';
import { dungeonSeed } from '../../src/domain/dungeon';
import { GATHERING_MAX_NODES, gatheringSeed, planGatheringNodes } from '../../src/domain/gatheringNodes';
import { materialLootSeed } from '../../src/domain/materialLoot';
import { poiCell } from '../../src/domain/exploration';
import { atCell } from '../helpers/dungeonFixtures';

const good = (result: DungeonResult) => { assert(result.ok, result.ok ? '' : result.reason); return result.state; };
// Format 22 fixtures: gathering without the later gear rarity flag (#892, format 23).
const gathered = (seed = 13, id = `gather-${seed}`): DungeonState => {
  const { gearRarity: _, ...state } = freshLocalDungeon(id, seed);
  return state;
};
const ungathered = (id: string, seed: number): DungeonState => {
  const { gathering: _, ...state } = gathered(seed, id);
  return { ...state, floors: state.floors.map(({ nodes: _n, ...floor }) => floor) };
};
const floorWith = (state: DungeonState, patch: object) => ({ ...state, floors: state.floors.map((f, i) => i === state.depth - 1 ? { ...f, ...patch } : f) });

describe('planGatheringNodes', () => {
  const open = Array.from({ length: 100 }, (_, i) => i % 7 === 0 ? 0 : 1);
  const plan = (seed: number, depth = 1, reserved = new Set<number>()) =>
    planGatheringNodes({ seed, depth, biome: 'forest', cells: open, reserved });

  it('is deterministic, bounded, can be empty, and only uses open unreserved cells', () => {
    expect(plan(4, 2)).toEqual(plan(4, 2));
    const counts = new Set<number>();
    for (let seed = 0; seed < 200; seed++) {
      const reserved = new Set([1, 2, 3, seed % 100]), nodes = plan(seed, 1 + seed % 4, reserved);
      counts.add(nodes.length);
      expect(nodes.length).toBeLessThanOrEqual(GATHERING_MAX_NODES);
      expect(nodes.map(n => n.cell)).toEqual([...new Set(nodes.map(n => n.cell))].sort((a, b) => a - b));
      for (const node of nodes) {
        expect(open[node.cell]).toBe(1); expect(reserved.has(node.cell)).toBe(false);
        expect(['forest', 'universal']).toContain(MATERIAL_CATALOG[node.materials[0].materialId].origin);
        expect(node.materials[0].quantity).toBeGreaterThanOrEqual(1); expect(node.materials[0].quantity).toBeLessThanOrEqual(3);
      }
    }
    expect([...counts].sort()).toEqual([0, 1, 2]);
  });

  it('pins the v1 output and uses its own seed stream', () => {
    expect(plan(12345, 3)).toMatchInlineSnapshot(`
      [
        {
          "cell": 6,
          "index": 0,
          "materials": [
            {
              "materialId": "material:leather-scrap",
              "quantity": 1,
            },
          ],
        },
      ]
    `);
    for (let seed = 0; seed < 30; seed++) {
      expect(gatheringSeed(seed, 1)).not.toBe(dungeonSeed(seed, 1, 'reward', 0));
      expect(gatheringSeed(seed, 1)).not.toBe(materialLootSeed({ seed, depth: 1, rewardIndex: 0, biome: 'forest' }));
    }
    expect(() => gatheringSeed(-1, 1)).toThrow(RangeError);
    expect(() => gatheringSeed(1, 0)).toThrow(RangeError);
  });
});

describe('dungeon gathering nodes', () => {
  it('never place nodes on stairs or initial encounter cells, and some floors have none', () => {
    let empty = 0;
    for (let seed = 0; seed < 40; seed++) {
      const state = gathered(seed), floor = currentFloor(state), map = floorMap(floor.descriptor);
      const encounters = floor.exploration.pois.map(poi => poiCell(poi, map.width));
      if (!floor.nodes!.length) empty++;
      for (const node of floor.nodes!) {
        expect(map.cells[node.cell]).toBe(1);
        expect([floor.descriptor.upstairs, floor.descriptor.downstairs, ...encounters]).not.toContain(node.cell);
        const biome = BIOMES.find(b => b.version === floor.descriptor.biome)!.id;
        expect([biome, 'universal']).toContain(MATERIAL_CATALOG[node.materials[0].materialId].origin);
        expect(node.materials.every(m => m.remaining === m.quantity)).toBe(true);
      }
    }
    expect(empty).toBeGreaterThan(0);
  });

  it('only turns on at creation for material dungeons with a vault-capable policy', () => {
    const local = ungathered('gather-on', 3);
    expect(withDungeonGathering(local)).toEqual({ ok: true, state: gathered(3, 'gather-on') });
    expect(withDungeonGathering(gathered(3)).ok).toBe(false);
    expect(withDungeonGathering({ ...local, revision: 1 }).ok).toBe(false);
    const { materialLoot: _, ...plain } = local;
    expect(withDungeonGathering(plain).ok).toBe(false);
    expect(withDungeonGathering(freshDungeon('gather-legacy', 3)).ok).toBe(false);
    expect(readDungeon({ ...gathered(3), gathering: 'gathering-v2' }).ok).toBe(false);
    const { materialLoot: _m, ...noMaterials } = gathered(3);
    expect(readDungeon(noMaterials).ok).toBe(false);
  });

  it('a newly reached floor gets its own deterministic nodes', () => {
    for (let seed = 0; seed < 6; seed++) {
      const start = gathered(seed), floor = currentFloor(start), cleared = floor.descriptor.encounters.map((_, slot) => slot);
      const ready = good(readDungeon(atCell(floorWith(start, { completed: cleared.length,
        exploration: { ...floor.exploration, cleared, active: null } }), floor.descriptor.downstairs)));
      const descended = good(travelDungeon(ready, 'descend', ready.revision));
      expect(descended.depth).toBe(2);
      const second = currentFloor(descended);
      expect(second.nodes).toEqual(dungeonGatherNodes(descended.id, descended.seed, second.descriptor));
      expect(second.nodes!.every(n => n.id.startsWith(`${descended.id}:floor:2:node:`))).toBe(true);
    }
  });

  it('reload keeps harvested and partial nodes and rejects moved, inflated or missing nodes', () => {
    let state: DungeonState | undefined;
    for (let seed = 0; seed < 40 && !state; seed++) if (currentFloor(gathered(seed)).nodes!.length) state = gathered(seed);
    assert(state);
    const nodes = currentFloor(state).nodes!, [node] = nodes, pile = node.materials[0];
    const partial = nodes.map((n, i) => i ? n : { ...n, materials: [{ ...pile, remaining: 0 }] });
    expect(currentFloor(good(readDungeon(floorWith(state, { nodes: partial })))).nodes).toEqual(partial);
    const bad = [
      nodes.map((n, i) => i ? n : { ...n, cell: currentFloor(state!).descriptor.upstairs }),
      nodes.map((n, i) => i ? n : { ...n, materials: [{ ...pile, quantity: pile.quantity + 1, remaining: pile.quantity + 1 }] }),
      nodes.map((n, i) => i ? n : { ...n, materials: [{ ...pile, remaining: pile.quantity + 1 }] }),
      nodes.map((n, i) => i ? n : { ...n, id: 'x' }),
      nodes.slice(1), [...nodes, node],
    ];
    for (const value of bad) expect(readDungeon(floorWith(state, { nodes: value })), JSON.stringify(value).slice(0, 90)).toEqual({ ok: false, reason: 'invalidNodes' });
    const { nodes: _, ...bare } = currentFloor(state);
    expect(readDungeon({ ...state, floors: [bare] }).ok).toBe(false);
  });
});

describe('dungeon save format 22', () => {
  it('round-trips gathering dungeons and keeps format 21 for material-only dungeons', () => {
    const state = gathered(5), text = encodeDungeon(state); assert(text.ok);
    expect(JSON.parse(text.text).format).toBe(GATHERING_SAVE_FORMAT);
    expect(decodeDungeon(text.text)).toEqual({ ok: true, state });
    const plain = encodeDungeon(ungathered('no-gather', 5)); assert(plain.ok);
    expect(JSON.parse(plain.text).format).toBe(MATERIAL_LOOT_SAVE_FORMAT);
  });

  it('never passes gathering state off as format 21 or vice versa', () => {
    const state = gathered(7), text = encodeDungeon(state); assert(text.ok);
    const envelope = JSON.parse(text.text);
    const resign = (patch: Record<string, unknown>) => { const { digest: _, ...body } = { ...envelope, ...patch }; return JSON.stringify({ ...body, digest: hashJson(body) }); };
    expect(decodeDungeon(resign({ format: MATERIAL_LOOT_SAVE_FORMAT }))).toEqual({ ok: false, reason: 'incompatible' });
    const { gathering: _g, ...rest } = state;
    expect(decodeDungeon(resign({ payload: { ...rest, floors: rest.floors.map(({ nodes: _n, ...f }) => f) } })).ok).toBe(false);
  });
});

