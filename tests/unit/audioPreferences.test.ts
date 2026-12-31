import { afterEach, expect, it, vi } from 'vitest';
import { readdir, stat } from 'node:fs/promises';
import { audioEnabled, setAudioEnabled } from '../../src/ui/audioPreferences';
import { floorMusic } from '../../src/ui/dungeonMusic';

afterEach(() => vi.unstubAllGlobals());

it('each channel is on until turned off, and failed writes retain tab control', () => {
  const store = () => {
    const values = new Map<string,string>();
    return {getItem: (key:string) => values.get(key), setItem: (key:string,value:string) => values.set(key,value),
      removeItem: (key:string) => values.delete(key)};
  };
  const local = store();
  vi.stubGlobal('localStorage',local);
  vi.stubGlobal('sessionStorage',store());
  expect(audioEnabled('music')).toBe(true);
  expect(audioEnabled('sfx')).toBe(true);
  expect(setAudioEnabled('sfx',false)).toBe('');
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
  expect(audioEnabled('music')).toBe(true);
  expect(setAudioEnabled('music',false)).toMatch(/only on this page/);
  expect(audioEnabled('music')).toBe(false);
});

it('alternates exactly two on-demand exploration loops without drawing gameplay entropy', async () => {
  const first = floorMusic(0xffffffff,1);
  const second = floorMusic(0xffffffff,2);
  expect(first).not.toBe(second);
  expect(floorMusic(0xffffffff,1)).toBe(first);
  expect(floorMusic(0,1)).toBe(second);
  const tracks = [first, second].map(name => name + '.mp3').sort();
  expect((await readdir('public/audio/music')).sort()).toEqual(tracks);
  for (const file of tracks) {
    const bytes = (await stat('public/audio/music/' + file)).size;
    expect(bytes).toBeGreaterThan(0);
    // One minute of stereo at 96 kb/s. Battle cues retain their separate 32 KiB cap.
    expect(bytes).toBeLessThanOrEqual(768 * 1024);
  }
});
