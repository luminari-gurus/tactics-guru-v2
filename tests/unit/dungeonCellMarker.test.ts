import { expect, it } from 'vitest';
import { dungeonCellMarker, dungeonContactLabel } from '../../src/ui/dungeonMap';
import { freshDungeon } from '../../src/domain/dungeon';

it.each(['↑', '↓'] as const)('resolves encounter and loot overlap on %s stairs', stair => {
  for (const loot of [false, true]) {
    expect(dungeonCellMarker(stair, 'normal', loot)).toBe('N');
    expect(dungeonCellMarker(stair, 'cleared', loot)).toBe(stair);
    expect(dungeonCellMarker(stair, undefined, loot)).toBe(stair);
  }
});

it('resolves encounter and loot markers away from stairs', () => {
  expect(dungeonCellMarker('', 'normal', true)).toBe('N');
  expect(dungeonCellMarker('', 'elite', true)).toBe('E');
  expect(dungeonCellMarker('', 'vault', true)).toBe('V');
  expect(dungeonCellMarker('', 'boss', true)).toBe('G');
  expect(dungeonCellMarker('', 'cleared', true)).toBe('◆');
  expect(dungeonCellMarker('', undefined, true)).toBe('◆');
  expect(dungeonCellMarker('', 'cleared', false)).toBe('✓');
  expect(dungeonCellMarker('', undefined, false)).toBe('');
});

it('shows exploration sites under encounters, stairs and loot, except that an armed trap hides loot', () => {
  expect(dungeonCellMarker('', 'normal', false, 'armed')).toBe('N');
  expect(dungeonCellMarker('', 'cleared', true, 'armed')).toBe('▲');
  expect(dungeonCellMarker('', undefined, true, 'open')).toBe('◆');
  expect(dungeonCellMarker('', 'cleared', false, 'open')).toBe('■');
  for (const done of ['taken', 'disarmed', 'sprung'] as const) expect(dungeonCellMarker('', undefined, false, done)).toBe('✓');
});

it('shows a gathering node until it is emptied', () => {
  expect(dungeonCellMarker('', undefined, false, 'node')).toBe('✿');
  expect(dungeonCellMarker('', undefined, false, 'gathered')).toBe('✓');
});

it('derives the contact name from the selected encounter and roster', () => {
  const floor = freshDungeon('contact-label', 13).floors[0];
  expect(dungeonContactLabel(floor, 0)).toMatch(/^Normal · Goblin /);
  expect(dungeonContactLabel(floor, 1)).toMatch(/^(Elite|Vault) · Goblin /);
  expect(dungeonContactLabel(floor, 2)).toMatch(/^Guardian · Goblin /);
});
