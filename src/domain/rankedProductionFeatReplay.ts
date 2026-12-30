import { CLASS_FEAT_TIERS } from '../content/classFeatCandidates';
import { HERO_IDS } from '../content/constants';
import { qualifiedL10Ids } from './classFeatL10Qualification';
import { freshClassFeatLedger, type ClassFeatLedger } from './classFeatProgression';
import { matchesFeatBuild } from './rankedProductionBuild';
import { dungeonBoundary, dungeonItemWith, freshRankedDungeon, type DungeonResult, type DungeonState } from './dungeon';
import { acceptProductionBattle, productionLedgers, advanceProductionWorld, decodeProductionWorld, encodeProductionWorld, productionBattle, stepProductionWorld } from './rankedProductionSave';
import { reduceProductionFeats } from './rankedProductionLedger';
import { productionRoster } from './rankedProductionEncounter';
import { canonical } from './contentIdentity';
import { DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from './dungeonSaveEnvelope';
import { allowsPick, featPins, playerFeatPins, rankedDungeonProductionFeats as dormant, type Pins, type RankedFeatDecision, type RankedProductionFeatReplay } from './rankedDungeonProductionFeats';
import { advanceReplayCombat, rankedDungeonReplayLimits as limits, type RankedDungeonReplayProgress } from './rankedDungeonReplay';
import { hasShape, isDenseArray, isPlainRecord } from './validation';

interface ReplayWindow {
  readonly rulesetId?: string;
  readonly runId: string;
  readonly seed: number;
  readonly createdAt: number;
  readonly opensAt: number;
  readonly closesAt: number;
  readonly finishBy: number;
}

function isDecision(value: unknown, pins: Pins): value is RankedFeatDecision {
  return hasShape(value, ['type', 'heroId', 'earnedTier', 'candidateId']) && value.type === 'feat' &&
    HERO_IDS.some(id => id === value.heroId) && qualifiedL10Ids.some(id => id === value.candidateId) &&
    typeof value.candidateId === 'string' && typeof value.earnedTier === 'number' &&
    CLASS_FEAT_TIERS.some(tier => tier === value.earnedTier) && allowsPick(pins, value.candidateId, value.earnedTier);
}

/** Group framing only. The caller supplies the issued run, policy and clock independently of the recording. */
export function decodeProductionFeatReplay(text: string, window: ReplayWindow, now: number): RankedProductionFeatReplay | null {
  const pins = window.rulesetId === playerFeatPins.id ? playerFeatPins : dormant;
  if (window.rulesetId !== undefined && pins.id !== window.rulesetId) return null;
  const { runId, seed, createdAt, opensAt, closesAt, finishBy } = window;
  if (![createdAt, opensAt, closesAt, finishBy, now].every(Number.isSafeInteger) ||
      !(opensAt <= createdAt && createdAt < closesAt && closesAt <= finishBy && createdAt <= now && now < finishBy) ||
      !/^[A-Za-z0-9-]{1,64}$/.test(runId) || !Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32 ||
      text.length > limits.bytes || utf8Bytes(text) > limits.bytes) return null;
  let data: unknown;
  try { data = JSON.parse(text); } catch { return null; }
  if (!hasShape(data, ['version', 'versions', 'rulesetId', 'encounterPolicy', 'runId', 'seed', 'inputs']) ||
      data.version !== pins.replayVersion || data.rulesetId !== pins.id || data.encounterPolicy !== pins.encounterPolicy ||
      data.runId !== runId || data.seed !== seed || !isDenseArray(data.inputs, limits.inputs)) return null;
  const versions = data.versions;
  const expected = { rules: pins.rulesVersion, rng: pins.rngVersion, content: pins.contentVersion,
    mechanics: pins.mechanicsVersion, progression: pins.progressionVersion };
  if (!matchesFeatBuild(pins) || !hasShape(versions, Object.keys(expected)) ||
      Object.entries(expected).some(([key, pin]) => versions[key] !== pin)) return null;

  let count = 0;
  for (const group of data.inputs) {
    if (hasShape(group, ['type', 'cells']) && group.type === 'walk' && isDenseArray(group.cells) && group.cells.length)
      count += group.cells.length;
    else if (hasShape(group, ['type', 'decisions']) && group.type === 'combat' && isDenseArray(group.decisions))
      count += group.decisions.length;
    else if (isDecision(group, pins) || (hasShape(group, ['type', 'choice']) && group.type === 'item' && isPlainRecord(group.choice)))
      count++;
    else return null;
    if (count > limits.inputs) return null;
  }
  return { version: pins.replayVersion, rulesetId: pins.id, encounterPolicy: pins.encounterPolicy,
    versions: { ...expected }, runId, seed, inputs: data.inputs as RankedProductionFeatReplay['inputs'] };
}

type Party = readonly ClassFeatLedger[];

export { reduceProductionFeats } from './rankedProductionLedger';

function checkpoint(state: DungeonState, party: Party, pins: Pins) {
  const text = encodeProductionWorld(state, party, pins);
  const restored = text && decodeProductionWorld(text, pins);
  return restored ? { ...restored, bytes: utf8Bytes(text) } : null;
}

/** Internal continuation of replayed combat. Callers retain the replay budget and command cursor. */
export function playProductionCombat(progress: RankedDungeonReplayProgress, ledgers: Party, decisions: readonly unknown[],
  stopAtFinalReload = false, pins: Pins = dormant) {
  const saved = checkpoint(progress.dungeon, ledgers, pins);
  if (!saved) return null;
  const projected = productionBattle(saved.state, saved.party, pins);
  if (!projected) return null;
  progress.dungeon = saved.state;
  if (saved.boundary === 'active') {
    progress.battle = { previousMove: null, undoUsed: true, enemyQueue: [], lastReload: saved.state.activeBattle!.commandCount };
  }
  ledgers = saved.party;
  let source = projected;
  const accept = (state: DungeonState, battle: typeof source.initial): DungeonResult => {
    const result = acceptProductionBattle(state, battle, source, ledgers, pins);
    if (result.ok && battle.outcome === 'playerWin') ledgers = productionLedgers(result.state)!;
    return result;
  };
  const reconstruct = (state: DungeonState) => {
    const restored = checkpoint(state, ledgers, pins);
    if (restored?.boundary !== 'active') return null;
    const rebuilt = productionBattle(restored.state, restored.party, pins);
    if (!rebuilt) return null;
    source = rebuilt;
    ledgers = restored.party;
    return restored;
  };
  const index = progress.inputIndex;
  while (progress.inputIndex === index) {
    const reloads = progress.reloads.length;
    if (advanceReplayCombat(progress, { ...source, state: source.initial }, decisions, accept, reconstruct)) return null;
    if (stopAtFinalReload && progress.reloads.length > reloads && progress.decisionIndex === decisions.length) {
      // A positioned reload may precede a forced terminal enemy turn. Probe
      // on a copy so a later player decision keeps the exact reload boundary.
      const forced = { ...progress, battle: { ...progress.battle! }, battles: [...progress.battles] };
      while (forced.inputIndex === index) {
        const failure = advanceReplayCombat(forced, { ...source, state: source.initial }, decisions, accept);
        if (failure?.reason === 'missingInput') break;
        if (failure) return null;
      }
      if (forced.inputIndex !== index) Object.assign(progress, forced);
      break;
    }
  }
  const settled = checkpoint(progress.dungeon, ledgers, pins);
  if (!settled) return null;
  progress.dungeon = settled.state;
  return settled.party;
}

function fromStart(replay: RankedProductionFeatReplay, allowPause: boolean): Continuation | null {
  const pins = featPins(replay.rulesetId);
  const party: Party = HERO_IDS.map(freshClassFeatLedger);
  const progress: RankedDungeonReplayProgress = {
    dungeon: freshRankedDungeon(replay.runId, replay.seed, pins),
    inputIndex: 0, decisionIndex: 0, battle: null, commands: 0, battles: [], reloads: [],
  };
  const initial = productionRoster(progress.dungeon, party, pins);
  if (!initial) return null;
  progress.dungeon = { ...progress.dungeon, party: initial };
  return processInputs(replay, { progress, party }, allowPause);
}

interface Continuation {
  progress: RankedDungeonReplayProgress;
  party: Party;
}

function processInputs(replay: RankedProductionFeatReplay, { progress, party }: Continuation, allowPause: boolean) {
  const pins = featPins(replay.rulesetId);
  while (progress.inputIndex < replay.inputs.length) {
    const group = replay.inputs[progress.inputIndex];
    const dungeon: DungeonState = progress.dungeon;
    if (dungeon.phase === 'defeat') return null;
    if (group.type === 'combat') {
      if (dungeon.phase !== 'battle' || !dungeon.activeBattle) return null;
      const next = playProductionCombat(progress, party, group.decisions,
        allowPause && progress.inputIndex === replay.inputs.length - 1, pins);
      if (!next) return null;
      party = next;
      if (progress.decisionIndex) break;
      continue;
    }
    if (group.type === 'walk') {
      for (const destination of group.cells) {
        if (!Number.isSafeInteger(destination)) return null;
        const step = stepProductionWorld(progress.dungeon, party, destination, pins);
        if (!step.ok || step.state.floors.length > limits.floors) return null;
        progress.dungeon = step.state;
      }
    } else if (group.type === 'item') {
      const boundary = dungeonBoundary(dungeon);
      if (Object.keys(boundary).some(key => Object.hasOwn(group.choice, key))) return null;
      const item = dungeonItemWith(dungeon, { ...group.choice, ...boundary }, advanceProductionWorld(party, pins));
      if (!item.ok) return null;
      progress.dungeon = item.state;
    } else {
      if (dungeon.phase !== 'ready') return null;
      const next = reduceProductionFeats(party, group);
      const roster = next && productionRoster(dungeon, next, pins);
      if (!roster) return null;
      progress.dungeon = { ...dungeon, party: roster };
      party = next;
    }
    progress.inputIndex++;
  }
  return { progress, party };
}

/** Replay complete combat groups. No score or admission. */
export function replayProductionFeats(text: string, window: ReplayWindow, now: number) {
  const replay = decodeProductionFeatReplay(text, window, now);
  const result = replay && fromStart(replay, false);
  if (!result) return null;
  const { progress, party } = result;
  const saved = checkpoint(progress.dungeon, party, featPins(replay.rulesetId));
  if (!saved) return null;
  return { party: saved.party, phase: saved.state.phase, reloads: progress.reloads, battles: progress.battles,
    dungeon: saved.state };
}

function encodeCheckpoint(replay: RankedProductionFeatReplay, { progress, party }: Continuation) {
  if (utf8Bytes(canonical(replay)) > limits.bytes) return null;
  const world = encodeProductionWorld(progress.dungeon, party, featPins(replay.rulesetId));
  if (!world) return null;
  const { inputIndex, decisionIndex, commands, battles, reloads } = progress;
  const text = canonical({ kind: 'tactics-guru:ranked-feat-checkpoint', format: 1, replay, world,
    inputIndex, decisionIndex, commands, battles, reloads });
  return utf8Bytes(text) <= DUNGEON_SAVE_MAX_BYTES ? text : null;
}

/** Verify the entire consumed prefix before trusting any saved cursor, budget or receipt.
 * Only a consumed reload marker may interrupt a group. Its transient combat state
 * is completely determined by the restored command count in playProductionCombat. */
export function openProductionCheckpoint(text: string, window: ReplayWindow, now: number) {
  if (typeof text !== 'string' || text.length > DUNGEON_SAVE_MAX_BYTES || utf8Bytes(text) > DUNGEON_SAVE_MAX_BYTES) return null;
  try {
    const data: unknown = JSON.parse(text);
    if (!isPlainRecord(data) || typeof data.world !== 'string') return null;
    const replay = decodeProductionFeatReplay(canonical(data.replay), window, now);
    if (!replay) return null;
    const verified = fromStart(replay, true);
    if (!verified || encodeCheckpoint(replay, verified) !== text) return null;
    const restored = decodeProductionWorld(data.world, featPins(replay.rulesetId));
    if (!restored) return null;
    // Exact writer equality above validates all five persisted progress fields.
    const { inputIndex, decisionIndex, commands, battles, reloads } = data as
      Pick<RankedDungeonReplayProgress, 'inputIndex' | 'decisionIndex' | 'commands' | 'battles' | 'reloads'>;
    const progress: RankedDungeonReplayProgress = { dungeon: restored.state, battle: null,
      inputIndex, decisionIndex, commands, battles, reloads };
    return { replay, progress, party: restored.party };
  } catch { return null; }
}

/** Append only new input groups framed under the same run. After an active
 * interruption the first combat group supplies the rest of the open group. */
export function advanceProductionCheckpoint(previous: string | null, additions: string, window: ReplayWindow, now: number) {
  try {
    const next = decodeProductionFeatReplay(additions, window, now);
    if (!next) return null;
    if (previous === null) {
      const result = fromStart(next, true);
      return result && encodeCheckpoint(next, result);
    }
    const saved = openProductionCheckpoint(previous, window, now);
    if (!saved) return null;
    const inputs = [...saved.replay.inputs];
    if (saved.progress.decisionIndex) {
      const pending = inputs.pop(), [first, ...rest] = next.inputs;
      if (pending?.type !== 'combat' || first?.type !== 'combat' || !first.decisions.length) return null;
      inputs.push({ type: 'combat', decisions: [...pending.decisions, ...first.decisions] }, ...rest);
    } else inputs.push(...next.inputs);
    // Enforce limits over the complete transcript, including earlier sessions.
    const replay = decodeProductionFeatReplay(canonical({ ...next, inputs }), window, now);
    const result = replay && processInputs(replay, saved, true);
    return replay && result && encodeCheckpoint(replay, result);
  } catch { return null; }
}
