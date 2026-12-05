import { dungeonContent } from '../content/dungeon';
import { dungeonEncountersRemaining } from '../domain/runStats';
import { activeDungeonSlot, currentFloor, type DungeonState } from '../domain/dungeon';
import { BIOMES } from '../map/biomes';
import type { DungeonSlot } from '../persistence/dungeonStorage';
import { dungeonTelemetryPhase } from '../telemetry/dungeon';
import { track, type FloorBand, type Properties } from '../telemetry/telemetry';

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
export type PickupMode = 'manual' | 'auto';
/** Bounded description of an encounter slot on the state's current floor. */
export function encounterContext(state: DungeonState, slot = activeDungeonSlot(state)): Properties {
  const descriptor = currentFloor(state).descriptor, kind = descriptor.encounters[slot]?.selection.kind;
  return { encounter_slot: slot as Properties['encounter_slot'], ...(kind ? { encounter_kind: kind } : {}),
    ...(BIOMES.some(biome => biome.version === descriptor.biome) ? { dungeon_biome: BIOMES.find(biome => biome.version === descriptor.biome)!.id } : {}) };
}
const encounterKey = (state: DungeonState, slot = activeDungeonSlot(state)) => `${state.id}:${state.depth}:${slot}`;
/** A restored active battle opened without a fresh entry in this document. */
export function trackDungeonEncounterResumed(state: DungeonState, ranked: boolean) {
  track('dungeon_encounter_resumed', { route: 'dungeon', phase: 'battle', floor_band: floorBand(state.depth), mode: mode(ranked), ...encounterContext(state) });
}
export { encounterKey as dungeonEncounterKey };

/**
 * Progression between two accepted states of the same run. Call only after the
 * candidate state was published (saved when the run saves progress); `pickup`
 * says whether a spatial publication was a manual step or an automatic collection.
 */
export function trackDungeonProgress(previous: DungeonState, next: DungeonState, ranked: boolean, pickup: PickupMode = 'manual') {
  if (previous.id !== next.id) return;
  const base = { route: 'dungeon', mode: mode(ranked) } as const;
  // Only the floor the party was on can change: a won encounter or the departure floor of travel.
  const index = previous.depth - 1, before = previous.floors[index], after = next.floors[index];
  if (previous.phase === 'ready' && next.phase === 'battle')
    track('dungeon_encounter_started', { ...base, phase: 'battle', floor_band: floorBand(next.depth), ...encounterContext(next) },
      `${encounterKey(next)}:started`);
  if (previous.phase === 'battle' && next.phase !== 'battle') {
    const slot = activeDungeonSlot(previous);
    track('dungeon_encounter_outcome', { ...base, phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(previous.depth),
      outcome: next.phase === 'defeat' ? 'defeat' : 'victory', ...encounterContext(previous, slot) }, `${encounterKey(previous, slot)}:outcome`);
  }
  if (before && after) {
    const known = new Map((before.loot ?? []).map(loot => [loot.id, loot]));
    for (const loot of after.loot ?? []) {
      const itemKind = dungeonContent.items[loot.itemId]?.kind;
      const item = itemKind === 'consumable' || itemKind === 'equipment' ? { item_kind: itemKind } : {};
      const earlier = known.get(loot.id);
      if (!earlier) track('dungeon_loot_dropped', { ...base, phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(index + 1),
        encounter_slot: loot.slot as Properties['encounter_slot'], ...item }, `${loot.id}:dropped`);
      else if (earlier.remaining > 0 && loot.remaining === 0) track('dungeon_loot_collected', { ...base, phase: dungeonTelemetryPhase(next.phase),
        floor_band: floorBand(index + 1), pickup_mode: next.depth !== previous.depth ? 'stairs' : pickup, ...item }, `${loot.id}:collected`);
    }
    if (dungeonEncountersRemaining(before) > 0 && dungeonEncountersRemaining(after) <= 0)
      track('dungeon_floor_cleared', { ...base, phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(index + 1) },
        `${next.id}:cleared:${index + 1}`);
  }
  if (next.depth === previous.depth) return;
  const entered = { ...base, phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(next.depth),
    direction: next.depth > previous.depth ? 'descend' : 'ascend' } as const;
  // Each published trip is one call, so revisits need no key and never fill the bounded ledger.
  // A first arrival counts once per run and floor; after a backup rollback re-creates the floor,
  // the repeated arrival is still sent, as a revisit.
  if (next.depth > previous.floors.length)
    track('dungeon_floor_entered', { ...entered, first_visit: true }, `${next.id}:arrived:${next.depth}`, { ...entered, first_visit: false });
  else track('dungeon_floor_entered', { ...entered, first_visit: false });
}
