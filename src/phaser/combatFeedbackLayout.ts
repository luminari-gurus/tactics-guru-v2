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
