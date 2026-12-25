import type { SignatureKind } from './abilityPresentation';
import type { CombatPace } from '../ui/combatPacePreference';

export type CombatPresentation =
  | { readonly kind: 'move'; readonly steps: number; readonly hasFeedback: boolean }
  | { readonly kind: 'signature' | 'feedback' | 'turn'; readonly signatureKind?: SignatureKind; readonly hasFeedback: boolean };

export interface CombatPresentationTiming {
  readonly kind: CombatPresentation['kind'];
  readonly pace: CombatPace;
  readonly reducedMotion: boolean;
  /** Total time until the presentation completes, including any result hold. */
  readonly durationMs: number;
  readonly resultHoldMs?: number;
}

const signatureDurationMs = 560;

/** A presentation-only snapshot; callers sample preferences once per accepted action. */
export function combatPresentationTiming(
  presentation: CombatPresentation,
  pace: CombatPace,
  reducedMotion: boolean,
): CombatPresentationTiming {
  const scale = pace === 'fast' ? 0.5 : 1;
  if (presentation.kind === 'signature' && presentation.signatureKind === 'scorching_ray' && presentation.hasFeedback) {
    // The label appears 45% into the cast. Hold it past impact without slowing the beam.
    if (reducedMotion) return { kind: presentation.kind, pace, reducedMotion, durationMs: 1600 * scale };
    const resultHoldMs = 900 * scale;
    return { kind: presentation.kind, pace, reducedMotion, durationMs: signatureDurationMs * scale + resultHoldMs, resultHoldMs };
  }
  const duration = reducedMotion ? (presentation.hasFeedback ? 180 : 25)
    : presentation.kind === 'move' ? Math.max(1, presentation.steps) * 70
    : presentation.kind === 'signature' ? signatureDurationMs
    : presentation.kind === 'feedback' ? 180 : 25;
  return { kind: presentation.kind, pace, reducedMotion, durationMs: duration * scale };
}
