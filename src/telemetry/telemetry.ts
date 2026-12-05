import type { GeneratedBattlefieldSource } from '../content/battlefieldTypes';
/** Application-only telemetry. No domain imports, save payloads, or gameplay RNG. */
export const events = ['app_entered', 'battle_started', 'battle_continued', 'battle_outcome', 'run_started',
  'run_continued', 'encounter_started', 'encounter_outcome', 'reward_chosen', 'run_outcome', 'save_recovery_failed', 'battlefield_generation_measured'] as const;
export type TelemetryEvent = typeof events[number];
export const rewardChoices = ['healing_draught', 'warding_charm', 'aiming_charm', 'revive_kit'] as const;
export type Failure = 'application_load' | 'scene_load' | 'battle_resolution' | 'encounter_start' | 'run_boundary' | 'save_read' | 'save_write' | 'save_remove' | 'save_reset' | 'runtime_error' | 'unhandled_rejection' | 'verification';
export const saveIssues = ['conflict', 'exclusive_access', 'unavailable', 'quota', 'uncertain', 'recovery_required', 'incompatible', 'ended', 'other'] as const;
export type SaveIssue = typeof saveIssues[number];
export interface Context { visibility?: 'visible' | 'hidden'; route?: 'battle' | 'run' | 'map' | 'dungeon'; phase?: 'entry' | 'player' | 'enemy' | 'presenting' | 'ended' | 'error' | 'disposed' | 'battle' | 'reward' | 'victory' | 'defeat' | 'exploration'; encounter?: number; save_issue?: SaveIssue }
export interface Properties extends Context { outcome?: 'victory' | 'defeat'; choice?: typeof rewardChoices[number]; operation?: 'read' | 'write' | 'remove' | 'reset';
  generation_duration_ms?: number; generation_attempts?: number;
  generation_status?: 'generated' | 'fallback' | 'failed'; generation_context?: 'entry' | 'resume';
  biome?: GeneratedBattlefieldSource['biome']; generator_version?: GeneratedBattlefieldSource['generatorVersion'];
  profile_version?: GeneratedBattlefieldSource['profileVersion'];
}
export interface Sink { event(name: TelemetryEvent, properties: Properties, boundary?: string): void; error(error: unknown, failure: Failure, context: Context): void }
let sink: Sink | undefined;
let context: Context = {};
export function setTelemetryContext(value: Context) { context = { ...context, ...value }; }
export function telemetryContext(): Context { return { ...context }; }
export function bindTelemetry(value?: Sink) { sink = value; }
export function track(name: TelemetryEvent, properties: Properties = {}, boundary?: string) {
  try { sink?.event(name, properties, boundary); } catch { /* Telemetry never owns gameplay. */ }
}
export function reportFailure(failure: Failure, context: Context = {}, error?: unknown) {
  try { sink?.error(error, failure, context); } catch { /* Do not report a reporting failure. */ }
}
