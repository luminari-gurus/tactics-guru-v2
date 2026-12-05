import { reportFailure, setTelemetryContext, type Context, type Failure, type SaveIssue } from './telemetry';

/** Map free-form storage refusal reasons to a fixed value; raw text never leaves the browser. */
export function classifySaveIssue(reason: unknown): SaveIssue {
  switch (reason) {
    case 'changed': return 'conflict';
    case 'uncertainWrite': return 'uncertain';
    case 'unavailable': case 'security': return 'unavailable';
    case 'quota': return 'quota';
    case 'recoveryRequired': return 'recovery_required';
    default: return typeof reason === 'string' && reason.startsWith('this dungeon has ended') ? 'ended' : 'other';
  }
}
type DungeonPhase = 'ready' | 'battle' | 'reward' | 'defeat';
export function dungeonTelemetryPhase(phase: DungeonPhase): NonNullable<Context['phase']> {
  return phase === 'ready' ? 'exploration' : phase;
}
let reportedPhase: DungeonPhase | undefined;
/** Update shared context only when the dungeon phase changes, so battle sub-phases are kept. */
export function syncDungeonTelemetryPhase(phase: DungeonPhase) {
  if (phase === reportedPhase) return;
  reportedPhase = phase;
  setTelemetryContext({ phase: dungeonTelemetryPhase(phase) });
}
export function reportDungeonFailure(failure: Failure, phase: DungeonPhase, issue?: SaveIssue) {
  reportFailure(failure, { route: 'dungeon', phase: dungeonTelemetryPhase(phase), ...(issue ? { save_issue: issue } : {}) });
}
