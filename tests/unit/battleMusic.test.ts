import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { generatedBattlefieldSources } from '../../src/content/battlefieldTypes';
import { authoredEncounters } from '../../src/content/encounters';
import { fullBiomeDungeonEncounterCatalog } from '../../src/content/expandedDungeonEncounters';
import { QBERT_MAP_ID } from '../../src/content/qbertPyramid';
import { BIOMES } from '../../src/map/biomes';
import { battleMusic } from '../../src/phaser/battleMusic';

it('uses the actual generated biome even when the encounter name suggests a different board', () => {
  for (const source of Object.values(generatedBattlefieldSources)) {
    expect(battleMusic('map:forest_ruins', source)).toBe(source.biome);
  }
  expect(battleMusic('map:unknown')).toBeNull();
});

it('recognizes older patrols, guardians and the scripted crossing formation', () => {
  for (const pool of fullBiomeDungeonEncounterCatalog.pools) {
    for (const { source } of pool.maps) {
      if (source.kind !== 'authored') continue;
      const expected = source.mapId === 'map:hobgoblin_formation' ? 'woodland-crossing'
        : authoredEncounters.some(e => e.mapId === source.mapId)
          ? source.mapId.slice(4).replaceAll('_', '-') : pool.biome;
      expect(battleMusic(source.mapId, source), source.mapId).toBe(expected);
    }
  }
});

it('ships a distinct bounded recording for the menu, each biome and every named board', async () => {
  const songs = ['menu', ...BIOMES.map(b => b.id), ...authoredEncounters.map(e => battleMusic(e.mapId)),
    battleMusic(QBERT_MAP_ID)];
  expect(songs).not.toContain(null);
  const dir = 'public/audio/themes';
  const files = await readdir(dir);
  expect(files.sort()).toEqual(songs.map(song => song + '.mp3').sort());
  const hashes = new Set<string>();
  for (const file of files) {
    const bytes = await readFile(dir + '/' + file);
    expect(bytes.length, file).toBeGreaterThan(0);
    expect(bytes.length, file).toBeLessThanOrEqual(768 * 1024);
    hashes.add(createHash('sha256').update(bytes).digest('hex'));
  }
  expect(hashes.size).toBe(songs.length);
});
