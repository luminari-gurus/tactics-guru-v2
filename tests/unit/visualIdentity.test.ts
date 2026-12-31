import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { healthColor } from '../../src/phaser/healthBar';
import { paint } from '../../src/phaser/skySignals';
import { landscapeFor } from '../../src/phaser/skyBelow';
import { showerLight } from '../../src/phaser/skyWeather';

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const tokens = Object.fromEntries([...read('ui/theme/tokens.css').matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/g)].map(([, name, value]) => [name, value]));

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(first: string, second: string) {
  for (const name of [first, second]) if (!tokens[name]) throw Error(`Unknown colour token ${name}`);
  const [light, dark] = [luminance(tokens[first]), luminance(tokens[second])].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

it('keeps names, warnings and health readable on the matching cloth and slip', () => {
  const luma = (value: number) => luminance('#' + value.toString(16).padStart(6,'0')) + .05;
  for (const light of [paint.oyster, paint.silver, paint.ash, paint.clay, healthColor(1), healthColor(.5), healthColor(.25)])
    expect(luma(light) / luma(paint.ink)).toBeGreaterThanOrEqual(4.5);
  expect(luma(paint.oyster) / luma(paint.oxide)).toBeGreaterThanOrEqual(4.5);
});

it('reserves the aqueduct for its authored supports', () => {
  expect(landscapeFor('map:forest_ruins')).toBe('valley');
  expect(landscapeFor('map:desert_patrol')).toBe('desert');
  for (const map of ['map:forest_patrol', 'map:woodland_crossing', 'map:ruined_approach', 'map:qbert_pyramid'])
    expect(landscapeFor(map)).toBeUndefined();
});

it('breaks the shower into an updraft and a long quiet sunlit interval', () => {
  expect(showerLight(0)).toEqual({rain:1,sun:0,gust:0});
  expect(showerLight(9).gust).toBe(1);
  expect(showerLight(10).sun).toBeGreaterThan(0);
  expect(showerLight(18)).toEqual({rain:0,sun:1,gust:0});
  expect(showerLight(36)).toEqual(showerLight(0));
});

describe('High Ground palette', () => {
  it.each([
    // Text on fog
    ['mist', 'fog-deep'], ['mist', 'fog'], ['mist', 'fog-lift'],
    ['mist-soft', 'fog-deep'], ['mist-soft', 'fog'], ['mist-soft', 'fog-lift'],
    ['dawn', 'fog-deep'], ['dawn', 'fog'], ['dawn', 'ink'], ['tide-bright', 'fog-deep'], ['idle-ink', 'idle'],
    // Text on slabs and tiles
    ['ink', 'turf'], ['ink', 'turf-low'], ['ink', 'chalk'], ['ink', 'dawn'],
    ['ink-soft', 'turf'], ['ink-soft', 'turf-low'], ['ink-soft', 'chalk'],
    ['tide', 'turf'], ['tide', 'turf-low'], ['madder', 'turf'], ['madder', 'chalk'],
  ])('keeps %s text on %s at 4.5:1 or better', (text, ground) => {
    expect(contrast(text, ground)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps text on the translucent desktop card readable over any board colour', () => {
    const [, r, g, b, alpha] = read('style.css').match(/--card-glass:rgb\((\d+) (\d+) (\d+) \/ (\.\d+)\)/)!.map(Number);
    const overWhite = '#' + [r, g, b].map(channel => Math.round(channel * alpha + 255 * (1 - alpha)).toString(16).padStart(2, '0')).join('');
    expect((luminance(tokens.mist) + 0.05) / (luminance(overWhite) + 0.05)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    // Focus rings against their gap and against the ground outside them
    ['chalk', 'ink'], ['chalk', 'fog-deep'], ['ink', 'turf'], ['ink', 'turf-low'],
    // Seams and marks that name a kind of command, and the health blocks
    ['tide', 'chalk'], ['madder', 'chalk'], ['heather', 'chalk'], ['ivy', 'chalk'], ['dawn-side', 'chalk'],
    ['tide-bright', 'fog'], ['madder-bright', 'fog'], ['fog-line', 'fog-deep'],
  ])('keeps the %s mark on %s at 3:1 or better', (mark, ground) => {
    expect(contrast(mark, ground)).toBeGreaterThanOrEqual(3);
  });
});

it.each(['style.css', 'ui/dungeon.css', 'ui/featPicker.css', 'ui/mainMenu.css', 'ui/runFlow.css', 'ui/runItems.css', 'map/style.css', 'telemetry/preferences.css'])(
  'takes every font in %s from the shared type tokens', path => {
    const declared = [...read(path).matchAll(/font(?:-family)?:([^;}]+)/g)].map(match => match[1]);
    expect(declared.filter(value => /serif|system-ui|Georgia|Arial/i.test(value))).toEqual([]);
  });
