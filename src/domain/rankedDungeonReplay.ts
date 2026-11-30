import { dungeonIdentity } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { planEnemyTurn } from './ai';
import { RNG_VERSION, RULES_VERSION } from './constants';
import { hashJson } from './contentIdentity';
import { acceptDungeonBattle, dungeonBattle, dungeonBoundary, dungeonItem, freshDungeon, stepDungeon,
  type DungeonItemCommand, type DungeonState } from './dungeon';
import { ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY } from './dungeonEncounters';
import { decodeDungeon, encodeDungeon, utf8Bytes } from './dungeonSaveEnvelope';
import { undoRecordedMove } from './movementUndo';
import { scoreRankedDungeon, type RankedDungeonAttempt, type RankedDungeonScore } from './rankedDungeon';
import { acceptBattleStats, dungeonProgressStats } from './runStats';
import { dispatch } from './turns';
import type { BattleState, Command, ReplayCommand } from './types';
import { hasShape, isDenseArray, isPlainRecord } from './validation';

const version = 1;
const ruleset = { id: 'ranked-dungeon-v1', encounterPolicy: ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY } as const;
// A changed rules/content build needs a new entry before it can verify ranked runs.
const supportedVersions = {
  rules: 6, rng: 1, content: 'sha256:d47619aa3feb502d1470776cd34a9a04276aa281a1e69b02a6e23de6f14d65dc',
} as const;
const builtVersions = {
  rules: RULES_VERSION, rng: RNG_VERSION, content: hashJson({ dungeonIdentity, progression: HERO_PROGRESSION }),
};

export const rankedDungeonReplayLimits = { bytes: 256 * 1024, inputs: 8_192, battleCommands: 12_288, floors: 32, reloads: 64 } as const;

type WithoutBoundary<T> = T extends unknown ? Omit<T, keyof ReturnType<typeof dungeonBoundary>> : never;
export type RankedDungeonReplayInput =
  | { readonly type: 'walk'; readonly cells: readonly number[] }
  | { readonly type: 'combat'; readonly decisions: readonly (ReplayCommand | { readonly type: 'reload' })[] }
  | { readonly type: 'item'; readonly choice: WithoutBoundary<DungeonItemCommand> };
export interface RankedDungeonReplay {
  readonly version: number;
  readonly versions: { readonly rules: number; readonly rng: number; readonly content: string };
  readonly rulesetId: string;
  readonly encounterPolicy: string;
  readonly runId: string;
  readonly seed: number;
  readonly inputs: readonly RankedDungeonReplayInput[];
}

type Failure = {
  readonly ok: false;
  readonly reason: 'invalidReplay' | 'unsupportedVersion' | 'attemptMismatch' | 'missingInput' | 'invalidTransition' | 'resourceLimit';
  readonly inputIndex?: number;
  readonly decisionIndex?: number;
};
type BattleReceipt = RankedDungeonScore & {
  readonly depth: number;
  readonly kind: NonNullable<ReturnType<typeof dungeonBattle>>['selection']['kind'];
  readonly outcome: Exclude<BattleState['outcome'], 'ongoing'>;
  readonly stateHash: string;
};
export type RankedDungeonVerification = Failure | {
  readonly ok: true;
  readonly outcome: 'defeat';
  readonly depth: number;
  readonly score: RankedDungeonScore;
  readonly stateHash: string;
  readonly battles: readonly BattleReceipt[];
  readonly reloads: readonly { readonly stateHash: string; readonly bytes: number }[];
};
const fail = (reason: Failure['reason'], inputIndex?: number, decisionIndex?: number): Failure =>
  ({ ok: false, reason, inputIndex, decisionIndex });

type PreviousMove = { before: BattleState; move: Extract<Command, { type: 'move' }> };

function replayCombat(start: DungeonState, decisions: readonly unknown[], inputIndex: number,
  countCommand: () => boolean, reloads: { stateHash: string; bytes: number }[]) {
  const source = dungeonBattle(start);
  if (!source || !start.activeBattle) return fail('invalidTransition', inputIndex);
  const { catalog } = source;
  const battleNumber = dungeonProgressStats(start).battlesWon;
  let current = start;
  let battle = start.activeBattle;
  let previousMove: PreviousMove | null = null;
  let undoUsed = false;
  let lastReload = 0;
  let enemyQueue: readonly Command[] = [];
  let decisionIndex = 0;

  const apply = (result: ReturnType<typeof dispatch>) => {
    if (!result.ok) return fail('invalidTransition', inputIndex, decisionIndex);
    if (!countCommand()) return fail('resourceLimit', inputIndex, decisionIndex);
    const next = acceptDungeonBattle(current, result.state);
    if (!next.ok) return fail('invalidTransition', inputIndex, decisionIndex);
    current = { ...next.state, stats: acceptBattleStats(current.stats!, battleNumber, {
      before: battle, after: result.state, events: result.events,
    }) };
    battle = result.state;
  };

  while (battle.outcome === 'ongoing') {
    const actor = battle.units.find(unit => unit.id === battle.initiative[battle.activeIndex])!;
    if (actor.side === 'enemy') {
      if (!enemyQueue.length) {
        const plan = planEnemyTurn(battle, actor.id, catalog);
        if (!plan.ok || !plan.commands.length) return fail('invalidTransition', inputIndex, decisionIndex);
        enemyQueue = plan.commands;
      }
      const [command, ...rest] = enemyQueue;
      const error = apply(dispatch(battle, command, catalog));
      if (error) return error;
      enemyQueue = command.type === 'endTurn' ? [] : rest;
      if (command.type === 'endTurn') undoUsed = false;
      previousMove = null;
      continue;
    }
    enemyQueue = [];
    if (decisionIndex === decisions.length) return fail('missingInput', inputIndex, decisionIndex);
    const input = decisions[decisionIndex];
    if (hasShape(input, ['type']) && input.type === 'reload') {
      // The save is generated here, from the already verified prefix.
      if (battle.commandCount <= lastReload) return fail('invalidTransition', inputIndex, decisionIndex);
      if (reloads.length >= rankedDungeonReplayLimits.reloads) return fail('resourceLimit', inputIndex, decisionIndex);
      const saved = encodeDungeon(current);
      if (!saved.ok) return fail('resourceLimit', inputIndex, decisionIndex);
      const restored = decodeDungeon(saved.text);
      if (!restored.ok || !restored.state.activeBattle) return fail('invalidTransition', inputIndex, decisionIndex);
      current = restored.state;
      battle = restored.state.activeBattle;
      lastReload = battle.commandCount;
      previousMove = null;
      undoUsed = true;
      reloads.push({ stateHash: hashJson(current), bytes: utf8Bytes(saved.text) });
    } else if (hasShape(input, ['type', 'unitId']) && input.type === 'undoMove') {
      if (undoUsed || !previousMove || input.unitId !== actor.id) return fail('invalidTransition', inputIndex, decisionIndex);
      const error = apply(undoRecordedMove(previousMove.before, battle, previousMove.move, catalog));
      if (error) return error;
      previousMove = null;
      undoUsed = true;
    } else {
      const before: BattleState = battle;
      const result = dispatch(before, input, catalog);
      const error = apply(result);
      if (error) return error;
      const command = input as Command; // dispatch validated the command shape and active actor.
      previousMove = command.type === 'move' ? { before, move: command } : null;
      if (command.type === 'endTurn') undoUsed = false;
    }
    decisionIndex++;
  }
  if (decisionIndex !== decisions.length) return fail('invalidTransition', inputIndex, decisionIndex);
  const receipt: BattleReceipt = { depth: current.depth, kind: source.selection.kind,
    outcome: battle.outcome, stateHash: hashJson(battle), ...dungeonProgressStats(current) };
  return { ok: true as const, state: current, receipt };
}

/** Verify JSON using the server's issued attempt and authenticated account. Only successful
 * verification returns a score. Checkpoints, outcomes and totals never come from the replay. */
export function verifyRankedDungeonReplay(
  text: string, attempt: RankedDungeonAttempt, playerId: string,
): RankedDungeonVerification {
  if (text.length > rankedDungeonReplayLimits.bytes || utf8Bytes(text) > rankedDungeonReplayLimits.bytes)
    return fail('resourceLimit');
  let input: unknown;
  try { input = JSON.parse(text); } catch { return fail('invalidReplay'); }
  if (!hasShape(input, ['version', 'versions', 'rulesetId', 'encounterPolicy', 'runId', 'seed', 'inputs'])) return fail('invalidReplay');
  const versions = input.versions;
  if (input.version !== version || input.rulesetId !== ruleset.id || input.encounterPolicy !== ruleset.encounterPolicy ||
    !hasShape(versions, ['rules', 'rng', 'content']) ||
    Object.entries(supportedVersions).some(([key, value]) =>
      versions[key] !== value || builtVersions[key as keyof typeof builtVersions] !== value)) return fail('unsupportedVersion');
  if (!playerId || attempt.playerId !== playerId || attempt.status !== 'open' || attempt.rulesetId !== ruleset.id ||
    input.runId !== attempt.runId || input.seed !== attempt.seed || !/^[A-Za-z0-9-]{1,64}$/.test(attempt.runId) ||
    !Number.isInteger(attempt.seed) || attempt.seed < 0 || attempt.seed >= 2 ** 32) return fail('attemptMismatch');

  const limit = rankedDungeonReplayLimits;
  if (!isDenseArray(input.inputs)) return fail('invalidReplay');
  if (input.inputs.length > limit.inputs) return fail('resourceLimit');
  let current = freshDungeon(attempt.runId, attempt.seed, ruleset.encounterPolicy, true);
  const battles: BattleReceipt[] = [], reloads: { stateHash: string; bytes: number }[] = [];
  let inputs = 0, commands = 0;

  for (const [index, group] of input.inputs.entries()) {
    if (current.phase === 'defeat') return fail('invalidTransition', index);
    if (hasShape(group, ['type', 'cells']) && group.type === 'walk' && isDenseArray(group.cells) && group.cells.length) {
      inputs += group.cells.length;
      if (inputs > limit.inputs) return fail('resourceLimit', index);
      for (const [stepIndex, destination] of group.cells.entries()) {
        if (typeof destination !== 'number' || !Number.isSafeInteger(destination)) return fail('invalidReplay', index, stepIndex);
        const step = stepDungeon(current, { id: current.id, depth: current.depth, revision: current.revision, destination });
        if (!step.ok) return fail('invalidTransition', index, stepIndex);
        current = step.state;
        if (current.floors.length > limit.floors) return fail('resourceLimit', index, stepIndex);
      }
    } else if (hasShape(group, ['type', 'choice']) && group.type === 'item' && isPlainRecord(group.choice)) {
      if (++inputs > limit.inputs) return fail('resourceLimit', index);
      const boundary = dungeonBoundary(current);
      if (Object.keys(boundary).some(key => Object.hasOwn(group.choice as object, key))) return fail('invalidReplay', index);
      const item = dungeonItem(current, { ...group.choice, ...boundary } as DungeonItemCommand);
      if (!item.ok) return fail('invalidTransition', index);
      current = item.state;
    } else if (hasShape(group, ['type', 'decisions']) && group.type === 'combat' && isDenseArray(group.decisions)) {
      if (current.phase !== 'battle' || !current.activeBattle) return fail('invalidTransition', index);
      inputs += group.decisions.length;
      if (inputs > limit.inputs) return fail('resourceLimit', index);
      const combat = replayCombat(current, group.decisions, index, () => ++commands <= limit.battleCommands, reloads);
      if (!combat.ok) return combat;
      current = combat.state;
      battles.push(combat.receipt);
    } else {
      return fail('invalidReplay', index);
    }
  }
  if (current.phase !== 'defeat') return fail('missingInput', input.inputs.length);
  const score = scoreRankedDungeon(current, attempt, playerId, ruleset);
  return score ? { ok: true, outcome: 'defeat', depth: current.depth, score, stateHash: hashJson(current), battles, reloads } :
    fail('attemptMismatch');
}
