import type { CombatFeedback } from './abilityPresentation';

/** One label per unit and presentation lane, keeping the accepted message order. */
export function groupCombatFeedback(feedback: readonly CombatFeedback[]): CombatFeedback[] {
  const groups = new Map<string, CombatFeedback>();
  for (const item of feedback) {
    const key = `${item.unitId}:${item.kind}`;
    const previous = groups.get(key);
    groups.set(key, previous ? { ...previous, text: `${previous.text}\n${item.text}` } : item);
  }
  return [...groups.values()];
}

/** Keep defeat above the entire result label, even when that label wraps to multiple lines. */
export function feedbackLabelY(
  anchorY: number, resultOffset: number, kind: CombatFeedback['kind'],
  height: number, viewScale: number, resultHeight = height,
): number {
  return kind === 'guard' ? anchorY + height / 2 + 6 / viewScale
    : anchorY + resultOffset - height / 2 - (kind === 'defeat' ? resultHeight + 3 / viewScale : 0);
}

type FeedbackIdentity = {
  readonly unitId: number; readonly unitName: string; readonly kind: CombatFeedback['kind']; readonly message: string;
};

/** Name each displaced unit once, on the visually first lane in its stack. */
export function displacedFeedbackTexts(labels: readonly FeedbackIdentity[], compact: boolean): string[] {
  const order = { defeat: 0, result: 1, guard: 2 } as const;
  const primary = new Map<number, number>();
  for (const [index, label] of labels.entries()) {
    const previous = primary.get(label.unitId);
    if (previous===undefined || order[label.kind]<order[labels[previous].kind]) primary.set(label.unitId,index);
  }
  return labels.map(({unitId,unitName,message},index)=>{
    if (primary.get(unitId)!==index) return message;
    const shortName=unitName.split(' ').at(-1);
    return compact ? `${message} · ${shortName} #${unitId}` : `${unitName} #${unitId}\n${message}`;
  });
}

type FeedbackStack = { left: number; right: number; top: number; bottom: number };

/** Partition ordered, intact stacks to fit a short clip without shrinking text. */
export function fitFeedbackColumns<T extends FeedbackStack>(
  stacks: readonly T[], clipWidth: number, clipHeight: number, gap: number,
): { stacks: readonly T[]; width: number; height: number }[] | null {
  // Among ordered partitions that fit the height, pick the narrowest. A
  // greedy first break could need more width on mixed save/absorption text.
  const minWidth: number[] = [0];
  const splits: { start: number; width: number; height: number }[] = [];
  for (let end = 1; end <= stacks.length; end++) {
    minWidth[end] = Infinity;
    let width = 0, height = 0;
    for (let start = end - 1; start >= 0; start--) {
      const stack = stacks[start];
      width = Math.max(width, stack.right - stack.left);
      height += stack.bottom - stack.top + (start === end - 1 ? 0 : gap);
      if (height > clipHeight) break;
      const total = minWidth[start] + (start === 0 ? 0 : gap) + width;
      if (total < minWidth[end]) {
        minWidth[end] = total;
        splits[end] = { start, width, height };
      }
    }
  }
  if (minWidth[stacks.length] > clipWidth) return null;
  const columns = [];
  for (let end = stacks.length; end > 0;) {
    const { start, width, height } = splits[end];
    columns.push({ stacks: stacks.slice(start,end), width, height });
    end = start;
  }
  return columns.reverse();
}
