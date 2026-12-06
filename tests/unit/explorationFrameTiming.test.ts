import { expect, it } from 'vitest';
import { explorationIdleTiming } from '../helpers/explorationFrameTiming';

it.each([1000 / 60, 16.8])('recovers a %f ms cadence from whole-millisecond timestamps', interval => {
  const roundedIntervals = Array.from({ length: 30 }, (_, i) =>
    Math.round((i + 1) * interval) - Math.round(i * interval));
  const timing = explorationIdleTiming(roundedIntervals, true);
  expect(timing.idleFrameP50).toBe(17);
  expect(timing.idleCadenceMs).toBeCloseTo(interval, 6);
  expect(timing.idleP50 <= 16.7).toBe(interval <= 16.7);
});

it('gates the raw median when timestamps have fractional precision', () => {
  const intervals = Array.from({ length: 10 }, () => [18.1, 18.2, 13.7]).flat();
  expect(explorationIdleTiming(intervals, false)).toEqual({
    idleFrameP50: 18.1,
    idleCadenceMs: null,
    idleP50: 18.1,
  });
});
