import { afterEach, expect, it, vi } from 'vitest';
import { stat } from 'node:fs/promises';
import { audioEnabled, setAudioEnabled } from '../../src/ui/audioPreferences';
import { floorMusic } from '../../src/ui/dungeonMusic';

afterEach(() => vi.unstubAllGlobals());

it('only explicit opt-in enables each channel, and failed writes retain tab control', () => {
  const store = () => {
    const values = new Map<string,string>();
    return {getItem: (key:string) => values.get(key), setItem: (key:string,value:string) => values.set(key,value),
      removeItem: (key:string) => values.delete(key)};
  };
  const local = store();
  vi.stubGlobal('localStorage',local);
  vi.stubGlobal('sessionStorage',store());
  local.setItem('tactics-guru:audio:music','true');
  expect(audioEnabled('music')).toBe(false);
  expect(audioEnabled('sfx')).toBe(false);
  expect(setAudioEnabled('music',true)).toBe('');
  expect(audioEnabled('music')).toBe(true);
  expect(audioEnabled('sfx')).toBe(false);
  vi.stubGlobal('localStorage',{...local, setItem: () => { throw Error('quota'); }});
  expect(setAudioEnabled('music',false)).toMatch(/tab/);
  expect(audioEnabled('music')).toBe(false);
  vi.stubGlobal('localStorage',local);
  expect(setAudioEnabled('music',true)).toBe('');
  expect(audioEnabled('music')).toBe(true);
  vi.stubGlobal('sessionStorage',undefined);
  vi.stubGlobal('localStorage',undefined);
  expect(setAudioEnabled('music',false)).toMatch(/only on this page/);
  expect(audioEnabled('music')).toBe(false);
});

it('alternates two compact exploration loops without drawing gameplay entropy', async () => {
  const first = floorMusic(0xffffffff,1);
  const second = floorMusic(0xffffffff,2);
  expect(first).not.toBe(second);
  expect(floorMusic(0xffffffff,1)).toBe(first);
  expect(floorMusic(0,1)).toBe(second);
  for (const name of [first,second]) {
    const bytes = (await stat('public/audio/music/' + name + '.mp3')).size;
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(32 * 1024);
  }
});
