import { describe, expect, it } from 'vitest';
import { CONTENT_BOUNDS, OPTIONAL_TERRAIN_IDS, TERRAIN_HAZARD_TRIGGERS } from '../../src/content/constants';
import { generatedBattlefieldSources } from '../../src/content/battlefieldTypes';
import { regionalTerrainContent } from '../../src/content/regionalTerrain';
import type { ContentCatalog, TerrainRecord } from '../../src/content/types';
import { validateContent } from '../../src/content/validate';
import { catalogFixture } from './fixtures/contentContract';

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

describe('no live hazard rules ship with the schema', () => {
  it.each(Object.keys(generatedBattlefieldSources))('projects no hazard terrain for %s', key => {
    const source = generatedBattlefieldSources[key as keyof typeof generatedBattlefieldSources];
    const projected = regionalTerrainContent(catalogFixture as ContentCatalog, source);
    for (const terrain of Object.values(projected.terrains) as readonly TerrainRecord[])
      expect(Object.hasOwn(terrain, 'hazard')).toBe(false);
    expect(Object.hasOwn(projected.terrains, 'spikes')).toBe(false);
  });

  it('keeps ember-wastes lava impassable and hazard-free', () => {
    const projected = regionalTerrainContent(catalogFixture as ContentCatalog, generatedBattlefieldSources['ember-wastes-v1']);
    const lava = projected.terrains.lava as TerrainRecord;
    expect(lava.walkable).toBe(false);
    expect(Object.hasOwn(lava, 'hazard')).toBe(false);
  });
});