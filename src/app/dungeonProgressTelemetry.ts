import { dungeonEncountersRemaining } from '../domain/runStats';
import type { DungeonState } from '../domain/dungeon';
import type { DungeonSlot } from '../persistence/dungeonStorage';
import { dungeonTelemetryPhase } from '../telemetry/dungeon';
import { track, type FloorBand } from '../telemetry/telemetry';

/**
 * Dungeon progression analytics derived from accepted session transitions (#422).
 * Raw run IDs, depths and revisions only form local deduplication keys; the
 * sanitizer sends bounded values such as `floor_band`, never the keys themselves.
 */
export function floorBand(depth: number): FloorBand {
  if (depth <= 5) return String(Math.max(1, Math.trunc(depth))) as FloorBand;
  return depth <= 10 ? '6-10' : depth <= 20 ? '11-20' : depth <= 50 ? '21-50' : '51+';
}
const mode = (ranked: boolean) => ranked ? 'ranked' as const : 'local' as const;

/** An accepted fresh run: a successful replacement or explicit unsaved play. */
export function trackDungeonStarted(state: DungeonState, ranked: boolean, saved: boolean) {
  track('dungeon_started', { route: 'dungeon', phase: dungeonTelemetryPhase(state.phase), floor_band: floorBand(state.depth),
    mode: mode(ranked), persistence: saved ? 'saved' : 'unsaved' }, state.id);
}

/** An accepted Continue. Each Continue is an intentional action, so it is not deduplicated. */
export function trackDungeonContinued(state: DungeonState, slot: DungeonSlot, ranked: boolean) {
  track('dungeon_continued', { route: 'dungeon', phase: dungeonTelemetryPhase(state.phase), floor_band: floorBand(state.depth),
    slot, mode: mode(ranked) });
}

/**
 * Floor progression between two accepted states of the same run. Call only after
 * the candidate state was published (saved when the run saves progress).
 */
export function trackDungeonProgress(previous: DungeonState, next: DungeonState, ranked: boolean) {
  if (previous.id !== next.id) return;
  // A floor's descent unlocks once its last required encounter is won.
  for (const [index, floor] of next.floors.entries()) {
    const before = previous.floors[index];
    if (before && dungeonEncountersRemaining(before) > 0 && dungeonEncountersRemaining(floor) <= 0)
      track('dungeon_floor_cleared', { route: 'dungeon', phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(index + 1), mode: mode(ranked) },
        `${next.id}:cleared:${index + 1}`);
  }
  if (next.depth === previous.depth) return;
  const firstVisit = next.depth > previous.floors.length;
  // First arrival counts once per run and floor; revisits are keyed by the accepted revision
  // so a replayed callback cannot count the same travel twice.
  track('dungeon_floor_entered', { route: 'dungeon', phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(next.depth),
    direction: next.depth > previous.depth ? 'descend' : 'ascend', first_visit: firstVisit, mode: mode(ranked) },
    firstVisit ? `${next.id}:arrived:${next.depth}` : `${next.id}:travel:${next.revision}`);
}
