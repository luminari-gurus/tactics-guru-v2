import { dungeonContent } from '../content/dungeon';
import { dungeonEncountersRemaining } from '../domain/runStats';
import { activeDungeonSlot, currentFloor, type DungeonState } from '../domain/dungeon';
import { BIOMES } from '../map/biomes';
import type { BattleState } from '../domain/types';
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
  const biome = BIOMES.find(entry => entry.version === descriptor.biome);
  return { encounter_slot: slot as Properties['encounter_slot'], ...(kind ? { encounter_kind: kind } : {}), ...(biome ? { dungeon_biome: biome.id } : {}) };
}
const encounterKey = (state: DungeonState, slot = activeDungeonSlot(state)) => `${state.id}:${state.depth}:${slot}`;
/**
 * The end of a run: an accepted party defeat, an accepted End Run, or a run an accepted
 * replacement discarded. There is no terminal dungeon victory; clearing floors, closing
 * the tab or returning to the menu never ends a run. A run ends at most once per tab:
 * every ending shares the run's ledger key, so a defeat whose save failed, or a local-only
 * End Run with no durable receipt, is not reported again as `replaced`. `rankedRun` is
 * whether the run was an unfinished ranked attempt when it ended, for every ending.
 */
export function trackDungeonEnded(state: DungeonState, rankedRun: boolean, ending: NonNullable<Properties['ending']>) {
  track('dungeon_ended', { route: 'dungeon', phase: dungeonTelemetryPhase(state.phase), floor_band: floorBand(state.depth), mode: mode(rankedRun), ending },
    `${state.id}:ended`);
}
/** A restored active battle opened without a fresh entry in this document. */
export function trackDungeonEncounterResumed(state: DungeonState, ranked: boolean) {
  track('dungeon_encounter_resumed', { route: 'dungeon', phase: 'battle', floor_band: floorBand(state.depth), mode: mode(ranked), ...encounterContext(state) });
}
export { encounterKey as dungeonEncounterKey };

/**
 * A decided battle's identity. Encounter seeds are deterministic, so a re-fight after a
 * backup rollback shares the slot; its final RNG, command count and hit points tell it
 * apart, while replaying the same decided battle (after a failed save) repeats them.
 */
const fightKey = (battle: BattleState) => `${battle.commandCount}:${JSON.stringify(battle.rng)}:${battle.units.map(unit => unit.hp).join(',')}`;

/**
 * Progression between two accepted states of the same run. Call only after the
 * candidate state was published (saved when the run saves progress); `pickup`
 * says whether a spatial publication was a manual step or an automatic collection,
 * and `battle` is the decided battle when the transition accepts an outcome;
 * `rankedRun` tells a defeat ending whether the run was an unfinished ranked attempt.
 * Returns the encounter key when the transition freshly entered a battle.
 */
export function trackDungeonProgress(previous: DungeonState, next: DungeonState, ranked: boolean, pickup: PickupMode = 'manual', battle?: BattleState,
  rankedRun: () => boolean = () => ranked): string | null {
  if (previous.id !== next.id) return null;
  const base = { route: 'dungeon', mode: mode(ranked) } as const;
  // Only the floor the party was on can change: a won encounter or the departure floor of travel.
  const index = previous.depth - 1, before = previous.floors[index], after = next.floors[index];
  // A fresh entry is a single publication, so it needs no key; a re-fight is a new start.
  const started = previous.phase === 'ready' && next.phase === 'battle' ? encounterKey(next) : null;
  if (started) track('dungeon_encounter_started', { ...base, phase: 'battle', floor_band: floorBand(next.depth), ...encounterContext(next) });
  // Outcomes and drops can be replayed when a decided battle resumes after a failed save, so they are keyed per fight.
  const fight = battle ? fightKey(battle) : '';
  if (previous.phase === 'battle' && next.phase !== 'battle') {
    const slot = activeDungeonSlot(previous);
    track('dungeon_encounter_outcome', { ...base, phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(previous.depth),
      outcome: next.phase === 'defeat' ? 'defeat' : 'victory', ...encounterContext(previous, slot) }, `${encounterKey(previous, slot)}:outcome:${fight}`);
    if (next.phase === 'defeat') trackDungeonEnded(next, rankedRun(), 'defeat');
  }
  if (before && after) {
    const known = new Map((before.loot ?? []).map(loot => [loot.id, loot]));
    for (const loot of after.loot ?? []) {
      const itemKind = dungeonContent.items[loot.itemId]?.kind;
      const item = itemKind === 'consumable' || itemKind === 'equipment' ? { item_kind: itemKind } : {};
      const earlier = known.get(loot.id);
      if (!earlier) track('dungeon_loot_dropped', { ...base, phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(index + 1),
        encounter_slot: loot.slot as Properties['encounter_slot'], ...item }, `${loot.id}:dropped:${fight}`);
      // Each collection is one publication, so it needs no key; collecting re-created loot after a rollback counts again.
      else if (earlier.remaining > 0 && loot.remaining === 0) track('dungeon_loot_collected', { ...base, phase: dungeonTelemetryPhase(next.phase),
        floor_band: floorBand(index + 1), pickup_mode: next.depth !== previous.depth ? 'stairs' : pickup, ...item });
    }
    if (dungeonEncountersRemaining(before) > 0 && dungeonEncountersRemaining(after) <= 0)
      track('dungeon_floor_cleared', { ...base, phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(index + 1) },
        `${next.id}:cleared:${index + 1}`);
  }
  if (next.depth === previous.depth) return started;
  const entered = { ...base, phase: dungeonTelemetryPhase(next.phase), floor_band: floorBand(next.depth),
    direction: next.depth > previous.depth ? 'descend' : 'ascend' } as const;
  // Each published trip is one call, so revisits need no key and never fill the bounded ledger.
  // A first arrival counts once per run and floor; after a backup rollback re-creates the floor,
  // the repeated arrival is still sent, as a revisit.
  if (next.depth > previous.floors.length)
    track('dungeon_floor_entered', { ...entered, first_visit: true }, `${next.id}:arrived:${next.depth}`, { ...entered, first_visit: false });
  else track('dungeon_floor_entered', { ...entered, first_visit: false });
  return started;
}
