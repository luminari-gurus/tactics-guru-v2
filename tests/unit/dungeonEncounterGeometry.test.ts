import { assert, expect, it, vi } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { HERO_IDS } from '../../src/content/constants';
import * as battlefields from '../../src/domain/battlefield';
import { resolveBattlefield } from '../../src/domain/battlefield';
import { projectClassFeatHero } from '../../src/domain/classFeatHeroProjection';
import { CLASS_FEAT_XP_THRESHOLDS } from '../../src/domain/classFeatProgression';
import { currentFloor, dungeonBattle, dungeonSeed, floorDescriptor, floorMap, freshDungeon, startDungeonBattle,
  resolveDungeonEncounterGeometry } from '../../src/domain/dungeon';
import { encounterBattleCatalog, LEGACY_ENCOUNTER_POLICY, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY,
  projectDungeonEnemies, VAULT_DUNGEON_SLOT } from '../../src/domain/dungeonEncounters';
import { neighbors, poiCell } from '../../src/domain/exploration';
import { progressHero } from '../../src/domain/progression';
import { atCell, checkedDungeon } from '../helpers/dungeonFixtures';

it.each([
  ['deferred legacy authored', LEGACY_ENCOUNTER_POLICY, 2, 'authored'],
  ['generated', OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, 0, 'generated'],
  ['generated vault', OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, VAULT_DUNGEON_SLOT, 'generated'],
] as const)('queries %s without hero progression or a battle snapshot and preserves legacy setup', (_label, policy, slot, kind) => {
  const run = freshDungeon('geometry-query', 73, policy), floor = currentFloor(run);
  const map = floorMap(floor.descriptor), contact = poiCell(floor.exploration.pois[slot],map.width);
  const occupied = floor.exploration.pois.map(poi=>poiCell(poi,map.width));
  const origin = neighbors(contact,map.width,map.height).find(cell=>map.cells[cell] && !occupied.includes(cell));
  assert(origin!==undefined);
  const party = HERO_IDS.map((id,index)=>progressHero(id,360,[36,5,0][index],dungeonContent.catalog));
  const state = checkedDungeon(startDungeonBattle(atCell({...run,party},origin),contact));
  const plan = floor.descriptor.encounters[slot];
  assert(plan);
  const formation = party.map(({heroId,hp,maxHp})=>({heroId,hp,maxHp}));
  const input = {seed:run.seed,depth:run.depth,slot,plan,party:formation}, unchanged = structuredClone(input);
  const query = resolveDungeonEncounterGeometry(input), ordinary = dungeonBattle(state);
  assert(query && ordinary);
  expect(input).toEqual(unchanged);
  expect(query).not.toHaveProperty('state');
  expect(query.battlefield.kind).toBe(kind);
  expect(query.seed).toBe(dungeonSeed(run.seed,run.depth,'battle',slot));
  expect(query.selection).toBe(plan.selection);
  expect(query.battlefield).toEqual(ordinary.battlefield);
  expect(query.map).toEqual(ordinary.catalog.maps[ordinary.state.mapId]);
  expect(query.map.spawns.filter(spawn=>spawn.side==='heroes').map(spawn=>spawn.unitId)).toEqual(['fighter','ranger']);
  expect(ordinary.state.units.filter(unit=>unit.side==='player').map(({defId,hp})=>[defId,hp])).toEqual([['fighter',36],['ranger',5]]);
  expect(query.baseline.enemies).toEqual(ordinary.catalog.enemies);
  // The geometry result never gets the earned hero HP or an owned ability table.
  expect(query.baseline.heroes.fighter.stats.maxHp).toBe(18);
  expect(ordinary.catalog.heroes.fighter.stats.maxHp).toBe(36);

  const authored = policy===LEGACY_ENCOUNTER_POLICY ? dungeonContent.catalog : encounterBattleCatalog(plan.selection);
  const resolved = resolveBattlefield(plan.selection.encounter,query.seed,authored);
  assert(resolved.ok);
  const expectedMap = {...resolved.map,spawns:resolved.map.spawns.filter(spawn=>spawn.side==='enemies'||spawn.unitId!=='mage')};
  expect(query.map).toEqual(expectedMap);
  const invalid = {...plan,battlefield:{...resolved.descriptor,mapHash:'sha256:'+'0'.repeat(64)}};
  expect(resolveDungeonEncounterGeometry({...input,plan:invalid})).toBeNull();
  if (policy!==LEGACY_ENCOUNTER_POLICY) {
    expect(resolveDungeonEncounterGeometry({...input,plan:{...plan,battlefield:null}})).toBeNull();
    expect(resolveDungeonEncounterGeometry({...input,seed:74})).toBeNull();
  }
});

it('resolves a repeated encounter once while still checking the saved descriptor and party', () => {
  const run = freshDungeon('geometry-reuse', 73, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY);
  const plans = currentFloor(run).descriptor.encounters;
  const party = HERO_IDS.map(heroId=>({heroId,hp:10,maxHp:10}));
  const query = (slot:number, changes = {}) => resolveDungeonEncounterGeometry({seed:run.seed,depth:run.depth,slot,plan:plans[slot],party,...changes});
  query(1); // Start from another encounter, whatever ran before this case.
  const resolver = vi.spyOn(battlefields,'resolveBattlefield');
  try {
    const first = query(0);
    assert(first);
    expect(query(0,{plan:structuredClone(plans[0])})).toEqual(first);
    expect(resolver).toHaveBeenCalledTimes(1);

    const tampered = {...plans[0],battlefield:{...plans[0].battlefield!,mapHash:'sha256:'+'0'.repeat(64)}};
    expect(query(0,{plan:tampered})).toBeNull();
    const reduced = query(0,{party:party.map(hero=>hero.heroId==='mage'?{...hero,hp:0}:hero)});
    expect(reduced!.map.spawns).toEqual(first.map.spawns.filter(spawn=>spawn.unitId!=='mage'));
    expect(query(0)).toEqual(first);
    expect(resolver).toHaveBeenCalledTimes(1);

    expect(query(1)!.battlefield).toEqual(plans[1].battlefield);
    expect(resolver).toHaveBeenCalledTimes(2);
    expect(query(1,{seed:74})).toBeNull();
    expect(resolver).toHaveBeenCalledTimes(3);
  } finally { resolver.mockRestore(); }
});

it('uses actual projected L6 HP capacity and injured strength without a legacy party or changed spawn cells', () => {
  const seed=73,depth=4,slot=VAULT_DUNGEON_SLOT;
  const plan=floorDescriptor(seed,depth,undefined,OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY).encounters[slot];
  const formation=HERO_IDS.map((heroId,index)=>{
    const hero=projectClassFeatHero({heroId,xp:CLASS_FEAT_XP_THRESHOLDS[5],hp:[42,32,27][index]},heroId,dungeonContent.catalog);
    assert(hero);
    expect(hero.level).toBe(6);
    return {heroId,hp:hero.hp,maxHp:hero.maxHp};
  });
  expect(formation.map(({hp,maxHp})=>[hp,maxHp])).toEqual([[42,48],[32,37],[27,31]]);
  const exact=resolveDungeonEncounterGeometry({seed,depth,slot,plan,party:formation});
  const legacyShape=resolveDungeonEncounterGeometry({seed,depth,slot,plan,
    party:HERO_IDS.map((heroId,index)=>progressHero(heroId,600,formation[index].hp,dungeonContent.catalog))});
  assert(exact && legacyShape && plan.selection.policy!==LEGACY_ENCOUNTER_POLICY);
  expect(exact.map).toEqual(legacyShape.map);
  expect(exact.map.spawns.filter(spawn=>spawn.side==='heroes').map(spawn=>spawn.unitId)).toEqual(['fighter','ranger','mage']);
  expect(exact.battlefield).toEqual(legacyShape.battlefield);
  expect(exact.seed).toBe(legacyShape.seed);
  const baseline=encounterBattleCatalog(plan.selection);
  const strength=(1+42/48)/2 + (1+32/37)/2 + (1+27/31)/2;
  expect(exact.baseline.enemies).toEqual(projectDungeonEnemies(depth,'vault',baseline,plan.selection.scalingPolicy,strength).enemies);
  const enemies = exact.map.spawns.flatMap(spawn=>spawn.side==='enemies'?[spawn.unitId]:[]);
  expect(enemies.map(id=>exact.baseline.enemies[id].stats)).not.toEqual(enemies.map(id=>legacyShape.baseline.enemies[id].stats));
});
