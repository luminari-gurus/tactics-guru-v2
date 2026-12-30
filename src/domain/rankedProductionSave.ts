import { dungeonContent } from '../content/dungeon';
import { freshClassFeatLedger, type ClassFeatLedger } from './classFeatProgression';
import { canonical, hashJson } from './contentIdentity';
import { settleDraughts } from './items';
import { settleLostDungeonEncounterWith, settleWonDungeonEncounterWith, currentFloor, planDungeonReadyStep, planDungeonStairArrival, preservesHealingLimits, readDungeonValue,
  type DungeonResult, type DungeonState, type ExplorationCommand } from './dungeon';
import { DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from './dungeonSaveEnvelope';
import { movableExploration } from './exploration';
import { rankedDungeonProductionFeats as dormant, type Pins, readRankedDungeonProductionFeats } from './rankedDungeonProductionFeats';
import { matchesFeatBuild } from './rankedProductionBuild';
import { productionEncounterVersion, productionRoster, projectProductionEncounter } from './rankedProductionEncounter';
import { dungeonProgressStats } from './runStats';
import { hasShape, isDenseArray, isPlainRecord } from './validation';

type Party = readonly ClassFeatLedger[];
const kind = 'tactics-guru:ranked-feat-world';
const format = 1;
const invalid = { ok: false, reason: 'invalidProjectedWorld' } as const;

// Each accepted command (including undo) advances both counters exactly once.
// Catalog identity uses the revision at contact, never the current revision.
export function productionBattle(state: DungeonState, party: Party, pins: Pins = dormant) {
  const revision = state.revision - (state.activeBattle?.commandCount ?? 0);
  return Number.isSafeInteger(revision) && revision > 0 && state.encounterEntry
    ? projectProductionEncounter(pins, { ...state, revision }, party) : null;
}

function readWorld(state: DungeonState, party: Party, pins: Pins = dormant): DungeonResult {
  // readDungeonValue enforces local floor limits. Capture must be able to
  // retire a run on the first over-limit step, which ranked replay rejects.
  if (state.encounterPolicy !== pins.encounterPolicy || !state.stats || state.phase === 'reward' ||
      state.materialLoot || state.gathering || state.victoryRecovery || state.gearRarity ||
      !isDenseArray(state.party, 3) || !isDenseArray(party, 3)) return invalid;
  const roster = productionRoster(state, party, pins);
  if (!roster || canonical(state.party) !== canonical(roster)) return invalid;
  const checked = readDungeonValue(state, dungeonContent.items, {
    party: roster,
    battle(entry) {
      const source = productionBattle(entry, party, pins);
      const snapshot = entry.activeBattle;
      if (!source || snapshot?.outcome !== 'ongoing' || !preservesHealingLimits(source.initial, snapshot) ||
          (!snapshot.commandCount && canonical(snapshot) !== canonical(source.initial))) return null;
      return { ...source, state: source.initial };
    },
  });
  if (!checked.ok || checked.state.floors.some(f => (f.loot?.length ?? 0) !== f.completed)) return invalid;
  return checked;
}

export function advanceProductionWorld(party: Party, pins: Pins = dormant) {
  return (state: DungeonState, patch: Partial<DungeonState>): DungeonResult => {
    if (state.revision === Number.MAX_SAFE_INTEGER) return invalid;
    return readWorld({ ...state, ...patch, revision: state.revision + 1 }, party, pins);
  };
}

export function stepProductionWorld(state: DungeonState, party: Party, input: number | ExplorationCommand, pins: Pins = dormant): DungeonResult {
  const { depth, revision } = state;
  const step = planDungeonReadyStep(state, typeof input === 'number'
    ? { id: state.id, depth, revision, destination: input } : input);
  if (!step.ok) return step;
  const advance = advanceProductionWorld(party, pins);
  if (step.kind === 'contact') {
    const floor = currentFloor(state), floors = [...state.floors];
    const exploration = movableExploration(floor.exploration, floor.descriptor.seed, floor.completed, state.phase);
    floors[depth - 1] = { ...floor, exploration: { ...exploration, active: step.entry.slot } };
    const entry = { ...state, floors, phase: 'battle' as const, encounterEntry: step.entry };
    const source = productionBattle({ ...entry, revision: revision + 1 }, party, pins);
    return source ? advance(entry, { activeBattle: source.initial, battlefield: source.battlefield }) : invalid;
  }
  const candidate = { ...state, ...step.patch };
  if (step.kind === 'walk') return advance(candidate, {});
  const arrival = planDungeonStairArrival(candidate, step.direction, revision);
  return arrival.ok ? advance(candidate, arrival.patch) : arrival;
}

function boundary(state: DungeonState) {
  if (state.phase !== 'battle') return state.phase;
  return state.activeBattle?.commandCount ? 'active' : 'contact';
}

// A reconstruction checkpoint, never evidence of earned XP or a ranked submission.
// Persist only hero rows and ledgers. Rebuild all grants and profiles on read.
function encodeChecked(state: DungeonState, party: Party, pins: Pins = dormant) {
  if (!matchesFeatBuild(pins)) return null;
  try {
    const checked = readWorld(state, party, pins);
    if (!checked.ok) return null;
    const world = checked.state;
    const { boundary: last, coverage, timeCoverage } = world.stats!;
    const wins = dungeonProgressStats(world).battlesWon;
    const commands = world.activeBattle?.commandCount ?? 0;
    const ordinal = commands > 0 || world.phase === 'defeat' ? wins : wins - 1;
    if (coverage !== 'whole-run' || timeCoverage !== 'whole-run' ||
        (ordinal < 0 ? last !== null : !last || last.battle !== ordinal || !last.command ||
          (commands && last.command !== commands))) return null;
    const rows = world.party.map(({ heroId, xp, hp }) => ({ heroId, xp, hp }));
    const body = { kind, format, pins, encounter: productionEncounterVersion, boundary: boundary(world),
      party, world: { ...world, party: rows } };
    const text = canonical({ ...body, digest: hashJson(body) });
    return utf8Bytes(text) <= DUNGEON_SAVE_MAX_BYTES ? { text, state: world } : null;
  } catch { return null; }
}

export function encodeProductionWorld(state: DungeonState, party: Party, pins: Pins = dormant): string | null {
  return encodeChecked(state, party, pins)?.text ?? null;
}

export function decodeProductionWorld(text: string, pins: Pins = dormant) {
  if (!matchesFeatBuild(pins) || typeof text !== 'string' || text.length > DUNGEON_SAVE_MAX_BYTES || utf8Bytes(text) > DUNGEON_SAVE_MAX_BYTES) return null;
  try {
    const data: unknown = JSON.parse(text);
    if (!hasShape(data, ['kind','format','pins','encounter','boundary','party','world','digest']) ||
        data.kind !== kind || data.format !== format || !readRankedDungeonProductionFeats(data.pins, pins) ||
        data.encounter !== productionEncounterVersion || !isDenseArray(data.party, 3) ||
        !isPlainRecord(data.world) || !isDenseArray(data.world.party, 3)) return null;
    const party = data.party as Party;
    const raw = data.world as unknown as DungeonState;
    const roster = productionRoster(raw, party, pins);
    if (!roster) return null;
    const state: DungeonState = { ...raw, party: roster };
    // Require the exact canonical writer output, including normalized world,
    // derived boundary and digest. No migration from published formats.
    const checked = encodeChecked(state, party, pins);
    if (checked?.text !== text) return null;
    return { state: checked.state, party, boundary: boundary(checked.state) };
  } catch { return null; }
}

/** Only the pinned world reader and fresh projection produce selected mechanics.
 * Extract decisions only. The codec rebuilds and compares every grant. */
export function productionLedgers(state: DungeonState): Party | null {
  const heroes = state.party;
  type ProjectedHero = NonNullable<ReturnType<typeof productionRoster>>[number];
  if (!heroes.every((hero): hero is ProjectedHero => 'selected' in hero && Array.isArray(hero.selected))) return null;
  return heroes.map(({ heroId, xp, selected }) => ({
    ...freshClassFeatLedger(heroId), xp, picks: selected.map(({ earnedTier, candidateId }) => ({ earnedTier, candidateId })),
  }));
}

type Encounter = NonNullable<ReturnType<typeof productionBattle>>;
export function acceptProductionBattle(state: DungeonState, battle: Encounter['initial'], source: Encounter, ledgers: Party, pins: Pins = dormant): DungeonResult {
  const checked = source.resume(battle);
  if (!checked || state.revision === Number.MAX_SAFE_INTEGER ||
      !preservesHealingLimits(state.activeBattle!, checked)) return invalid;
  if (checked.outcome === 'ongoing')
    return { ok: true, state: { ...state, revision: state.revision + 1, activeBattle: checked } };
  const ownership = settleDraughts(state.ownership, checked.draughts);
  if (!ownership) return invalid;
  if (checked.outcome === 'playerLoss')
    return settleLostDungeonEncounterWith(state, state.party.map(hero => ({ ...hero, hp: 0 })), ownership,
      advanceProductionWorld(ledgers, pins));
  const won = source.victory(checked);
  if (!won) return invalid;
  return settleWonDungeonEncounterWith(state, checked, won.heroes, ownership, advanceProductionWorld(won.party, pins));
}
