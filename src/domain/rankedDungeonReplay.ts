import { dungeonIdentity } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { planEnemyTurn } from './ai';
import { RNG_VERSION, RULES_VERSION } from './constants';
import { hashJson } from './contentIdentity';
import { issuedBattleLimit, type issuedEncounterEntry } from './issuedDungeonEncounter';
import { acceptDungeonBattle, dungeonBattle, dungeonBoundary, dungeonItem, freshDungeon, freshRankedDungeon, stepDungeon,
  type DungeonItemCommand, type DungeonState } from './dungeon';
import { decodeDungeon, encodeDungeon, utf8Bytes } from './dungeonSaveEnvelope';
import { undoRecordedMove } from './movementUndo';
import { scoreRankedDungeon, type RankedDungeonAttempt, type RankedDungeonScore } from './rankedDungeon';
import { type RankedDungeonAdmission, rankedFloorLimit, rankedReloadLimit } from './rankedDungeonAdmission';
import { capturedOpening, issuedGear, readCapturedOpening, readIssuedOpening, shopBalance, type ProfileOpening } from './shopBalance';
import { isStarterRecipe } from '../content/recipes';
import { isAccountAction, replayCraft, replayPickup, replayTrade, type RankedAccountAction, type ShopBalance } from './rankedShop';
import { rankedDungeonRuleset, rankedShopRuleset, profileRuleset, rankedDungeonV6 } from './rankedDungeonVersions';
import { acceptBattleStats, dungeonProgressStats } from './runStats';
import { dispatch } from './turns';
import type { BattleState, Command, ReplayCommand } from './types';
import { hasShape, isDenseArray, isPlainRecord } from './validation';

// Every ruleset uses the same combat rules, RNG and content build. Crafting pins are checked by ruleset id.
const builtVersions = {
  rules: RULES_VERSION, rng: RNG_VERSION, content: hashJson({ dungeonIdentity, progression: HERO_PROGRESSION }),
};

export const rankedDungeonReplayLimits = { bytes: 256 * 1024, inputs: 8_192, battleCommands: 12_288, floors: rankedFloorLimit, reloads: rankedReloadLimit } as const;

type WithoutBoundary<T> = T extends unknown ? Omit<T, keyof ReturnType<typeof dungeonBoundary>> : never;
export type RankedDungeonReplayInput =
  | { readonly type: 'walk'; readonly cells: readonly number[] }
  | { readonly type: 'combat'; readonly decisions: readonly (ReplayCommand | { readonly type: 'reload'; readonly atCommand?: number })[] }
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
  readonly shopBalance?: ShopBalance;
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

export type RankedShopReplay = Omit<RankedDungeonReplay, 'inputs'> & {
  readonly shopOpening: ShopBalance | ProfileOpening;
  readonly inputs: readonly (RankedDungeonReplayInput | RankedAccountAction)[];
};

type PreparedReplay = {
  readonly shopOpening?: ShopBalance | ProfileOpening;
  readonly ruleset: NonNullable<ReturnType<typeof rankedDungeonRuleset>> | NonNullable<ReturnType<typeof rankedShopRuleset>>;
  readonly inputs: readonly (RankedDungeonReplayInput | RankedAccountAction)[];
};
type BattleProgress = {
  previousMove: PreviousMove | null;
  undoUsed: boolean;
  lastReload: number;
  enemyQueue: readonly Command[];
};

/** Private continuation data. The server must authenticate a stored checkpoint before passing it back. */
export interface RankedDungeonReplayProgress {
  shopBalance?: ShopBalance;
  dungeon: DungeonState;
  inputIndex: number;
  decisionIndex: number;
  battle: BattleProgress | null;
  commands: number;
  battles: BattleReceipt[];
  reloads: { stateHash: string; bytes: number }[];
}

type ReplaySlice =
  | { readonly status: 'pending'; readonly work: number; readonly progress: RankedDungeonReplayProgress }
  | { readonly status: 'complete'; readonly work: number; readonly result: RankedDungeonVerification };

const complete = (result: RankedDungeonVerification, work = 0): ReplaySlice => ({ status: 'complete', work, result });

/** Validate the replay and its issued identity before any generation or partial score. */
export function prepareRankedDungeonReplay(text: string, attempt: RankedDungeonAttempt, playerId: string):
  Failure | { readonly ok: true; readonly replay: PreparedReplay } {
  const limit = rankedDungeonReplayLimits;
  if (text.length > limit.bytes || utf8Bytes(text) > limit.bytes) return fail('resourceLimit');
  let input: unknown;
  try { input = JSON.parse(text); } catch { return fail('invalidReplay'); }
  const shops = rankedShopRuleset(attempt.rulesetId);
  if (!hasShape(input, ['version', 'versions', 'rulesetId', 'encounterPolicy', 'runId', 'seed', 'inputs',
    ...(shops ? ['shopOpening'] : [])])) return fail('invalidReplay');
  const versions = input.versions;
  const ruleset = shops && input.rulesetId === shops.id ? shops : rankedDungeonRuleset(input.rulesetId);
  // Resolve only against the immutable attempt. Live gear ownership may have changed.
  const opening = shops ? readIssuedOpening(attempt.rulesetId, attempt.shopOpening) : null;
  if (shops) {
    const captured = readCapturedOpening(attempt.rulesetId, input.shopOpening);
    if (!opening || !captured || hashJson(capturedOpening(captured)) !== hashJson(capturedOpening(opening))) return fail('attemptMismatch');
  } else if (attempt.shopOpening !== undefined) return fail('attemptMismatch');
  if (!ruleset || input.version !== ruleset.replayVersion || input.encounterPolicy !== ruleset.encounterPolicy ||
    !hasShape(versions, ['rules', 'rng', 'content'])) return fail('unsupportedVersion');
  const supportedVersions = { rules: ruleset.rulesVersion, rng: ruleset.rngVersion, content: ruleset.contentVersion };
  if (Object.entries(supportedVersions).some(([key, value]) =>
      versions[key] !== value || builtVersions[key as keyof typeof builtVersions] !== value)) return fail('unsupportedVersion');
  if (!playerId || attempt.playerId !== playerId || attempt.status !== 'open' || attempt.rulesetId !== ruleset.id ||
    input.runId !== attempt.runId || input.seed !== attempt.seed || !/^[A-Za-z0-9-]{1,64}$/.test(attempt.runId) ||
    !Number.isInteger(attempt.seed) || attempt.seed < 0 || attempt.seed >= 2 ** 32) return fail('attemptMismatch');

  if (!isDenseArray(input.inputs)) return fail('invalidReplay');
  if (input.inputs.length > limit.inputs) return fail('resourceLimit');
  let count = 0;
  for (const [index, group] of input.inputs.entries()) {
    if (hasShape(group, ['type', 'cells']) && group.type === 'walk' && isDenseArray(group.cells) && group.cells.length) {
      count += group.cells.length;
    } else if (hasShape(group, ['type', 'decisions']) && group.type === 'combat' && isDenseArray(group.decisions)) {
      count += group.decisions.length;
    } else if (shops === rankedDungeonV6 && hasShape(group, ['type','recipeId']) && group.type === 'craft' && isStarterRecipe(group.recipeId)) {
      count++;
    } else if (profileRuleset(shops?.id) && hasShape(group, ['type','claims']) && group.type === 'gather' &&
        isDenseArray(group.claims, 16) && group.claims.length > 0 && group.claims.every(claim =>
          hasShape(claim, ['lootId','before','refused']) && typeof claim.lootId === 'string' &&
          isDenseArray(claim.before, 8) && isDenseArray(claim.refused, 8) &&
          claim.before.every(p => hasShape(p, ['materialId','quantity','remaining']) && typeof p.materialId === 'string' &&
            typeof p.quantity === 'number' && typeof p.remaining === 'number') &&
          claim.refused.every(p => hasShape(p, ['materialId','quantity']) && typeof p.materialId === 'string' && typeof p.quantity === 'number'))) {
      count++;
    } else if (shops && hasShape(group, ['type', 'quote']) && group.type === 'trade' && isPlainRecord(group.quote)) {
      count++;
    } else if (hasShape(group, ['type', 'choice']) && group.type === 'item' && isPlainRecord(group.choice)) {
      count++;
    } else {
      return fail('invalidReplay', index);
    }
    if (count > limit.inputs) return fail('resourceLimit', index);
  }
  // Group framing is validated here. The domain still checks every individual action.
  return { ok: true, replay: { ruleset, ...(opening && { shopOpening: opening }), inputs: input.inputs as unknown as PreparedReplay['inputs'] } };
}

function finishGroup(progress: RankedDungeonReplayProgress) {
  progress.inputIndex++;
  progress.decisionIndex = 0;
  progress.battle = null;
}

/** @internal Shared by the dormant feat replay. Mutates only the supplied progress. */
export function advanceReplayCombat(
  progress: RankedDungeonReplayProgress,
  source: NonNullable<ReturnType<typeof dungeonBattle>>,
  decisions: readonly unknown[],
  accept = acceptDungeonBattle,
  reconstruct?: (state: DungeonState) => { state: DungeonState; bytes: number } | null,
): Failure | undefined {
  const { dungeon, inputIndex, decisionIndex } = progress;
  const battle = dungeon.activeBattle!;
  const actor = battle.units.find(unit => unit.id === battle.initiative[battle.activeIndex])!;
  const transient = progress.battle ??= { previousMove: null, undoUsed: false, lastReload: 0, enemyQueue: [] };
  const { catalog } = source;
  let result: ReturnType<typeof dispatch>;

  const input = decisions[decisionIndex];
  const positionedReload = hasShape(input, ['type', 'atCommand']) && input.type === 'reload';
  if (positionedReload && (!Number.isSafeInteger(input.atCommand) || (input.atCommand as number) < battle.commandCount))
    return fail('invalidTransition', inputIndex, decisionIndex);
  if (positionedReload && input.atCommand === battle.commandCount ||
    actor.side === 'player' && hasShape(input, ['type']) && input.type === 'reload') {
    // Model the browser reload using the save of the already verified prefix.
    if (battle.commandCount <= transient.lastReload) return fail('invalidTransition', inputIndex, decisionIndex);
    if (progress.reloads.length >= rankedDungeonReplayLimits.reloads) return fail('resourceLimit', inputIndex, decisionIndex);
    let bytes: number;
    if (reconstruct) {
      const restored = reconstruct(dungeon);
      if (!restored?.state.activeBattle) return fail('invalidTransition', inputIndex, decisionIndex);
      progress.dungeon = restored.state;
      bytes = restored.bytes;
    } else {
      const saved = encodeDungeon(dungeon);
      if (!saved.ok) return fail('resourceLimit', inputIndex, decisionIndex);
      const restored = decodeDungeon(saved.text);
      if (!restored.ok || !restored.state.activeBattle) return fail('invalidTransition', inputIndex, decisionIndex);
      progress.dungeon = restored.state;
      bytes = utf8Bytes(saved.text);
    }
    transient.lastReload = battle.commandCount;
    transient.previousMove = null;
    transient.enemyQueue = [];
    transient.undoUsed = true;
    progress.reloads.push({ stateHash: hashJson(progress.dungeon), bytes });
    progress.decisionIndex++;
    return;
  }
  if (actor.side === 'enemy') {
    if (!transient.enemyQueue.length) {
      const plan = planEnemyTurn(battle, actor.id, catalog);
      if (!plan.ok || !plan.commands.length) return fail('invalidTransition', inputIndex, decisionIndex);
      transient.enemyQueue = plan.commands;
    }
    const [command, ...rest] = transient.enemyQueue;
    result = dispatch(battle, command, catalog);
    transient.enemyQueue = command.type === 'endTurn' ? [] : rest;
    if (command.type === 'endTurn') transient.undoUsed = false;
    transient.previousMove = null;
  } else {
    transient.enemyQueue = [];
    if (decisionIndex === decisions.length) return fail('missingInput', inputIndex, decisionIndex);
    if (hasShape(input, ['type', 'unitId']) && input.type === 'undoMove') {
      const previous = transient.previousMove;
      if (transient.undoUsed || !previous || input.unitId !== actor.id) return fail('invalidTransition', inputIndex, decisionIndex);
      result = undoRecordedMove(previous.before, battle, previous.move, catalog);
      transient.previousMove = null;
      transient.undoUsed = true;
    } else {
      result = dispatch(battle, input, catalog);
      if (result.ok) {
        const command = input as Command; // dispatch validated the shape and active actor.
        transient.previousMove = command.type === 'move' ? { before: battle, move: command } : null;
        if (command.type === 'endTurn') transient.undoUsed = false;
      }
    }
    progress.decisionIndex++;
  }

  if (!result.ok) return fail('invalidTransition', inputIndex, decisionIndex);
  if (++progress.commands > rankedDungeonReplayLimits.battleCommands) return fail('resourceLimit', inputIndex, decisionIndex);
  const next = accept(dungeon, result.state);
  if (!next.ok) return fail('invalidTransition', inputIndex, decisionIndex);
  const battleNumber = progress.battles.length; // Every prior battle was won. Defeat ends a run.
  progress.dungeon = { ...next.state, stats: acceptBattleStats(dungeon.stats!, battleNumber, {
    before: battle, after: result.state, events: result.events,
  }) };

  if (result.state.outcome !== 'ongoing') {
    if (progress.decisionIndex !== decisions.length) return fail('invalidTransition', inputIndex, progress.decisionIndex);
    progress.battles.push({ depth: dungeon.depth, kind: source.selection.kind, outcome: result.state.outcome,
      stateHash: hashJson(result.state), ...dungeonProgressStats(progress.dungeon) });
    finishGroup(progress);
  }
}

/** Check the next account command against its entire submitted prefix. Run on the
 * verifier, never on the HTTP request thread. No prebuilt player state is trusted. */
export async function verifyRankedShopRequest(text: string, attempt: RankedDungeonAttempt, owner: string,
  continueVerification: () => Promise<boolean>) {
  if (!rankedShopRuleset(attempt.rulesetId)) return null;
  const prepared = prepareRankedDungeonReplay(text, attempt, owner);
  if (!prepared.ok) return null;
  const replay = prepared.replay, last = replay.inputs.at(-1);
  if (!isAccountAction(last)) return null;
  const prefix = { ...replay, inputs: replay.inputs.slice(0, -1) };
  let checked = advanceGroups(prefix, attempt, 24);
  while (checked.status === 'pending') {
    if (!await continueVerification()) return null;
    checked = advanceGroups(prefix, attempt, 24, checked.progress);
  }
  if (checked.status !== 'exhausted') return null;
  const { dungeon, shopBalance } = checked.progress;
  if (!shopBalance) return null;
  if (last.type === 'craft') {
    const next = replayCraft(dungeon, shopBalance, last);
    return next ? { before: shopBalance, after: next.balance, craft: { spend: next.costs, deposit: next.deposit } } : null;
  }
  if (last.type === 'gather') {
    const next = replayPickup(dungeon, shopBalance, last);
    return next ? { before: shopBalance, after: next.balance, pickup: last } : null;
  }
  const after = replayTrade(dungeon, shopBalance, last.quote);
  return after ? { before: shopBalance, after, quote: last.quote } : null;
}

/** Advance a prepared replay by work units. One unit accepts at most one spatial step,
 * item choice, trade, combat command (including enemy commands), or browser reload marker.
 * A continuation here is verifier state, never a player save. This function owns it for the slice. */
export function verifyRankedDungeonReplaySlice(
  replay: PreparedReplay, attempt: RankedDungeonAttempt, playerId: string, maxWork: number,
  continuation?: RankedDungeonReplayProgress,
): ReplaySlice {
  const checked = advanceGroups(replay, attempt, maxWork, continuation);
  if (checked.status !== 'exhausted') return checked;
  const { progress, work } = checked;
  const dungeon = progress.dungeon;
  if (dungeon.phase !== 'defeat') return complete(fail('missingInput', replay.inputs.length), work);
  const score = scoreRankedDungeon(dungeon, attempt, playerId, replay.ruleset);
  return complete(score ? { ok: true, outcome: 'defeat', depth: dungeon.depth, score, stateHash: hashJson(dungeon),
    ...(progress.shopBalance && { shopBalance: progress.shopBalance }), battles: progress.battles, reloads: progress.reloads } : fail('attemptMismatch'), work);
}

function advanceGroups(replay: PreparedReplay, attempt: RankedDungeonAttempt, maxWork: number,
  continuation?: RankedDungeonReplayProgress,
): ReplaySlice | { status: 'exhausted'; work: number; progress: RankedDungeonReplayProgress } {
  if (maxWork !== Infinity && (!Number.isSafeInteger(maxWork) || maxWork < 1)) throw new RangeError('Invalid replay work budget');
  const { ruleset } = replay;
  const progress: RankedDungeonReplayProgress = continuation ?? {
    dungeon: freshRankedDungeon(attempt.runId, attempt.seed, ruleset),
    ...(replay.shopOpening && { shopBalance: shopBalance(replay.shopOpening) }),
    inputIndex: 0, decisionIndex: 0, battle: null, commands: 0, battles: [], reloads: [],
  };
  let work = 0;
  let source: ReturnType<typeof dungeonBattle> = null;
  while (progress.inputIndex < replay.inputs.length) {
    const { dungeon, inputIndex, decisionIndex } = progress;
    if (dungeon.phase === 'defeat') return complete(fail('invalidTransition', inputIndex), work);
    if (work === maxWork) return { status: 'pending', work, progress };
    work++;
    const group = replay.inputs[inputIndex];
    if (group.type === 'walk') {
      const destination = group.cells[decisionIndex];
      if (!Number.isSafeInteger(destination)) return complete(fail('invalidReplay', inputIndex, decisionIndex), work);
      const step = stepDungeon(dungeon, { id: dungeon.id, depth: dungeon.depth, revision: dungeon.revision, destination });
      if (!step.ok) return complete(fail('invalidTransition', inputIndex, decisionIndex), work);
      progress.dungeon = step.state;
      if (step.state.floors.length > rankedDungeonReplayLimits.floors) return complete(fail('resourceLimit', inputIndex, decisionIndex), work);
      if (++progress.decisionIndex === group.cells.length) finishGroup(progress);
    } else if (group.type === 'craft') {
      const next = progress.shopBalance && replayCraft(dungeon, progress.shopBalance, group);
      if (!next) return complete(fail('invalidTransition', inputIndex), work);
      progress.dungeon = next.world;
      progress.shopBalance = next.balance;
      finishGroup(progress);
    } else if (group.type === 'gather') {
      const picked = progress.shopBalance && replayPickup(dungeon, progress.shopBalance, group);
      if (!picked) return complete(fail('invalidTransition', inputIndex), work);
      progress.dungeon = picked.world;
      progress.shopBalance = picked.balance;
      finishGroup(progress);
    } else if (group.type === 'trade') {
      const next = rankedShopRuleset(ruleset.id) && progress.shopBalance && replayTrade(dungeon, progress.shopBalance, group.quote);
      if (!next) return complete(fail('invalidTransition', inputIndex), work);
      progress.shopBalance = next;
      finishGroup(progress);
    } else if (group.type === 'item') {
      const boundary = dungeonBoundary(dungeon);
      if (Object.keys(boundary).some(key => Object.hasOwn(group.choice, key))) return complete(fail('invalidReplay', inputIndex), work);
      if (group.choice.type === 'takeFromStash' && !issuedGear(replay.shopOpening, group.choice.gear))
        return complete(fail('invalidTransition', inputIndex), work);
      const item = dungeonItem(dungeon, { ...group.choice, ...boundary });
      if (!item.ok) return complete(fail('invalidTransition', inputIndex), work);
      progress.dungeon = item.state;
      finishGroup(progress);
    } else {
      if (dungeon.phase !== 'battle' || !dungeon.activeBattle) return complete(fail('invalidTransition', inputIndex), work);
      source ??= dungeonBattle(dungeon);
      if (!source) return complete(fail('invalidTransition', inputIndex), work);
      const rejection = advanceReplayCombat(progress, source, group.decisions);
      if (rejection) return complete(rejection, work);
      if (progress.battle === null) source = null;
    }
  }

  return { status: 'exhausted', work, progress };
}

/** Verify a complete replay in the current process. Only terminal verification returns a score. */
export function verifyRankedDungeonReplay(text: string, attempt: RankedDungeonAttempt, playerId: string): RankedDungeonVerification {
  const prepared = prepareRankedDungeonReplay(text, attempt, playerId);
  if (!prepared.ok) return prepared;
  const slice = verifyRankedDungeonReplaySlice(prepared.replay, attempt, playerId, Infinity);
  if (slice.status === 'pending') throw new Error('Unbounded replay returned a continuation');
  return slice.result;
}

/** Synthetic first encounter only. Recompute enemy turns up to the last player
 * decision. This partial history cannot produce a score or a resume cursor. */
export function replayFirstDungeonCombatPrefix(entry: DungeonState, decisions: readonly ReplayCommand[]) {
  if (!entry.stats || entry.phase !== 'battle' || entry.activeBattle?.commandCount !== 0 ||
      dungeonProgressStats(entry).battlesWon !== 0 || !decisions.length ||
      decisions.length > rankedDungeonReplayLimits.inputs) return null;
  const source = dungeonBattle(entry);
  if (!source || hashJson(source.state) !== hashJson(entry.activeBattle)) return null;
  const progress: RankedDungeonReplayProgress = {
    dungeon: entry, inputIndex: 0, decisionIndex: 0, battle: null, commands: 0, battles: [], reloads: [],
  };
  while (progress.decisionIndex < decisions.length) {
    if (advanceReplayCombat(progress, source, decisions) || progress.inputIndex !== 0) return null;
  }
  return progress.dungeon.activeBattle;
}

/** Synthetic ranked prefix ending at the first victory. No save, continuation
 * or score is accepted as evidence of the party's earned progression. */
export function replayFirstRankedProgress(
  runId: string, seed: number, pins: Pick<RankedDungeonAdmission['ruleset'],
    'encounterPolicy' | 'rulesVersion' | 'rngVersion' | 'contentVersion'>,
  inputs: readonly unknown[],
) {
  if (pins.rulesVersion !== builtVersions.rules || pins.rngVersion !== builtVersions.rng ||
      pins.contentVersion !== builtVersions.content || !isDenseArray(inputs, rankedDungeonReplayLimits.inputs)) return null;
  let dungeon = freshDungeon(runId, seed, pins.encounterPolicy, true);
  const decisions: unknown[] = [];
  for (const input of inputs) {
    if (dungeon.phase === 'ready') {
      if (!hasShape(input, ['type', 'destination']) || input.type !== 'walk' ||
          typeof input.destination !== 'number' || !Number.isSafeInteger(input.destination)) return null;
      const step = stepDungeon(dungeon, { id: dungeon.id, depth: dungeon.depth, revision: dungeon.revision, destination: input.destination });
      if (!step.ok) return null;
      dungeon = step.state;
    } else if (hasShape(input, ['type', 'decision']) && input.type === 'combat') {
      if (!isPlainRecord(input.decision) || input.decision.type === 'reload') return null;
      decisions.push(input.decision);
    } else if (hasShape(input, ['type', 'atCommand']) && input.type === 'reload') {
      decisions.push(input);
    } else return null;
  }
  const source = dungeonBattle(dungeon);
  if (!source || !dungeon.activeBattle) return null;
  const progress: RankedDungeonReplayProgress = {
    dungeon, inputIndex: 0, decisionIndex: 0, battle: null, commands: 0, battles: [], reloads: [],
  };
  while (progress.inputIndex === 0) {
    if (advanceReplayCombat(progress, source, decisions)) return null;
  }
  return progress.dungeon.phase === 'ready' && progress.battles[0]?.outcome === 'playerWin' ? progress : null;
}

export function replayFirstRankedVictory(...args: Parameters<typeof replayFirstRankedProgress>) {
  return replayFirstRankedProgress(...args)?.dungeon ?? null;
}

export { issuedBattleLimit };

/** Internal synthetic continuation. Retain the first battle's stats index and command budget. */
export function replayIssuedRankedCombat(progress: RankedDungeonReplayProgress,
  encounter: NonNullable<ReturnType<typeof issuedEncounterEntry>>, decisions: readonly unknown[]) {
  const { source, entry, accept } = encounter;
  const index = progress.battles.length;
  if (!entry.activeBattle || index < 1 || index >= issuedBattleLimit || !decisions.length) return null;
  progress.dungeon = entry;
  while (progress.battles.length === index) {
    if (advanceReplayCombat(progress, source, decisions, accept)) return null;
  }
  const outcome = progress.battles[index]?.outcome;
  if (outcome === 'playerLoss' && progress.dungeon.phase === 'defeat') return progress.dungeon;
  return outcome === 'playerWin' && progress.dungeon.phase === 'ready' ? progress.dungeon : null;
}
