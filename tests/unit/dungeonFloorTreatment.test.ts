import { describe, expect, it } from 'vitest';
import { BIOMES } from '../../src/map/biomes';
import { floorPatch, floorPatchSeed } from '../../src/ui/dungeonFloorTreatment';

describe('Dungeon terrain patches', () => {
  it('keeps the v1 forest patch boundaries across adjacent cells', () => {
    const seed = floorPatchSeed(19, 'forest-v1');
    const symbols = { shade: 's', plain: '.', highlight: 'h' };
    const rows = Array.from({ length: 8 }, (_, y) =>
      Array.from({ length: 10 }, (_, x) => symbols[floorPatch(seed, x, y)]).join(''));
    expect(rows).toEqual([
      '.hhhhhhhhh', '..hhhhhhhh', 's..hhhhhhh', 'ss..hhhh.h',
      'sss.hh....', 'sss.......', 'sss....ss.', 'sss..sssss',
    ]);
  });

  it('reproduces each biome in reverse discovery order and distinguishes floor seeds', () => {
    const sample = (seed: number, cells: number[]) =>
      cells.map(i => floorPatch(seed, i % 20, Math.floor(i / 20))).join(',');
    const cells = Array.from({ length: 400 }, (_, i) => i);
    const fields = BIOMES.map(biome => {
      const seed = floorPatchSeed(0xffffffff, biome.version);
      const field = sample(seed, cells);
      expect(sample(seed, [...cells].reverse()).split(',').reverse().join(',')).toBe(field);
      expect(sample(floorPatchSeed(0, biome.version), cells)).not.toBe(field);
      return field;
    });
    expect(new Set(fields).size).toBe(BIOMES.length);
  });
});
