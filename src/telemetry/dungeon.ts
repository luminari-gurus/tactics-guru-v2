import { reportFailure, setTelemetryContext, telemetryContext, type Context, type Failure, type SaveIssue } from './telemetry';

/** Map free-form storage refusal reasons to a fixed value; raw text never leaves the browser. */
export function classifySaveIssue(reason: unknown): SaveIssue {
  switch (reason) {
    case 'changed': return 'conflict';
    case 'uncertainWrite': return 'uncertain';
    case 'unavailable': case 'security': return 'unavailable';
    case 'quota': return 'quota';
    case 'recoveryRequired': return 'recovery_required';
    default: return typeof reason === 'string' && /^this dungeon has (?:already )?ended/.test(reason) ? 'ended' : 'other';
  }
}
type DungeonPhase = 'ready' | 'battle' | 'reward' | 'defeat';
export function dungeonTelemetryPhase(phase: DungeonPhase): NonNullable<Context['phase']> {
  return phase === 'ready' ? 'exploration' : phase;
}
/**
 * Publish the dungeon phase as shared context. A live battle owns the context with its
 * sub-phases (`player`, `enemy`, `presenting`); once it ends or is disposed, the dungeon
 * phase is restored so later runtime errors are not tagged with a stale battle phase.
 */
export function syncDungeonTelemetryPhase(phase: DungeonPhase, battleLive = false) {
  if (battleLive) return;
  const next = dungeonTelemetryPhase(phase);
  if (telemetryContext().phase !== next) setTelemetryContext({ phase: next });
}
export function reportDungeonFailure(failure: Failure, phase: DungeonPhase, issue?: SaveIssue) {
  reportFailure(failure, { route: 'dungeon', phase: dungeonTelemetryPhase(phase), ...(issue ? { save_issue: issue } : {}) });
}
