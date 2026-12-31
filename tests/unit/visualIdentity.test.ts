import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { healthColor } from '../../src/phaser/healthBar';
import { paint } from '../../src/phaser/skySignals';
import { generatedBattlefieldSources } from '../../src/content/battlefieldTypes';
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
  expect(landscapeFor('map:woodland_crossing')).toBe('forest');
  expect(landscapeFor('map:ruined_approach')).toBe('shattered-citadel');
  expect(landscapeFor('map:qbert_pyramid')).toBeUndefined();
  for (const source of Object.values(generatedBattlefieldSources))
    expect(landscapeFor('map:forest_ruins', source)).toBe(source.biome);
});

it('breaks the shower into an updraft and a long quiet sunlit interval', () => {
  expect(showerLight(0)).toEqual({rain:1,sun:0,gust:0});
  expect(showerLight(9).gust).toBe(1);
  expect(showerLight(10).sun).toBeGreaterThan(0);
  expect(showerLight(18)).toEqual({rain:0,sun:1,gust:0});
  expect(showerLight(36)).toEqual(showerLight(0));
});

describe('The Sky Below palette', () => {
  it.each(['shadow','cloth','raised'])('keeps text readable on %s', ground => {
    for (const text of ['oyster','silver','ash','clay','lichen'])
      expect(contrast(text,ground), text).toBeGreaterThanOrEqual(4.5);
    expect(contrast('rule',ground)).toBeGreaterThanOrEqual(3);
  });
  it('keeps the HUD and projected pigments in agreement', () => {
    for (const [key,value] of Object.entries(paint))
      expect(tokens[key === 'ink' ? 'shadow' : key]).toBe('#' + value.toString(16));
    expect(contrast('oyster','oxide')).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps text on the translucent desktop card readable over any board colour', () => {
    const [, r, g, b, alpha] = read('style.css').match(/--card-glass:rgb\((\d+) (\d+) (\d+) \/ (\.\d+)\)/)!.map(Number);
    const overWhite = '#' + [r, g, b].map(channel => Math.round(channel * alpha + 255 * (1 - alpha)).toString(16).padStart(2, '0')).join('');
    expect((luminance(tokens.oyster) + 0.05) / (luminance(overWhite) + 0.05)).toBeGreaterThanOrEqual(4.5);
  });

});

it.each(['style.css', 'ui/dungeon.css', 'ui/featPicker.css', 'ui/mainMenu.css', 'ui/runFlow.css', 'ui/runItems.css', 'map/style.css', 'telemetry/preferences.css'])(
  'takes every font in %s from the shared type tokens', path => {
    const declared = [...read(path).matchAll(/font(?:-family)?:([^;}]+)/g)].map(match => match[1]);
    expect(declared.filter(value => /serif|system-ui|Georgia|Arial/i.test(value))).toEqual([]);
  });
