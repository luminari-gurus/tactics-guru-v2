export function framePercentile(intervals: readonly number[], quantile: number) {
  const sorted = [...intervals].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * quantile) - 1];
}

export function explorationIdleTiming(intervals: readonly number[], wholeMillisecondTimestamps: boolean) {
  const idleFrameP50 = framePercentile(intervals, 0.5);
  let idleCadenceMs: number | null = null;
  if (wholeMillisecondTimestamps) {
    // Multiple intervals reduce rounding error. Separate windows keep one delay from skewing the median.
    const windowCount = 3;
    const cadence = Array.from({ length: windowCount }, (_, index) => {
      const start = Math.floor(index * intervals.length / windowCount);
      const end = Math.floor((index + 1) * intervals.length / windowCount);
      const elapsed = intervals.slice(start, end).reduce((sum, interval) => sum + interval, 0);
      return elapsed / (end - start);
    });
    idleCadenceMs = framePercentile(cadence, 0.5);
  }
  return { idleFrameP50, idleCadenceMs, idleP50: idleCadenceMs ?? idleFrameP50 };
}
