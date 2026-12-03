import { expect, test, vi } from 'vitest';
import { createDungeonEngineLoad } from '../../src/app/dungeonEngineLoad';

test('warmup reuses a successful import for the first encounter start', async () => {
  const importer = vi.fn().mockResolvedValue('engine');
  const engine = createDungeonEngineLoad(importer);
  engine.warm();
  await expect(engine.start()).resolves.toBe('engine');
  expect(importer).toHaveBeenCalledTimes(1);
});

test('a failed warmup is handled and does not stick the next encounter start', async () => {
  const importer = vi.fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce('engine');
  const engine = createDungeonEngineLoad(importer);
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    engine.warm();
    await expect(engine.start()).resolves.toBe('engine');
    await Promise.resolve();
    expect(unhandled).toEqual([]);
    expect(importer).toHaveBeenCalledTimes(2);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('start retries a failed import once after clearing the cached rejection', async () => {
  const importer = vi.fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce('engine');
  const engine = createDungeonEngineLoad(importer);
  await expect(engine.start()).resolves.toBe('engine');
  expect(importer).toHaveBeenCalledTimes(2);
});

test('a second start failure stays failed after one retry', async () => {
  const importer = vi.fn().mockRejectedValue(new Error('offline'));
  const engine = createDungeonEngineLoad(importer);
  await expect(engine.start()).rejects.toThrow('offline');
  expect(importer).toHaveBeenCalledTimes(2);
  await expect(engine.start()).rejects.toThrow('offline');
  expect(importer).toHaveBeenCalledTimes(4);
});

test('a stalled warmup reaches the encounter deadline without duplicating the import', async () => {
  vi.useFakeTimers();
  try {
    const importer = vi.fn(() => new Promise<string>(() => {}));
    const engine = createDungeonEngineLoad(importer, 100);
    engine.warm();
    const first = engine.start();
    const second = engine.start();
    const secondFailure = expect(second).rejects.toThrow('timed out');
    const failure = expect(first).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(100);
    await failure;
    await secondFailure;
    expect(importer).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

test('a replacement encounter gets a full deadline while sharing the old import', async () => {
  vi.useFakeTimers();
  try {
    let release!: (value: string) => void;
    const importer = vi.fn(() => new Promise<string>(resolve => { release = resolve; }));
    const engine = createDungeonEngineLoad(importer, 100);
    const first = engine.start();
    const expired = expect(first).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(90);
    const replacement = engine.start();
    await vi.advanceTimersByTimeAsync(10);
    await expired;
    await vi.advanceTimersByTimeAsync(80);
    release('engine');
    await expect(replacement).resolves.toBe('engine');
    expect(importer).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
