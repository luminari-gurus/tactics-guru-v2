import { describe, expect, it } from 'vitest';
import { CONTENT_BOUNDS, OPTIONAL_TERRAIN_IDS, TERRAIN_HAZARD_TRIGGERS } from '../../src/content/constants';
import { generatedBattlefieldSources } from '../../src/content/battlefieldTypes';
import { regionalTerrainContent } from '../../src/content/regionalTerrain';
import type { ContentCatalog, MapRecord, TerrainHazardTrigger, TerrainRecord } from '../../src/content/types';
import { validateContent } from '../../src/content/validate';
import { endOfTurnHazard, pathHazardHits } from '../../src/domain/terrainHazards';
import { catalogFixture, mapFixture } from './fixtures/contentContract';

const fixture = (): any => structuredClone(catalogFixture);
/** Legacy Quarry Shaft spike_trap parity: 2 damage on crossing/entry at move cost 1. */
const spikeTerrain = (hazard: unknown = { triggers: ['crossing', 'entry'], damage: 2 }): Record<string, unknown> =>
  ({ id: 'spikes', surfaceAssetId: 'asset:fixture_grass', moveCost: 1, walkable: true, blocksLineOfSight: false, hazard });
/** Legacy Ember lava_burn parity: 3 damage on crossing/entry/end turn at move cost 2. */
const lavaTerrain = (hazard: unknown = { triggers: ['crossing', 'entry', 'endOfTurn'], damage: 3 }): Record<string, unknown> =>
  ({ id: 'lava', surfaceAssetId: 'asset:fixture_grass', moveCost: 2, walkable: true, blocksLineOfSight: false, hazard });

describe('terrain hazard content contract', () => {
  it('exposes the canonical trigger order, damage bounds and optional spikes ID', () => {
    expect(TERRAIN_HAZARD_TRIGGERS).toEqual(['crossing', 'entry', 'endOfTurn']);
    expect(CONTENT_BOUNDS.hazardDamage).toEqual({ min: 1, max: 10 });
    expect(OPTIONAL_TERRAIN_IDS).toContain('spikes');
  });

  it('admits legacy-parity hazard terrains and keeps the fixture catalog valid', () => {
    const c = fixture();
    c.terrains.spikes = spikeTerrain();
    c.terrains.lava = lavaTerrain();
    expect(validateContent(c).ok).toBe(true);
  });

  it('admits map cells and spawns on walkable hazard terrain', () => {
    const c = fixture();
    c.terrains.spikes = spikeTerrain();
    c.maps['map:contract_fixture'].cells[0].terrainId = 'spikes';
    expect(validateContent(c).ok).toBe(true);
  });

  it.each([
    ['crossing only', ['crossing']],
    ['entry only', ['entry']],
    ['endOfTurn only', ['endOfTurn']],
    ['crossing and entry', ['crossing', 'entry']],
    ['all three triggers', ['crossing', 'entry', 'endOfTurn']],
  ])('admits the canonical trigger subset %s', (_label, triggers) => {
    const c = fixture();
    c.terrains.spikes = spikeTerrain({ triggers, damage: 1 });
    expect(validateContent(c).ok).toBe(true);
  });

  it.each([[1], [10]])('admits the inclusive damage bound %i', damage => {
    const c = fixture();
    c.terrains.spikes = spikeTerrain({ triggers: ['crossing'], damage });
    expect(validateContent(c).ok).toBe(true);
  });

  const rejections: [string, (c: any) => void][] = [
    ['zero damage', c => { c.terrains.spikes.hazard.damage = 0; }],
    ['damage above the bound', c => { c.terrains.spikes.hazard.damage = 11; }],
    ['fractional damage', c => { c.terrains.spikes.hazard.damage = 2.5; }],
    ['non-numeric damage', c => { c.terrains.spikes.hazard.damage = '2'; }],
    ['missing damage', c => { delete c.terrains.spikes.hazard.damage; }],
    ['missing triggers', c => { delete c.terrains.spikes.hazard.triggers; }],
    ['extra hazard key', c => { c.terrains.spikes.hazard.id = 'spike_trap'; }],
    ['non-record hazard', c => { c.terrains.spikes.hazard = 'lava_burn'; }],
    ['empty triggers', c => { c.terrains.spikes.hazard.triggers = []; }],
    ['unknown trigger', c => { c.terrains.spikes.hazard.triggers = ['burn']; }],
    ['duplicate triggers', c => { c.terrains.spikes.hazard.triggers = ['crossing', 'crossing']; }],
    ['non-canonical trigger order', c => { c.terrains.spikes.hazard.triggers = ['entry', 'crossing']; }],
    ['trailing end-of-turn trigger', c => { c.terrains.spikes.hazard.triggers = ['crossing', 'endOfTurn', 'entry']; }],
    ['non-string trigger', c => { c.terrains.spikes.hazard.triggers = ['crossing', 1]; }],
    ['triggers outside an array', c => { c.terrains.spikes.hazard.triggers = 'crossing'; }],
    ['hazard on impassable terrain', c => { c.terrains.spikes.walkable = false; }],
  ];
  it.each(rejections)('rejects a hazard terrain with %s', (_label, mutate) => {
    const c = fixture();
    c.terrains.spikes = spikeTerrain();
    mutate(c);
    expect(validateContent(c).ok).toBe(false);
  });

  it('rejects a hazard on legacy impassable lava without changing its record', () => {
    const c = fixture();
    c.terrains.lava = { id: 'lava', surfaceAssetId: 'asset:fixture_grass', moveCost: 1, walkable: false, blocksLineOfSight: false };
    expect(validateContent(c).ok).toBe(true);
    c.terrains.lava.hazard = { triggers: ['crossing', 'entry'], damage: 3 };
    expect(validateContent(c).ok).toBe(false);
  });
});

describe('hazard projections stay behind the versioned opt-in', () => {
  const hazardProfiles = ['quarry-v2', 'ember-wastes-v2'] as const;
  it.each(Object.keys(generatedBattlefieldSources).filter(key => !hazardProfiles.includes(key as typeof hazardProfiles[number])))
  ('projects no hazard terrain for %s', key => {
    const source = generatedBattlefieldSources[key as keyof typeof generatedBattlefieldSources];
    const projected = regionalTerrainContent(catalogFixture as ContentCatalog, source);
    for (const terrain of Object.values(projected.terrains) as readonly TerrainRecord[])
      expect(Object.hasOwn(terrain, 'hazard')).toBe(false);
    expect(Object.hasOwn(projected.terrains, 'spikes')).toBe(false);
  });

  it('projects the legacy-parity spike bed only into quarry-v2', () => {
    const projected = regionalTerrainContent(catalogFixture as ContentCatalog, generatedBattlefieldSources['quarry-v2']);
    const spikes = projected.terrains.spikes as TerrainRecord;
    expect(spikes.walkable).toBe(true);
    expect(spikes.moveCost).toBe(1);
    expect(spikes.hazard).toEqual({ triggers: ['crossing', 'entry'], damage: 2 });
  });

  it('projects walkable lava fords only into ember-wastes-v2', () => {
    const projected = regionalTerrainContent(catalogFixture as ContentCatalog, generatedBattlefieldSources['ember-wastes-v2']);
    const lava = projected.terrains.lava_flow as TerrainRecord;
    expect(lava.walkable).toBe(true);
    expect(lava.moveCost).toBe(2);
    expect(lava.hazard).toEqual({ triggers: ['crossing', 'entry', 'endOfTurn'], damage: 3 });
    expect(Object.hasOwn(projected.terrains, 'lava')).toBe(false);
  });

  it('keeps ember-wastes lava impassable and hazard-free', () => {
    const projected = regionalTerrainContent(catalogFixture as ContentCatalog, generatedBattlefieldSources['ember-wastes-v1']);
    const lava = projected.terrains.lava as TerrainRecord;
    expect(lava.walkable).toBe(false);
    expect(Object.hasOwn(lava, 'hazard')).toBe(false);
  });
});

describe('terrain hazard lookup indexes', () => {
  const path = [{ x:0, y:0 }, { x:1, y:0 }, { x:2, y:0 }];
  const cells: MapRecord['cells'] = path.map((cell, i) => ({
    ...cell, elevation:0, terrainId:i === 1 ? 'grass_path' : 'grass',
  }));
  const unit = { cell:path[1], hp:10 };
  function withHazard(id: 'grass_path' | 'stone', damage: number,
    triggers: readonly TerrainHazardTrigger[] = ['crossing','entry','endOfTurn']): ContentCatalog {
    return { ...catalogFixture, terrains: { ...catalogFixture.terrains,
      [id]: { ...catalogFixture.terrains[id], hazard: { damage, triggers } },
    } };
  }

  it('never scans map cells when the terrain dictionary is hazard-free', () => {
    let reads = 0;
    const map:MapRecord = { ...mapFixture, width:3, get cells() { reads++; return cells; } };
    for (let i=0;i<10;i++) {
      expect(endOfTurnHazard(unit,map,catalogFixture)).toBeNull();
      expect(pathHazardHits(path,map,catalogFixture)).toEqual([]);
    }
    expect(reads).toBe(0);
  });

  it('scans once and remembers that optional hazard terrain is absent from the map', () => {
    let reads = 0;
    const map:MapRecord = { ...mapFixture, width:3, get cells() { reads++; return cells; } };
    const catalog=withHazard('stone',3), projection={...catalog};
    for (let i=0;i<10;i++) {
      expect(endOfTurnHazard(unit,map,catalog)).toBeNull();
      expect(pathHazardHits(path,map,projection)).toEqual([]);
    }
    expect(reads).toBe(1);
  });

  it('shares a populated index across path and turn-end hooks without rescanning', () => {
    let reads = 0;
    const map:MapRecord = { ...mapFixture, width:3, get cells() { reads++; return cells; } };
    const catalog=withHazard('grass_path',3);
    // Empty moves and defeated units do not build an index.
    expect(pathHazardHits([path[0]],map,catalog)).toEqual([]);
    expect(endOfTurnHazard({ ...unit, hp:0 },map,catalog)).toBeNull();
    expect(reads).toBe(0);
    for (let i=0;i<10;i++) {
      expect(pathHazardHits(path,map,catalog)).toEqual([{cell:path[1],trigger:'crossing',damage:3}]);
      expect(pathHazardHits(path.slice(0,2),map,catalog)).toEqual([{cell:path[1],trigger:'entry',damage:3}]);
      expect(endOfTurnHazard(unit,map,catalog)).toEqual({cell:path[1],trigger:'endOfTurn',damage:3});
    }
    expect(reads).toBe(1);
  });

  it('does not reuse indexes for a different layout with the same map ID or changed terrain rules', () => {
    const map:MapRecord = { ...mapFixture, width:3, cells };
    const other:MapRecord = { ...map, cells:cells.map(cell=>({ ...cell, terrainId:'grass' })) };
    const catalog=withHazard('grass_path',3), changed=withHazard('grass_path',5,['entry']);
    expect(pathHazardHits(path,other,catalog)).toEqual([]);
    expect(pathHazardHits(path,map,catalog)).toEqual([{cell:path[1],trigger:'crossing',damage:3}]);
    expect(endOfTurnHazard(unit,map,changed)).toBeNull();
    expect(pathHazardHits(path.slice(0,2),map,changed)).toEqual([{cell:path[1],trigger:'entry',damage:5}]);
    expect(endOfTurnHazard(unit,map,catalog)).toEqual({cell:path[1],trigger:'endOfTurn',damage:3});
    expect(endOfTurnHazard(unit,other,catalog)).toBeNull();
  });
});
