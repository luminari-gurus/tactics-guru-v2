// No production caller or settlement authority.
import { continuationCodec } from './sevenContinuation.mjs';
import { HERO_IDS } from '../../src/content/constants.ts';
import { freshClassFeatLedger } from '../../src/domain/classFeatProgression.ts';
import { canonical } from '../../src/domain/contentIdentity.ts';
import { dungeonBoundary, dungeonItemWith, freshRankedDungeon } from '../../src/domain/dungeon.ts';
import { DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from '../../src/domain/dungeonSaveEnvelope.ts';
import { isPlayableDungeonAdmission } from '../../src/domain/rankedDungeonAdmission.ts';
import { playerFeatPins as pins } from '../../src/domain/rankedDungeonProductionFeats.ts';
import { advanceReplayCombat, rankedDungeonReplayLimits as limits } from '../../src/domain/rankedDungeonReplay.ts';
import { productionRoster } from '../../src/domain/rankedProductionEncounter.ts';
import { decodeProductionFeatReplay, reduceProductionFeats } from '../../src/domain/rankedProductionFeatReplay.ts';
import { acceptProductionBattle, advanceProductionWorld, decodeProductionWorld, encodeProductionWorld,
  productionBattle, productionLedgers, stepProductionWorld } from '../../src/domain/rankedProductionSave.ts';
import { rankedDungeonCheckpointLimits } from '../../src/server/rankedDungeonVerification.ts';

function roundTrip(state, party) {
  const text = encodeProductionWorld(state, party, pins);
  const saved = text && decodeProductionWorld(text, pins);
  return saved && { ...saved, bytes: utf8Bytes(text) };
}

// Only the final, complete transcript uses the existing format-1 comparison
// bytes. An arbitrary pause cannot be represented by a gameplay save.
function finalCheckpoint(replay, party, progress) {
  const world = encodeProductionWorld(progress.dungeon, party, pins);
  if (!world) return null;
  const { inputIndex, decisionIndex, commands, battles, reloads } = progress;
  const text = canonical({ kind: 'tactics-guru:ranked-feat-checkpoint', format: 1, replay, world,
    inputIndex, decisionIndex, commands, battles, reloads });
  return utf8Bytes(text) <= DUNGEON_SAVE_MAX_BYTES ? text : null;
}

export function startSevenSlices({ attempt, replay: text, receivedAt, checkpoint }, key) {
  if ((checkpoint !== undefined && key === undefined) || typeof text !== 'string') return null;
  if (attempt?.rulesetId !== pins.id || !isPlayableDungeonAdmission(attempt, attempt.playerId)) return null;
  const { runId, seed, createdAt, rulesetId, ruleset } = attempt;
  const replay = decodeProductionFeatReplay(text, { ...ruleset, runId, seed, createdAt, rulesetId }, receivedAt);
  if (!replay) return null;
  const codec = key === undefined ? null : continuationCodec(key, attempt, receivedAt, text);
  let party, progress;
  let source = null;
  if (checkpoint !== undefined) {
    const restored = codec.open(checkpoint);
    if (!restored) return null;
    ({ party, progress } = restored);
    // Rebuild the encounter at contact revision, retaining the current battle
    // and its transient verifier state. This is not a gameplay reload.
    if (progress.battle) {
      source = productionBattle(progress.dungeon, party, pins);
      if (!source) return null;
    }
  } else {
    party = HERO_IDS.map(freshClassFeatLedger);
    const initial = freshRankedDungeon(runId, seed, pins);
    const roster = productionRoster(initial, party, pins);
    if (!roster) return null;
    progress = { dungeon: { ...initial, party: roster }, inputIndex: 0, decisionIndex: 0,
      battle: null, commands: 0, battles: [], reloads: [] };
  }
  let ended = false;

  function accept(state, battle) {
    const result = acceptProductionBattle(state, battle, source, party, pins);
    if (result.ok && battle.outcome === 'playerWin') party = productionLedgers(result.state);
    return result;
  }

  // Only a real reload in the recording resets combat transients.
  function reconstruct(state) {
    const saved = roundTrip(state, party);
    if (saved?.boundary !== 'active') return null;
    party = saved.party;
    source = productionBattle(saved.state, party, pins);
    return source && saved;
  }

  function step(group) {
    const state = progress.dungeon;
    if (state.phase === 'defeat') return false;
    if (group.type === 'combat') {
      if (state.phase !== 'battle' || !state.activeBattle) return false;
      if (!source) {
        const saved = roundTrip(state, party);
        if (saved?.boundary !== 'contact') return false;
        progress.dungeon = saved.state;
        party = saved.party;
        source = productionBattle(saved.state, party, pins);
        if (!source) return false;
      }
      const index = progress.inputIndex;
      if (advanceReplayCombat(progress, { ...source, state: source.initial }, group.decisions, accept, reconstruct)) return false;
      if (progress.inputIndex !== index) {
        const settled = roundTrip(progress.dungeon, party);
        if (!settled) return false;
        progress.dungeon = settled.state;
        party = settled.party;
        source = null;
      }
      return true;
    }
    if (group.type === 'walk') {
      const cell = group.cells[progress.decisionIndex];
      if (!Number.isSafeInteger(cell)) return false;
      const next = stepProductionWorld(state, party, cell, pins);
      if (!next.ok || next.state.floors.length > limits.floors) return false;
      progress.dungeon = next.state;
      if (++progress.decisionIndex < group.cells.length) return true;
    } else if (group.type === 'item') {
      const boundary = dungeonBoundary(state);
      if (Object.keys(boundary).some(key => Object.hasOwn(group.choice, key))) return false;
      const next = dungeonItemWith(state, { ...group.choice, ...boundary }, advanceProductionWorld(party, pins));
      if (!next.ok) return false;
      progress.dungeon = next.state;
    } else {
      if (state.phase !== 'ready') return false;
      const next = reduceProductionFeats(party, group);
      const heroes = next && productionRoster(state, next, pins);
      if (!heroes) return false;
      progress.dungeon = { ...state, party: heroes };
      party = next;
    }
    progress.inputIndex++;
    progress.decisionIndex = 0;
    return true;
  }

  return function advance(budget = rankedDungeonCheckpointLimits.work) {
    if (ended) throw new Error('Replay already ended');
    if (!Number.isInteger(budget) || budget < 1 || budget > rankedDungeonCheckpointLimits.work) {
      throw new RangeError('Invalid work budget');
    }
    let work = 0;
    ended = true;
    while (progress.inputIndex < replay.inputs.length) {
      if (work === budget) {
        const saved = codec ? { checkpoint: codec.save(progress, party) } : {};
        ended = false;
        const { inputIndex, decisionIndex, commands, battle } = progress;
        return { status: 'pending', work, ...saved, cursor: { inputIndex, decisionIndex, commands,
          reloads: progress.reloads.length, queued: battle?.enemyQueue.length ?? 0, hasPreviousMove: !!battle?.previousMove } };
      }
      if (!step(replay.inputs[progress.inputIndex])) return { status: 'invalid', work };
      work++;
    }
    if (progress.dungeon.phase !== 'defeat') return { status: 'invalid', work };
    const checkpoint = finalCheckpoint(replay, party, progress);
    return checkpoint ? { status: 'complete', checkpoint, work } : { status: 'invalid', work };
  };
}
