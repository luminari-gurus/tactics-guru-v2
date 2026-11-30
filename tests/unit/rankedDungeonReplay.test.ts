import { assert, expect, it } from 'vitest';
import type { BattleSession } from '../../src/app/BattleSession';
import { DungeonSession } from '../../src/app/DungeonSession';
import { dungeonBoundary, freshDungeon, type DungeonItemCommand, type DungeonState } from '../../src/domain/dungeon';
import { ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY, type DungeonEncounterPolicy } from '../../src/domain/dungeonEncounters';
import { scoreRankedDungeon, type RankedDungeonAttempt, type RankedDungeonRuleset, type RankedDungeonScore } from '../../src/domain/rankedDungeon';
import { dungeonRunRecord } from '../../src/domain/runRecords';
import { dungeonProgressStats } from '../../src/domain/runStats';
import type { ReplayCommand } from '../../src/domain/types';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
import fixtureJson from '../fixtures/replays/ranked-dungeon-v1.json';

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

it('replays the pinned two-floor dungeon through defeat, including undo, backtracking, loot and a saved battle', async () => {
  const fixture = fixtureJson as Fixture;
  expect(fixture.version).toBe(1);
  expect(fixture.encounterPolicy).toBe(ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY);
  const ruleset: RankedDungeonRuleset = { id: fixture.rulesetId, encounterPolicy: fixture.encounterPolicy };
  const playerId = 'fixture-player';
  const attempt: RankedDungeonAttempt = {
    playerId, runId: fixture.runId, rulesetId: fixture.rulesetId, seed: fixture.seed, status: 'open',
  };
  const start = freshDungeon(fixture.runId, fixture.seed, fixture.encounterPolicy, true);
  const bytes = new Map<string, string>();
  const owner = () => new DungeonSession(start, createDungeonStorage(() => ({
    getItem: key => bytes.get(key) ?? null,
    setItem: (key, value) => { bytes.set(key, value); },
    removeItem: key => { bytes.delete(key); },
  })), null, () => 0);
  let session = owner();
  assert(await session.save());
  const battles = [], travel = [];
  let undos = 0, reloads = 0;
  for (const [index, input] of fixture.inputs.entries()) {
    if (input.type === 'walk') {
      for (const destination of input.cells) {
        const before = session.spatialBoundary;
        assert(await session.step({ ...before, destination }), `Input ${index}, walk to ${destination}: ${session.status}`);
        const after = session.snapshot;
        if (after.depth !== before.depth) travel.push({ from: before.depth, to: after.depth, ...dungeonProgressStats(after) });
      }
    } else if (input.type === 'item') {
      assert(await session.dispatch({ ...dungeonBoundary(session.snapshot), ...input.choice }), `Input ${index}: ${session.status}`);
    } else {
      expect(session.phase).toBe('battle');
      let battle = await session.startEncounter();
      assert(battle && !battle.resumed);
      for (const [decisionIndex, decision] of input.decisions.entries()) {
        advanceEnemies(battle);
        const boundary = `Input ${index}, combat decision ${decisionIndex}`;
        assert(battle.phase === 'player', boundary);
        if (decision.type === 'reload') {
          const checkpoint = session.snapshot;
          assert(checkpoint.activeBattle && checkpoint.activeBattle.commandCount > 0);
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
  expect(undos).toBe(1);
  expect(reloads).toBe(1);
  expect(travel).toEqual([
    { from: 1, to: 2, floorsCleared: 1, battlesWon: 3 },
    { from: 2, to: 1, floorsCleared: 1, battlesWon: 3 },
    { from: 1, to: 2, floorsCleared: 1, battlesWon: 3 },
  ]);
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
  await session.flushPlaytime();
  session.dispose();
}, 30_000);
