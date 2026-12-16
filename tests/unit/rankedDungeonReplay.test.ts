import { assert, expect, it } from 'vitest';
import type { BattleSession } from '../../src/app/BattleSession';
import { DungeonSession } from '../../src/app/DungeonSession';
import { dungeonBoundary, freshDungeon, freshRankedDungeon, type DungeonItemCommand, type DungeonState } from '../../src/domain/dungeon';
import { hashJson } from '../../src/domain/contentIdentity';
import { ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY, type DungeonEncounterPolicy } from '../../src/domain/dungeonEncounters';
import { scoreRankedDungeon, type RankedDungeonAttempt, type RankedDungeonRuleset, type RankedDungeonScore } from '../../src/domain/rankedDungeon';
import { dungeonRunRecord } from '../../src/domain/runRecords';
import { dungeonProgressStats } from '../../src/domain/runStats';
import type { ReplayCommand } from '../../src/domain/types';
import type { RankedDungeonAdmission, RankedDungeonInput } from '../../src/domain/rankedDungeonAdmission';
import { verifyRankedDungeonReplay, type RankedDungeonReplayInput } from '../../src/domain/rankedDungeonReplay';
import { rankedDungeonRuleset, rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions';
import { RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
import { createIsolatedAccountStorage } from '../../src/persistence/accountStorage';
import fixtureJson from '../fixtures/replays/ranked-dungeon-v1.json';
import skipVaultFixture from '../fixtures/replays/ranked-dungeon-v2-skip.json';
import clearVaultFixture from '../fixtures/replays/ranked-dungeon-v2-vault.json';
import craftingFixture from '../fixtures/replays/ranked-dungeon-v3-crafting.json';

type WithoutBoundary<T> = T extends unknown ? Omit<T, keyof ReturnType<typeof dungeonBoundary>> : never;
type FixtureInput =
  | { type: 'walk'; cells: readonly number[] }
  | { type: 'combat'; decisions: readonly (ReplayCommand | { type: 'reload' })[] }
  | { type: 'item'; choice: WithoutBoundary<DungeonItemCommand> };
interface Fixture {
  version: number;
  rulesetId: string;
  encounterPolicy: DungeonEncounterPolicy;
  runId: string;
  seed: number;
  inputs: readonly FixtureInput[];
  expected: {
    outcome: DungeonState['phase'];
    depth: number;
    score: RankedDungeonScore;
    battles: readonly (RankedDungeonScore & { depth: number; kind: string; outcome: string })[];
  };
}

function advanceEnemies(battle: BattleSession) {
  while (battle.phase === 'enemy') {
    const next = battle.nextEnemy();
    assert(next, battle.error ?? 'Enemy turn stalled');
    battle.finishPresentation(next.token);
  }
}

it.each([
  ['saved defeat', fixtureJson],
  ['blocked defeat then reload', fixtureJson],
  ['legacy reload marker', fixtureJson],
  ['v2 vault skipped', skipVaultFixture],
  ['v2 vault completed', clearVaultFixture],
  ['v3 crafting', craftingFixture],
] as const)('replays the pinned two-floor dungeon with %s', async (mode, source) => {
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const fixture = JSON.parse(JSON.stringify(source).replaceAll(source.runId, runId)) as Fixture;
  expect(fixture.version).toBe(1);
  const pin = rankedDungeonRuleset(fixture.rulesetId);
  assert(pin);
  const original = pin.id === rankedDungeonV1.id;
  if (original) expect(fixture.encounterPolicy).toBe(ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY);
  const ruleset: RankedDungeonRuleset = pin;
  const playerId = 'aaabaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const attempt: RankedDungeonAdmission = {
    createdAt: 1, ruleset: { ...pin, opensAt: 0, closesAt: 2, finishBy: 3 },
    playerId, runId: fixture.runId, rulesetId: fixture.rulesetId, seed: fixture.seed, status: 'open',
  };
  const start = freshRankedDungeon(fixture.runId, fixture.seed, pin);
  const crafting = 'materialLoot' in pin;
  expect(start.materialLoot !== undefined && start.gathering !== undefined).toBe(crafting);
  const bytes = new Map<string, string>();
  const storage = {
    getItem: (key: string) => bytes.get(key) ?? null,
    setItem: (key: string, value: string) => { bytes.set(key, value); },
    removeItem: (key: string) => { bytes.delete(key); },
  };
  const account = { rankedOwner: playerId, rankedNamespace: 'fixture', canConnect: false, async retireRankedDungeon() {},
    async rankedDungeonFinish() { throw Error('offline'); } };
  const recoverDefeat = mode === 'blocked defeat then reload' || mode === 'legacy reload marker';
  let blockWrites = false;
  const materials = createIsolatedAccountStorage();
  const owner = () => {
    const created = new DungeonSession(freshDungeon('local', 0), createDungeonStorage(() => storage), null,
      () => 0, (write, unavailable) => {
        if (blockWrites) unavailable(true);
        else write();
      }, new RankedDungeonCapture(account, () => storage as Storage));
    // Even with account storage available, a captured ranked run never claims materials.
    created.materialAccount = () => materials.storage;
    return created;
  };
  let session = owner();
  assert(await session.replace(session.inspect(), start.id, start.seed, attempt));
  expect(session.snapshot).toEqual(start);
  const battles = [], travel = [];
  const expectedInputs: RankedDungeonInput[] = [];
  let undos = 0, reloads = 0;
  for (const [index, input] of fixture.inputs.entries()) {
    if (input.type === 'walk') {
      for (const destination of input.cells) {
        expectedInputs.push({ type: 'walk', destination });
        const before = session.spatialBoundary;
        assert(await session.step({ ...before, destination }), `Input ${index}, walk to ${destination}: ${session.status}`);
        const after = session.snapshot;
        if (after.depth !== before.depth) travel.push({ from: before.depth, to: after.depth, ...dungeonProgressStats(after) });
      }
    } else if (input.type === 'item') {
      expectedInputs.push(input);
      assert(await session.dispatch({ ...dungeonBoundary(session.snapshot), ...input.choice }), `Input ${index}: ${session.status}`);
    } else {
      expect(session.phase).toBe('battle');
      let battle = await session.startEncounter();
      assert(battle && !battle.resumed);
      if (recoverDefeat && index === fixture.inputs.length - 1) blockWrites = true;
      for (const [decisionIndex, decision] of input.decisions.entries()) {
        advanceEnemies(battle);
        const boundary = `Input ${index}, combat decision ${decisionIndex}`;
        assert(battle.phase === 'player', boundary);
        if (decision.type === 'reload') {
          const checkpoint = session.snapshot;
          assert(checkpoint.activeBattle && checkpoint.activeBattle.commandCount > 0);
          const reload = { type: 'reload', atCommand: checkpoint.activeBattle.commandCount } as const;
          expectedInputs.push(reload);
          await session.flushPlaytime();
          session.dispose();
          session = owner();
          assert(session.continue(session.inspect(), 'primary'));
          expect(session.snapshot).toEqual(checkpoint);
          battle = await session.startEncounter();
          assert(battle?.resumed);
          reloads++;
          continue;
        }
        expectedInputs.push({ type: 'combat', decision });
        expect(decision.unitId).toBe(battle.active.id);
        const before = session.snapshot;
        if (decision.type !== 'undoMove') assert(battle.prepare(decision).ok, boundary);
        const accepted = decision.type === 'undoMove' ? battle.undoMove() : battle.confirm();
        assert(accepted, boundary);
        battle.finishPresentation(accepted.token);
        if (decision.type === 'undoMove') {
          expect(session.snapshot.stats!.movesTaken).toBe(before.stats!.movesTaken - 1);
          expect(battle.state.rng).toEqual(accepted.before.rng);
          undos++;
        }
      }
      advanceEnemies(battle);
      const completed = session.completedBattle as { selection: { kind: string } } | null;
      assert(completed && battle.state.outcome !== 'ongoing');
      const state = session.snapshot;
      battles.push({ depth: state.depth, kind: completed.selection.kind, outcome: battle.state.outcome, ...dungeonProgressStats(state) });
    }
    if (index < fixture.inputs.length - 1) expect(scoreRankedDungeon(session.snapshot, attempt, playerId, ruleset)).toBeNull();
  }
  expect(undos).toBe(original ? 1 : 0);
  expect(reloads).toBe(1);
  expect(travel).toEqual(original ? [
    { from: 1, to: 2, floorsCleared: 1, battlesWon: 3 },
    { from: 2, to: 1, floorsCleared: 1, battlesWon: 3 },
    { from: 1, to: 2, floorsCleared: 1, battlesWon: 3 },
  ] : [{ from: 1, to: 2, ...fixture.expected.score }]);
  expect(battles).toEqual(fixture.expected.battles);
  const terminal = session.snapshot;
  expect(terminal).toMatchObject({ phase: fixture.expected.outcome, depth: fixture.expected.depth });
  expect(scoreRankedDungeon(terminal, attempt, playerId, ruleset)).toEqual(fixture.expected.score);
  expect(dungeonRunRecord(terminal, 0)).toMatchObject({ outcome: 'defeat', ...fixture.expected.score });
  // An existing save without an issued ranked attempt still has its local record.
  expect(scoreRankedDungeon(terminal, null, playerId, ruleset)).toBeNull();
  for (const change of [
    { status: 'abandoned' }, { status: 'replaced' }, { status: 'finished' },
    { playerId: 'someone-else' }, { rulesetId: 'another-ruleset' }, { runId: 'replacement-run' }, { seed: fixture.seed + 1 },
  ] satisfies Partial<RankedDungeonAttempt>[]) {
    expect(scoreRankedDungeon(terminal, { ...attempt, ...change }, playerId, ruleset)).toBeNull();
  }
  expect(scoreRankedDungeon(terminal, attempt, null, ruleset)).toBeNull();
  expect(scoreRankedDungeon(terminal, attempt, playerId, { ...ruleset, encounterPolicy: 'legacy-fixed-v1' })).toBeNull();
  // Crafting flags are part of the ruleset: a v3 run never scores as v2, nor a v2 run as v3.
  const { materialLoot: _m, gathering: _g, ...withoutCrafting } = ruleset;
  expect(scoreRankedDungeon(terminal, attempt, playerId, crafting ? withoutCrafting
    : { ...ruleset, materialLoot: 'material-loot-v1', gathering: 'gathering-v1' })).toBeNull();
  expect(materials.inspectBytes().size).toBe(0);
  if (crafting) {
    // Materials stay on the ground during ranked runs, so the client state matches the replay.
    const piles = terminal.floors.flatMap(floor => [...floor.loot ?? [], ...floor.nodes ?? []]);
    expect(piles.some(pile => pile.materials?.length)).toBe(true);
    expect(piles.every(pile => pile.materials!.every(m => m.remaining === m.quantity))).toBe(true);
  }
  await session.flushPlaytime();
  const journalKey = `fixture:ranked:v1:${playerId}:${runId}`;
  if (recoverDefeat) {
    expect(session.hasUnsavedProgress).toBe(true);
    const incomplete = JSON.parse(bytes.get(journalKey)!);
    expect(incomplete.head.through).toBeLessThan(expectedInputs.length);
    expect(incomplete.finish).toBeUndefined();
    const pending = JSON.parse(JSON.stringify(session.pendingDefeat()));
    const frozen = pending.ranked.finish;
    if (mode === 'legacy reload marker') pending.ranked = {
      owner: playerId, head: incomplete.head, inputs: expectedInputs.slice(incomplete.head.through),
    };
    session.dispose();
    blockWrites = false;
    session = owner();
    assert(session.restoreDefeat(session.inspect(), runId, terminal.revision, pending));
    await session.flushPlaytime();
    expect(session.hasUnsavedProgress).toBe(false);
    const recovered = JSON.parse(bytes.get(journalKey)!).finish;
    if (mode === 'legacy reload marker') expect(recovered.replay).toBe(frozen.replay);
    else expect(recovered).toEqual(frozen);
  }
  const journal = JSON.parse(bytes.get(journalKey) ?? 'null');
  expect(journal.admission).toEqual(attempt);
  expect(journal.head.through).toBe(expectedInputs.length);
  expect(journal.finish).toMatchObject({ status: 'pending' });
  expect(journal.chunks).toEqual([]);
  const inputs = JSON.parse(journal.finish.replay).inputs as RankedDungeonReplayInput[];
  expect(inputs.flatMap((input): RankedDungeonInput[] => {
    if (input.type === 'walk') return input.cells.map(destination => ({ type: 'walk', destination }));
    if (input.type === 'combat') return input.decisions.map(decision => decision.type === 'reload'
      ? { type: 'reload', atCommand: decision.atCommand! } : { type: 'combat', decision });
    return [input];
  })).toEqual(expectedInputs);
  const result = verifyRankedDungeonReplay(journal.finish.replay, attempt, playerId);
  expect(result).toMatchObject({ ok: true, score: fixture.expected.score, stateHash: hashJson(terminal) });
  const differentRuleset = original ? 'ranked-dungeon-v2' : rankedDungeonV1.id;
  expect(verifyRankedDungeonReplay(journal.finish.replay, { ...attempt, rulesetId: differentRuleset }, playerId))
    .toMatchObject({ ok: false, reason: 'attemptMismatch' });
  session.dispose();
}, 60_000);
