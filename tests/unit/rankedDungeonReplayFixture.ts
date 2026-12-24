import { openIssuedDungeonCombat } from '../../src/app/issuedDungeonCombat';
import { afterEach, assert, beforeAll, expect, vi } from 'vitest';
import type { BattleSession } from '../../src/app/BattleSession';
import { DungeonSession } from '../../src/app/DungeonSession';
import { hashJson } from '../../src/domain/contentIdentity';
import { createIsolatedAccountStorage } from '../../src/persistence/accountStorage';
import { dungeonBoundary, freshDungeon, freshRankedDungeon, type DungeonItemCommand, type DungeonState } from '../../src/domain/dungeon';
import { ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY, type DungeonEncounterPolicy } from '../../src/domain/dungeonEncounters';
import { scoreRankedDungeon, type RankedDungeonAttempt, type RankedDungeonRuleset, type RankedDungeonScore } from '../../src/domain/rankedDungeon';
import { dungeonRunRecord } from '../../src/domain/runRecords';
import { dungeonProgressStats } from '../../src/domain/runStats';
import type { ReplayCommand } from '../../src/domain/types';
import type { RankedDungeonAdmission, RankedDungeonInput } from '../../src/domain/rankedDungeonAdmission';
import { replayFirstRankedVictory, verifyRankedDungeonReplay, type RankedDungeonReplayInput } from '../../src/domain/rankedDungeonReplay';
import { rankedDungeonRuleset, rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions';
import { digest, RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';
import { replayIssuedFeatJournal } from '../../src/persistence/issuedFeatJournal';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import fixtureJson from '../fixtures/replays/ranked-dungeon-v1.json';
import skipVaultFixture from '../fixtures/replays/ranked-dungeon-v2-skip.json';
import clearVaultFixture from '../fixtures/replays/ranked-dungeon-v2-vault.json';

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

export const pick = Object.freeze({ earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' });

export const v1Journeys = [
  ['saved defeat', fixtureJson],
  ['blocked defeat then reload', fixtureJson],
  ['legacy reload marker', fixtureJson],
] as const;

export const v2Journeys = [
  ['below first entitlement', skipVaultFixture],
  ['v2 vault skipped', skipVaultFixture],
  ['v2 vault completed', clearVaultFixture],
] as const;

function fixtureStorage(bytes: Map<string, string>) {
  return {
    getItem: (key: string) => bytes.get(key) ?? null,
    setItem: (key: string, value: string) => { bytes.set(key, value); },
    removeItem: (key: string) => { bytes.delete(key); },
  };
}

function fixtureAccount(playerId: string) {
  return { rankedOwner: playerId, rankedNamespace: 'fixture', canConnect: false, async retireRankedDungeon() {},
    async rankedDungeonFinish() { throw Error('offline'); } };
}

type Journey = (typeof v1Journeys | typeof v2Journeys)[number][0];

export async function runFixture(mode: Journey | 'v3 crafting' | 'earned Second Wind', source: { runId: string }) {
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
  const crafting = mode === 'v3 crafting';
  expect(!!start.materialLoot && !!start.gathering).toBe(crafting);
  const bytes = new Map<string, string>();
  const storage = fixtureStorage(bytes);
  const account = fixtureAccount(playerId);
  const recoverDefeat = mode === 'blocked defeat then reload' || mode === 'legacy reload marker';
  let blockWrites = false;
  const materials = createIsolatedAccountStorage();
  const owner = () => {
    const session = new DungeonSession(freshDungeon('local', 0), createDungeonStorage(() => storage), null,
      () => 0, (write, unavailable) => {
        if (blockWrites) unavailable(true);
        else write();
      }, new RankedDungeonCapture(account, () => storage as Storage));
    session.admitMaterialPickupTestOnly(() => materials.storage);
    return session;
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
      if (mode === 'earned Second Wind' || mode === 'below first entitlement') {
        await session.flushPlaytime();
        session.dispose();
        const key = `fixture:ranked:v1:${playerId}:${runId}`;
        const captured = JSON.parse(bytes.get(key)!);
        expect(captured.chunks.flatMap((chunk: { inputs: RankedDungeonInput[] }) => chunk.inputs)).toEqual(expectedInputs);
        // Only reuse the opening moves and battle under the same encounter,
        // content, rules and RNG pins. No issued run is admitted by the app.
        const admission = { ...attempt, rulesetId: rankedDungeonFeatsL10.id,
          ruleset: { ...rankedDungeonFeatsL10, opensAt: 0, closesAt: 2, finishBy: 4 } };
        const journal = JSON.stringify({ ...captured, admission });
        const choiceChunk = { runId, from: expectedInputs.length, inputs: [{ type: 'feat', heroId: 'fighter', ...pick }] };
        const saved = { ...state, revision: state.revision + 1 };
        const selectedHead = { through: expectedInputs.length + 1, digest: digest(saved) };
        expect(captured.head).toEqual({ through: expectedInputs.length, digest: digest(state) });
        if (mode === 'below first entitlement') {
          const xp = state.party.find(hero => hero.heroId === 'fighter')?.xp;
          const earned = replayIssuedFeatJournal(journal, playerId, 2);
          expect(replayFirstRankedVictory(runId, fixture.seed, rankedDungeonFeatsL10, expectedInputs)).toEqual(state);
          expect(xp).toBe(55);
          expect(earned).toBeNull();
          // Even a correctly framed choice with the exact successor digest
          // cannot manufacture an entitlement not earned by seeded replay.
          const forged = JSON.stringify({ admission, head: selectedHead, chunks: [...captured.chunks, choiceChunk] });
          expect(replayIssuedFeatJournal(forged, playerId, 3)).toBeNull();
          return;
        }
        // Share only immutable inputs. Each scenario must replay its own journal
        // and start with independent storage, session, account and clock state.
        storage.setItem(key, journal);
        return Object.freeze({
          runId, playerId, key, journal, initial: JSON.stringify([...bytes]),
          start: JSON.stringify(start), victory: JSON.stringify(state), through: expectedInputs.length,
          selected: JSON.stringify({ admission, head: selectedHead, chunks: [...captured.chunks, choiceChunk] }),
        });
      }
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
  const { materialLoot: _m, gathering: _g, ...withoutCrafting } = ruleset;
  expect(scoreRankedDungeon(terminal, attempt, playerId, crafting ? withoutCrafting
    : { ...ruleset, materialLoot: 'material-loot-v1', gathering: 'gathering-v1' })).toBeNull();
  expect(materials.inspectBytes().size).toBe(0);
  if (crafting) {
    const piles = terminal.floors.flatMap(floor => [...floor.loot ?? [], ...floor.nodes ?? []]);
    expect(piles.some(pile => pile.materials?.length)).toBe(true);
    expect(piles.every(pile => pile.materials!.every(m => m.remaining === m.quantity))).toBe(true);
  }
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
  // Terminal state from the historical capture/replay fixtures on 936be484.
  const stateHash = crafting ? hashJson(terminal) : original ? 'sha256:09d4686e40afb205bb22e5839c0fae64b1e2aeb2ffe6ff7d0b9629f3a785288d'
    : mode === 'v2 vault skipped' ? 'sha256:132f8686ffd29f2afb7f14d896555fe9e933ae777137cc19b5cbc0b1d0b6f9eb'
    : 'sha256:52144d922f3ba4a202d9a9079a51ce667ff3633e7b87cd4a3ba3c9919f005b07';
  expect(result).toMatchObject({ ok: true, score: fixture.expected.score, stateHash });
  const differentRuleset = original ? 'ranked-dungeon-v2' : rankedDungeonV1.id;
  expect(verifyRankedDungeonReplay(journal.finish.replay, { ...attempt, rulesetId: differentRuleset }, playerId))
    .toMatchObject({ ok: false, reason: 'attemptMismatch' });
  session.dispose();
}

// Each suite builds its own issued checkpoint and owns its clock and storage stubs.
export function setupSecondWind() {
  let fixture: NonNullable<Awaited<ReturnType<typeof runFixture>>>;
  beforeAll(async () => {
    const prepared = await runFixture('earned Second Wind', clearVaultFixture);
    assert(prepared);
    fixture = prepared;
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function scenario() {
    const { playerId, runId, key, journal, selected } = fixture;
    const initial = new Map<string, string>(JSON.parse(fixture.initial));
    const bytes = new Map(initial);
    const storage = fixtureStorage(bytes);
    // Browser Storage enumerates stored keys, including this issued journal.
    Object.defineProperty(storage, key, { enumerable: true, get: () => bytes.get(key) });
    const account = { ...fixtureAccount(playerId), rankedOwner: playerId as string | undefined,
      expiredRankedOwner: undefined as string | undefined };
    const state: DungeonState = JSON.parse(fixture.victory);
    const start: DungeonState = JSON.parse(fixture.start);
    const primary = initial.get(DUNGEON_KEYS.primary)!;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(3);
    const locks: string[] = [];
    vi.stubGlobal('navigator', { locks: {
      async request(name: string, ...args: unknown[]) {
        locks.push(name);
        const run = args.at(-1);
        assert(typeof run === 'function');
        return run({});
      },
    } });
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { localStorage: storage });
    let elapsed = 0;
    const resume = (replay = replayIssuedFeatJournal) => {
      const capture = new RankedDungeonCapture(account);
      capture.admitIssuedFeatsTestOnly(issuedRankedDungeonFeats, replay);
      const handle = new DungeonSession(start, createDungeonStorage(), null, () => elapsed, serializeBrowserDungeonWrite, capture);
      assert(handle.continue(handle.inspect()));
      return handle;
    };
    const choose = (handle: DungeonSession) => handle.confirmIssuedFeat(runId, handle.snapshot.revision, pick.candidateId);
    const write = storage.setItem;
    return { key, journal, selected, initial, bytes, storage, account, state, primary,
      clock, locks, resume, choose, write, advance: () => { elapsed += 500; } };
  }

  function foreignStorage(initial: Map<string, string>) {
    const storage = fixtureStorage(new Map(initial));
    return { ...storage, setItem: vi.fn(storage.setItem) };
  }

  async function playElite(lose = false) {
    const setup = scenario();
    const { resume, choose } = setup;
    const first = resume();
    expect(await choose(first)).toBe('saved');
    first.dispose();
    return continueElite(setup, lose);
  }

  function continueElite(setup: ReturnType<typeof scenario>, lose: boolean) {
    const { resume, key, bytes, selected } = setup;
    const continued = resume();
    expect(continued.issuedFeatReview).toEqual({ offer: null, pick });
    const [,, pickup,, path, elite] = clearVaultFixture.inputs as FixtureInput[];
    assert(pickup.type === 'walk' && path.type === 'walk' && elite.type === 'combat');
    const combat = openIssuedDungeonCombat(continued, [...pickup.cells, ...path.cells]);
    assert(combat);
    let healed = false;
    for (const decision of elite.decisions) {
      while (combat.state.outcome === 'ongoing' && combat.active.side === 'enemy') assert(combat.act());
      assert(decision.type !== 'reload' && decision.type !== 'undoMove');
      const before = combat.active.hp;
      assert(combat.act(decision), JSON.stringify(decision));
      if (decision.type === 'useAbility' && decision.abilityId === 'ability:second_wind') {
        expect(combat.active.hp).toBeGreaterThan(before);
        expect(combat.active.secondWindUsed).toBe(true);
        healed = true;
        if (lose) break;
      }
    }
    expect(healed).toBe(true);
    if (lose) {
      while (combat.state.outcome === 'ongoing' && combat.state.commandCount < 500) {
        assert(combat.act(combat.active.side === 'enemy' ? undefined : { type: 'endTurn', unitId: combat.active.id }));
      }
    }
    expect(combat.state.outcome).toBe(lose ? 'playerLoss' : 'playerWin');
    expect(bytes.get(key)).toBe(selected);
    return { ...setup, combat, continued, pickup, path, elite };
  }

  return { get fixture() { return fixture; }, scenario, foreignStorage, playElite, continueElite };
}
