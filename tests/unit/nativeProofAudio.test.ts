import type Phaser from 'phaser';
import { afterEach, expect, it, vi } from 'vitest';
import { AUDIO_LOAD_TIMEOUT_MS, UNLOCK_TONE_KEY, UNLOCK_TONE_PROBE_KEY } from '../../src/diagnostics/proofAssets';
import { loadNativeProofAudio } from '../../src/phaser/ProofAudio';

vi.mock('phaser', () => ({ default: {} }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function fixture(ogg = true) {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  const tags: Tag[] = [];
  class Tag {
    dataset = {};
    src = '';
    oncanplaythrough: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() { tags.push(this); }
    load() {}
    pause() {}
    removeAttribute() { this.src = ''; }
  }
  vi.stubGlobal('Audio', Tag);
  const cache = new Map<string, Tag[]>();
  const errors = new Set<string>();
  const ready = vi.fn();
  const scene = {
    game: { device: { audio: { mp3: true, ogg } } },
    cache: { audio: { add: cache.set.bind(cache), remove: cache.delete.bind(cache) } },
  } as unknown as Phaser.Scene;
  const release = loadNativeProofAudio(scene, errors, ready);
  return { tags, cache, errors, ready, release };
}

it('only caches playable formats and keeps the MP3 when the optional probe fails', () => {
  const { tags, cache, errors, ready, release } = fixture();
  expect(cache.size).toBe(0);
  tags[0].oncanplaythrough!();
  expect(ready).not.toHaveBeenCalled();
  tags[1].onerror!();
  expect(ready).toHaveBeenCalledTimes(1);
  expect(cache.get(UNLOCK_TONE_KEY)).toEqual([tags[0]]);
  expect([...errors]).toEqual([UNLOCK_TONE_PROBE_KEY]);
  release();
  expect(cache.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['timeout', 'shutdown'])('ignores a late load after %s without retrying an unsupported codec', mode => {
  const { tags, cache, errors, ready, release } = fixture(false);
  expect(tags).toHaveLength(1);
  const late = tags[0].oncanplaythrough!;
  if (mode === 'timeout') vi.advanceTimersByTime(AUDIO_LOAD_TIMEOUT_MS);
  else release();
  late();
  expect(ready).toHaveBeenCalledTimes(mode === 'timeout' ? 1 : 0);
  expect(errors.has(UNLOCK_TONE_KEY)).toBe(mode === 'timeout');
  expect(tags[0].src).toBe('');
  expect(cache.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  release();
});
