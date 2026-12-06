export function framePercentile(intervals: readonly number[], quantile: number) {
  const sorted = [...intervals].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * quantile) - 1];
}

export function explorationIdleTiming(intervals: readonly number[], wholeMillisecondTimestamps: boolean) {
  const idleFrameP50 = framePercentile(intervals, 0.5);
  // Over the full window, timestamp rounding affects only the two endpoints.
  const idleCadenceMs = wholeMillisecondTimestamps
    ? intervals.reduce((elapsed, interval) => elapsed + interval, 0) / intervals.length
    : null;
  return { idleFrameP50, idleCadenceMs, idleP50: idleCadenceMs ?? idleFrameP50 };
}
