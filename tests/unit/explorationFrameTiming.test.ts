import { expect, it } from 'vitest';
import { explorationIdleTiming, framePercentile } from '../helpers/explorationFrameTiming';

it.each([1000 / 60, 16.8])('recovers a %f ms cadence from whole-millisecond timestamps', interval => {
  const roundedIntervals = Array.from({ length: 30 }, (_, i) =>
    Math.round((i + 1) * interval) - Math.round(i * interval));
  const timing = explorationIdleTiming(roundedIntervals, true);
  expect(timing.idleFrameP50).toBe(17);
  expect(timing.idleCadenceMs).toBeCloseTo(interval, 1);
  expect(timing.idleP50 <= 16.7).toBe(interval <= 16.7);
});

it.each([5, 15, 25])('tolerates one 3 ms delay at frame %i in otherwise steady 60 Hz timing', delayedFrame => {
  const timestamps = Array.from({ length: 31 }, (_, frame) =>
    Math.round(frame * 1000 / 60 + (frame >= delayedFrame ? 3 : 0)));
  const intervals = timestamps.slice(1).map((timestamp, index) => timestamp - timestamps[index]);
  expect(framePercentile(intervals, 0.95)).toBe(17);
  expect(explorationIdleTiming(intervals, true).idleP50).toBeLessThanOrEqual(16.7);
});

it('gates the raw median when timestamps have fractional precision', () => {
  const intervals = Array.from({ length: 10 }, () => [18.1, 18.2, 13.7]).flat();
  expect(explorationIdleTiming(intervals, false)).toEqual({
    idleFrameP50: 18.1,
    idleCadenceMs: null,
    idleP50: 18.1,
  });
});
