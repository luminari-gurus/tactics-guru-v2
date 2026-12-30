import { assert, describe, expect, it } from 'vitest';
import { MATERIAL_CATALOG } from '../../src/content/craftingMaterials';
import { BIOMES } from '../../src/map/biomes';
import { hashJson } from '../../src/domain/contentIdentity';
import { acceptDungeonBattle, currentFloor, DUNGEON_GATHERING, DUNGEON_MATERIAL_LOOT, dungeonGatherNodes, dungeonLootReward,
  dungeonMaterialLoot, floorMap, freshLocalDungeon, readDungeon, startDungeonBattle, travelDungeon, withMaterials, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon, GATHERING_SAVE_FORMAT, LOCAL_RULES_SAVE_FORMAT, MATERIAL_LOOT_SAVE_FORMAT } from '../../src/domain/dungeonSaveEnvelope';
import { dungeonSeed } from '../../src/domain/dungeon';
import { GATHERING_MAX_NODES, gatheringSeed, planGatheringNodes } from '../../src/domain/gatheringNodes';
import { materialLootSeed } from '../../src/domain/materialLoot';
import { neighbors, poiCell } from '../../src/domain/exploration';
import { format20Dungeon, atCell, contactBattle } from '../helpers/dungeonFixtures';

const good = (result: DungeonResult) => { assert(result.ok, result.ok ? '' : result.reason); return result.state; };
const materialOnly = (seed:number,id:string) => good(readDungeon({...format20Dungeon(id,seed),materialLoot:DUNGEON_MATERIAL_LOOT}));
const gathered = (seed = 13, id = `gather-${seed}`) => {
  // Explicit synthetic fixture. Ordinary production starts do not set gathering.
  const state=materialOnly(seed,id), [floor]=state.floors;
  return good(readDungeon({...state,gathering:DUNGEON_GATHERING,
    floors:[{...floor,nodes:dungeonGatherNodes(id,seed,floor.descriptor)}]}));
};
const exactRoundtrip = (state:DungeonState,format:number) => {
  const written=encodeDungeon(state);assert(written.ok);
  expect(JSON.parse(written.text).format).toBe(format);
  const decoded=decodeDungeon(written.text);assert(decoded.ok);
  expect(decoded.state).toEqual(state);
  expect(encodeDungeon(decoded.state)).toEqual(written);
  return written.text;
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
    const exact=(biome:'forest'|'quarry',seed=10)=>planGatheringNodes({seed,depth:4,biome,cells:open,reserved:new Set([1,2,3,6])});
    expect(exact('forest')).toEqual([
      {index:0,cell:8,materials:[{materialId:'material:forest-pine-resin',quantity:3}]},
      {index:1,cell:54,materials:[{materialId:'material:forest-pine-resin',quantity:2}]},
    ]);
    expect(exact('quarry')).toEqual([
      {index:0,cell:8,materials:[{materialId:'material:quarry-iron-ore',quantity:1}]},
      {index:1,cell:54,materials:[{materialId:'material:quarry-rough-stone',quantity:2}]},
    ]);
    expect(exact('quarry',12)).toEqual([]);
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

  it('leaves ordinary fresh starts unflagged and requires the exact supported marker pair', () => {
    const local = freshLocalDungeon('gather-off', 3);
    expect(local).not.toHaveProperty('gathering');
    expect(local).not.toHaveProperty('materialLoot');
    expect(readDungeon({ ...gathered(3), gathering: 'gathering-v2' }).ok).toBe(false);
    const { materialLoot: _, ...noMaterials } = gathered(3);
    expect(readDungeon(noMaterials).ok).toBe(false);
  });

  it('a newly reached floor gets its own deterministic nodes', () => {
    for (let seed = 0; seed < 6; seed++) {
      const start = gathered(seed), floor = currentFloor(start), cleared = floor.descriptor.encounters.map((_, slot) => slot);
      const map=floorMap(floor.descriptor);
      const loot=cleared.map((slot,rewardIndex)=>({
        ...dungeonLootReward(start,rewardIndex,slot,poiCell(floor.exploration.pois[slot],map.width)),
        materials:dungeonMaterialLoot(start,floor.descriptor,rewardIndex),
      }));
      const ready = good(readDungeon(atCell(floorWith(start, { completed: cleared.length, loot,
        exploration: { ...floor.exploration, cleared, active: null } }), floor.descriptor.downstairs)));
      const descended = good(travelDungeon(ready, 'descend', ready.revision));
      expect(descended.depth).toBe(2);
      const second = currentFloor(descended);
      expect(second.nodes).toEqual(dungeonGatherNodes(descended.id, descended.seed, second.descriptor));
      expect(second.nodes!.every(n => n.id.startsWith(`${descended.id}:floor:2:node:`))).toBe(true);
      exactRoundtrip(descended,GATHERING_SAVE_FORMAT);
    }
  });

  it('round-trips partial and depleted nodes and denies damaged format-22 bytes', () => {
    let state:DungeonState|undefined;
    for(let seed=0; seed<40 && !state; seed++) {
      const candidate=gathered(seed), nodes=currentFloor(candidate).nodes!;
      if(nodes.length===2 && nodes[0].materials[0].quantity>1) state=candidate;
    }
    assert(state);
    const nodes=currentFloor(state).nodes!, [node]=nodes, pile=node.materials[0];
    const partial=nodes.map((entry,i)=>({...entry,materials:[{...entry.materials[0],remaining:i===0?pile.quantity-1:0}]}));
    const depleted=partial.map(entry=>({...entry,materials:[{...entry.materials[0],remaining:0}]}));
    for(const update of [partial,depleted])
      exactRoundtrip(good(readDungeon(floorWith(state,{nodes:update}))),GATHERING_SAVE_FORMAT);
    const {digest:_,...envelope}=JSON.parse(exactRoundtrip(state,GATHERING_SAVE_FORMAT));
    const bad=[
      nodes.map((n,i)=>i?n:{...n,cell:currentFloor(state!).descriptor.upstairs}),
      nodes.map((n,i)=>i?n:{...n,materials:[{...pile,quantity:pile.quantity+1,remaining:pile.quantity+1}]}),
      nodes.map((n,i)=>i?n:{...n,materials:[{...pile,remaining:pile.quantity+1}]}),
      nodes.map((n,i)=>i?n:{...n,id:'x'}),nodes.slice(1),[...nodes,node],
    ];
    const {nodes:__,...bare}=currentFloor(state);
    for(const payload of [...bad.map(nodes=>floorWith(state!,{nodes})),{...state,floors:[bare]}]) {
      expect(readDungeon(payload).ok).toBe(false);
      const body={...envelope,payload};
      expect(decodeDungeon(JSON.stringify({...body,digest:hashJson(body)})).ok).toBe(false);
    }
  });
});

describe('dungeon save format 22', () => {
  it('round-trips genuine formats 20, 21 and 22 byte-for-byte, without promotion', () => {
    exactRoundtrip(format20Dungeon('no-materials',5),20);
    exactRoundtrip(materialOnly(5,'materials-only'),MATERIAL_LOOT_SAVE_FORMAT);
    exactRoundtrip(gathered(5),GATHERING_SAVE_FORMAT);
  });

  it('preserves nodes in an active contact and in a defeated format-22 save',()=>{
    const state=gathered(5), floor=currentFloor(state), map=floorMap(floor.descriptor);
    const occupied=new Set(floor.exploration.pois.map(poi=>poiCell(poi,map.width)));
    const contact=[...occupied][0], approach=neighbors(contact,map.width,map.height).find(cell=>map.cells[cell] && !occupied.has(cell));
    assert(approach!==undefined);
    const entered=good(startDungeonBattle(atCell(state,approach),contact));
    exactRoundtrip(entered,GATHERING_SAVE_FORMAT);
    const battle=entered.activeBattle!;
    const lost=good(acceptDungeonBattle(entered,{...battle,outcome:'playerLoss',
      units:battle.units.map(unit=>unit.side==='player'?{...unit,hp:0}:unit)}));
    expect(lost.phase).toBe('defeat');
    expect(currentFloor(lost).nodes).toEqual(currentFloor(state).nodes);
    exactRoundtrip(lost,GATHERING_SAVE_FORMAT);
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

describe('materials beside the local rules', () => {
  const local = (seed: number) => good(readDungeon(withMaterials(freshLocalDungeon(`local-${seed}`, seed))));

  it('never places a node on a cache or trap', () => {
    // Without the reservation, a node would land on a site on each of these floors.
    for (const seed of [104, 177, 374]) {
      const state = withMaterials(freshLocalDungeon(`local-${seed}`, seed)), floor = currentFloor(state);
      const sites = new Set(floor.sites!.map(site => site.cell));
      expect(dungeonGatherNodes(state.id, seed, floor.descriptor).some(node => sites.has(node.cell))).toBe(true);
      expect(floor.nodes!.filter(node => sites.has(node.cell))).toEqual([]);
    }
  });

  it('keeps every rule and its materials through a victory, a descent and a reload', () => {
    const start = local(13), entered = contactBattle(start, 0);
    exactRoundtrip(entered, LOCAL_RULES_SAVE_FORMAT);
    const battle = entered.activeBattle!;
    const won = good(acceptDungeonBattle(entered, { ...battle, outcome: 'playerWin',
      units: battle.units.map(unit => unit.side === 'enemy' ? { ...unit, hp: 0 } : unit) }));
    expect(currentFloor(won).loot![0].materials).toEqual(dungeonMaterialLoot(won, currentFloor(won).descriptor, 0));
    exactRoundtrip(won, LOCAL_RULES_SAVE_FORMAT);

    const floor = currentFloor(start), { encounters, downstairs } = floor.descriptor, map = floorMap(floor.descriptor);
    const loot = encounters.map(({ selection }, slot) => ({
      ...dungeonLootReward(start, slot, slot, poiCell(floor.exploration.pois[slot], map.width), selection.kind),
      materials: dungeonMaterialLoot(start, floor.descriptor, slot),
    }));
    const ready = good(readDungeon(atCell(floorWith(start, { completed: loot.length, loot,
      exploration: { ...floor.exploration, cleared: loot.map(({ slot }) => slot), active: null } }), downstairs)));
    const second = good(travelDungeon(ready, 'descend', ready.revision)), arrived = currentFloor(second);
    expect(arrived.nodes).toEqual(dungeonGatherNodes(second.id, second.seed, arrived.descriptor, arrived.sites));
    exactRoundtrip(second, LOCAL_RULES_SAVE_FORMAT);
  });

  it('keeps the identity of saves without materials, and gives saves with them another', () => {
    // Leave out rules added later: this pins a save that already exists.
    const existing: DungeonState & { classStats?: unknown } = freshLocalDungeon('local-13', 13);
    delete existing.classStats;
    const plain = JSON.parse(exactRoundtrip(existing, LOCAL_RULES_SAVE_FORMAT));
    const { digest: _, ...body } = JSON.parse(exactRoundtrip(local(13), LOCAL_RULES_SAVE_FORMAT));
    expect(plain.identity).toBe('sha256:c05a35edc55d74f0ba09ccc16069e84f99b963265da911bdcdf32791b903f709');
    expect(body.identity).not.toBe(plain.identity);
    // A build that does not know about materials would compute the plain identity and refuse this save.
    const relabelled = { ...body, identity: plain.identity };
    expect(decodeDungeon(JSON.stringify({ ...relabelled, digest: hashJson(relabelled) }))).toEqual({ ok: false, reason: 'incompatible' });
  });
});
