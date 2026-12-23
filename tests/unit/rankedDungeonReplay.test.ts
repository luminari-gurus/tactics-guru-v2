import { dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { openIssuedDungeonCombat } from '../../src/app/issuedDungeonCombat';
import { afterEach, assert, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BattleSession } from '../../src/app/BattleSession';
import { DungeonSession } from '../../src/app/DungeonSession';
import { dungeonBoundary, freshDungeon, stepDungeon, type DungeonItemCommand, type DungeonState } from '../../src/domain/dungeon';
import { ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY, type DungeonEncounterPolicy } from '../../src/domain/dungeonEncounters';
import { scoreRankedDungeon, type RankedDungeonAttempt, type RankedDungeonRuleset, type RankedDungeonScore } from '../../src/domain/rankedDungeon';
import { dungeonRunRecord } from '../../src/domain/runRecords';
import { dungeonProgressStats } from '../../src/domain/runStats';
import type { ReplayCommand } from '../../src/domain/types';
import type { RankedDungeonAdmission, RankedDungeonInput } from '../../src/domain/rankedDungeonAdmission';
import { replayFirstRankedVictory, verifyRankedDungeonReplay, type RankedDungeonReplayInput } from '../../src/domain/rankedDungeonReplay';
import { rankedDungeonRuleset, rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions';
import { digest, issuedCommitKey, RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';
import { replayIssuedFeatJournal, readIssuedFinish, recoverIssuedFinish } from '../../src/persistence/issuedFeatJournal';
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

const pick = Object.freeze({ earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' });

const journeys = [
  ['below first entitlement', skipVaultFixture],
  ['saved defeat', fixtureJson],
  ['blocked defeat then reload', fixtureJson],
  ['legacy reload marker', fixtureJson],
  ['v2 vault skipped', skipVaultFixture],
  ['v2 vault completed', clearVaultFixture],
] as const;

it.each(journeys)('replays pinned dungeon inputs with %s', async (mode, source) => {
  await runFixture(mode, source);
}, 60_000);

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

async function runFixture(mode: typeof journeys[number][0] | 'earned Second Wind', source: { runId: string }) {
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const fixture = JSON.parse(JSON.stringify(source).replaceAll(source.runId, runId)) as Fixture;
  expect(fixture.version).toBe(1);
  const pin = rankedDungeonRuleset(fixture.rulesetId);
  assert(pin);
  const original = pin.id === rankedDungeonV1.id;
  if (original) expect(fixture.encounterPolicy).toBe(ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY);
  const ruleset: RankedDungeonRuleset = { id: fixture.rulesetId, encounterPolicy: fixture.encounterPolicy };
  const playerId = 'aaabaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const attempt: RankedDungeonAdmission = {
    createdAt: 1, ruleset: { ...pin, opensAt: 0, closesAt: 2, finishBy: 3 },
    playerId, runId: fixture.runId, rulesetId: fixture.rulesetId, seed: fixture.seed, status: 'open',
  };
  const start = freshDungeon(fixture.runId, fixture.seed, fixture.encounterPolicy, true);
  const bytes = new Map<string, string>();
  const storage = fixtureStorage(bytes);
  const account = fixtureAccount(playerId);
  const recoverDefeat = mode === 'blocked defeat then reload' || mode === 'legacy reload marker';
  let blockWrites = false;
  const owner = () => new DungeonSession(freshDungeon('local', 0), createDungeonStorage(() => storage), null,
    () => 0, (write, unavailable) => {
      if (blockWrites) unavailable(true);
      else write();
    }, new RankedDungeonCapture(account, () => storage as Storage));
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
  const stateHash = original ? 'sha256:09d4686e40afb205bb22e5839c0fae64b1e2aeb2ffe6ff7d0b9629f3a785288d'
    : mode === 'v2 vault skipped' ? 'sha256:132f8686ffd29f2afb7f14d896555fe9e933ae777137cc19b5cbc0b1d0b6f9eb'
    : 'sha256:52144d922f3ba4a202d9a9079a51ce667ff3633e7b87cd4a3ba3c9919f005b07';
  expect(result).toMatchObject({ ok: true, score: fixture.expected.score, stateHash });
  const differentRuleset = original ? 'ranked-dungeon-v2' : rankedDungeonV1.id;
  expect(verifyRankedDungeonReplay(journal.finish.replay, { ...attempt, rulesetId: differentRuleset }, playerId))
    .toMatchObject({ ok: false, reason: 'attemptMismatch' });
  session.dispose();
}

describe('earned Second Wind', () => {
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

  it('replays the earned tier and rejects invalid choices, framing and expiry', () => {
    const { journal, runId, playerId, through } = fixture;
    const captured = JSON.parse(journal);
    const state: DungeonState = JSON.parse(fixture.victory);
    const earned = replayIssuedFeatJournal(journal, playerId, 2);
    const xp = state.party.find(hero => hero.heroId === 'fighter')?.xp;
    const choiceChunk = { runId, from: through, inputs: [{ type: 'feat', heroId: 'fighter', ...pick }] };
    const saved = { ...state, revision: state.revision + 1 };
    const selectedHead = { through: through + 1, digest: digest(saved) };
    expect(xp).toBe(70);
    assert(earned);
    expect(earned.state).toEqual(state);
    expect(earned.review.offer?.earnedTier).toBe(2);
    expect(earned.appendSecondWind(4)).toBeNull();
    const selected = earned.appendSecondWind(3);
    assert(selected);
    const committed = JSON.parse(selected);
    expect(committed.chunks.at(-1)).toEqual(choiceChunk);
    expect(committed.head).toEqual(selectedHead);
    expect(selected).toBe(fixture.selected);

    // Corrupt one invariant at a time using the otherwise valid journal.
    const reject = (name: string, malformed: unknown) =>
      expect(replayIssuedFeatJournal(JSON.stringify(malformed), playerId, 3), name).toBeNull();
    reject('wrong digest', { ...committed, head: { ...selectedHead, digest: digest(state) } });
    reject('wrong cursor', { ...committed, head: { ...selectedHead, through: selectedHead.through - 1 } });
    reject('discontinuous chunk', { ...committed,
      chunks: [...committed.chunks.slice(0, -1), { ...choiceChunk, from: choiceChunk.from + 1 }] });
    reject('duplicate terminal choice', { ...committed,
      head: { ...selectedHead, through: selectedHead.through + 1 },
      chunks: [...committed.chunks, { ...choiceChunk, from: selectedHead.through }] });
    // Keep the cursor contiguous and the digest equal to the unchosen victory;
    // rejecting this journal must depend on the misplaced choice, not framing.
    reject('nonterminal choice', { ...committed, head: { ...selectedHead, digest: digest(state) },
      chunks: [{ ...choiceChunk, from: 0 }, ...captured.chunks.map((chunk: { from: number }) =>
        ({ ...chunk, from: chunk.from + 1 }))] });

    expect(replayIssuedFeatJournal(selected, playerId, 4)).toBeNull();
  }, 60_000);

  function scenario() {
    const { playerId, runId, key, journal, selected } = fixture;
    const initial = new Map<string, string>(JSON.parse(fixture.initial));
    const bytes = new Map(initial);
    const storage = fixtureStorage(bytes);
    const account = fixtureAccount(playerId);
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

  it('refuses a journal in a separate store with identical primary bytes', async () => {
    const { initial, resume, choose, bytes } = scenario();
    const foreign = foreignStorage(initial);
    vi.stubGlobal('localStorage', foreign);
    const split = resume();
    expect(split.issuedFeatReview).toBeNull();
    expect(await choose(split)).toBe('stale');
    expect(foreign.setItem).not.toHaveBeenCalled();
    expect(bytes).toEqual(initial);
  }, 60_000);

  it.each(['checkpoint', 'flush'])('preserves the offer after a 500 ms %s', async (source) => {
    const { runId } = fixture;
    const { state, primary, resume, advance, bytes, key, journal, choose, selected } = scenario();
    const activeMs = state.stats!.activeMs + 500;
    if (source === 'checkpoint')
      expect(createDungeonStorage().clockCheckpoint(runId, primary, undefined, activeMs)).toBe(activeMs);
    const timed = resume();
    if (source === 'flush') {
      timed.setPlaytimeActive(true);
      advance();
    }
    await timed.flushPlaytime();
    expect(timed.hasUnsavedProgress).toBe(false);
    expect(timed.snapshot.stats?.activeMs).toBe(activeMs);
    expect(bytes.get(DUNGEON_KEYS.primary)).not.toBe(primary);
    expect(bytes.get(key)).toBe(journal);
    expect(timed.issuedFeatReview?.offer?.earnedTier, source).toBe(2);
    expect(await choose(timed)).toBe('saved');
    expect(bytes.get(key)).toBe(selected);
    expect(timed.issuedFeatReview).toEqual({ offer: null, pick });
  }, 60_000);

  it('refuses a clock save over replaced primary bytes', async () => {
    const { resume, advance, write, primary, choose, bytes, key, journal } = scenario();
    const staleClock = resume();
    staleClock.setPlaytimeActive(true);
    advance();
    write(DUNGEON_KEYS.primary, primary + ' ');
    await staleClock.flushPlaytime();
    expect(staleClock.hasUnsavedProgress).toBe(true);
    expect(await choose(staleClock)).toBe('stale');
    expect(bytes.get(DUNGEON_KEYS.primary)).toBe(primary + ' ');
    expect(bytes.get(key)).toBe(journal);
  }, 60_000);

  it('refuses a clock save when backup rotation changes the journal', async () => {
    const { resume, advance, storage, write, key, journal, choose, bytes, primary } = scenario();
    const interrupted = resume();
    interrupted.setPlaytimeActive(true);
    advance();
    storage.setItem = (name, value) => {
      write(name, value);
      if (name === DUNGEON_KEYS.backup) write(key, journal + ' ');
    };
    await interrupted.flushPlaytime();
    storage.setItem = write;
    expect(interrupted.hasUnsavedProgress).toBe(true);
    expect(await choose(interrupted)).toBe('stale');
    expect(bytes.get(DUNGEON_KEYS.primary)).toBe(primary);
    expect(bytes.get(key)).toBe(journal + ' ');
  }, 60_000);

  it('discards a Continue review changed during replay even after restoration', async () => {
    const { resume, write, primary } = scenario();
    const changed = resume((...args) => {
      const replay = replayIssuedFeatJournal(...args);
      write(DUNGEON_KEYS.primary, primary + ' ');
      return replay;
    });
    write(DUNGEON_KEYS.primary, primary);
    expect(changed.issuedFeatReview).toBeNull();
  }, 60_000);

  it.each(['provider', 'bytes'])('refuses a primary %s change before staging without writing the journal', async (change) => {
    const { initial, resume, write, primary, storage, choose } = scenario();
    const foreign = foreignStorage(initial);
    const handle = resume((...args) => {
      const replay = replayIssuedFeatJournal(...args);
      return replay && { ...replay, appendSecondWind(at) {
        const proposed = replay.appendSecondWind(at);
        if (change === 'provider') vi.stubGlobal('window', { localStorage: foreign });
        else write(DUNGEON_KEYS.primary, primary + ' ');
        return proposed;
      } };
    });
    expect(handle.issuedFeatReview?.offer?.earnedTier).toBe(2);
    const writes = vi.spyOn(storage, 'setItem');
    expect(await choose(handle)).toBe('refused');
    expect(writes).not.toHaveBeenCalled();
    expect(foreign.setItem).not.toHaveBeenCalled();
    expect(handle.issuedFeatReview).toBeNull();
    writes.mockRestore();
  }, 60_000);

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

  it.each(['retry', 'journal', 'primary', 'expired'])('freezes only a paired issued defeat (%s)', async fault => {
    const setup = await playElite(true);
    const { storage, write, bytes, key, selected, resume, clock, account } = setup;
    let { combat, continued } = setup;
    const { runId } = fixture;
    const primary = bytes.get(DUNGEON_KEYS.primary);
    const pending = () => readIssuedFinish(storage, account, runId);
    if (fault === 'retry') {
      storage.setItem = (name, value) => {
        if (name === DUNGEON_KEYS.primary) throw Error('primary unavailable');
        write(name, value);
      };
      expect(await combat.finish()).toBe('uncertain');
      expect(bytes.get(key)).toBe(selected);
      expect(bytes.get(DUNGEON_KEYS.primary)).toBe(primary);
      expect(pending()).toBeNull();
      storage.setItem = write;
      continued.dispose();
      ({ combat, continued } = continueElite(setup, true));
    }
    if (fault === 'expired') clock.mockReturnValue(4);
    storage.setItem = (name, value) => {
      write(name, value);
      if ((fault === 'journal' && name === key) || (fault === 'primary' && name === DUNGEON_KEYS.primary))
        throw Error('lost acknowledgement');
    };
    expect(await combat.finish()).toBe(fault === 'retry' ? 'saved' : fault === 'primary' ? 'uncertain' : 'refused');
    storage.setItem = write;
    const frozen = new Map(bytes);
    expect(await combat.finish()).toBe('refused');
    continued.dispose();
    clock.mockReturnValue(5);
    if (fault === 'expired' || fault === 'journal') {
      expect(resume().issuedFeatReview).toBeNull();
      expect(bytes.get(DUNGEON_KEYS.primary)).toBe(primary);
      expect(bytes.get(key) === selected).toBe(fault === 'expired');
      expect(pending()).toBeNull();
    } else {
      // Defeated saves are inspected, never resumable through Continue.
      const saved = createDungeonStorage().inspect().primary;
      assert(saved.status === 'valid');
      const terminal = saved.state;
      expect(terminal.phase).toBe('defeat');
      expect(dungeonProgressStats(terminal)).toEqual({ battlesWon: 1, floorsCleared: 0 });
      expect(terminal.party.find(hero => hero.heroId === 'fighter')?.xp).toBe(70);
      expect(terminal.floors[0].loot?.some(item => item.cell === 267)).toBeFalsy();
      const finish = pending();
      assert(finish);
      expect(finish).toMatchObject({ at: 3, status: 'pending' });
      expect(readIssuedFinish(storage, { ...account, rankedOwner: 'different' }, runId)).toBeNull();
      expect(pending()).toEqual(finish);
      if (fault === 'primary') {
        expect(bytes.has(issuedCommitKey(key))).toBe(false);
        const { source, ...legacy } = JSON.parse(bytes.get(key)!);
        write(key, JSON.stringify(legacy));
        expect(pending()).toEqual(finish);
        write(key, frozen.get(key)!);
      }
    }
    expect(bytes).toEqual(frozen);
  }, 60_000);

  it('protects a staged defeat through disposal and Continue with pending playtime', async () => {
    const { combat, continued, advance, storage, write, key, bytes, account, selected, resume } = await playElite(true);
    const { runId } = fixture;
    const { admission } = JSON.parse(selected);
    const primary = bytes.get(DUNGEON_KEYS.primary)!;
    continued.setPlaytimeActive(true);
    advance();
    storage.setItem = (name, value) => {
      write(name, value);
      if (name === key) throw Error('lost terminal journal acknowledgement');
    };
    expect(await combat.finish()).toBe('refused');
    storage.setItem = write;
    const staged = bytes.get(key)!;
    expect(JSON.parse(staged).source).toBe(primary);
    const before = continued.snapshot.stats!.activeMs;
    continued.dispose();
    // Queue behind the disposal save even though the disposed handle no longer flushes.
    await new Promise<void>((resolve, reject) => serializeBrowserDungeonWrite(resolve, reject));
    expect(continued.snapshot.stats!.activeMs).toBe(before + 500);
    expect(bytes.get(DUNGEON_KEYS.primary)).toBe(primary);
    const reopened = resume();
    expect(reopened.snapshot.stats!.activeMs).toBe(before + 500);
    await reopened.flushPlaytime();
    expect(reopened.issuedFeatReview).toBeNull();
    expect(bytes.get(DUNGEON_KEYS.primary)).toBe(primary);
    expect(bytes.get(key)).toBe(staged);
    expect(readIssuedFinish(storage, account, runId)).toBeNull();
    expect(await recoverIssuedFinish(account, runId, admission)).toBe(true);
    expect(createDungeonStorage().inspect().primary).toMatchObject({
      status: 'valid', state: { phase: 'defeat', stats: { activeMs: before + 500 } },
    });
    const frozen = new Map(bytes);
    expect(await recoverIssuedFinish(account, runId, admission)).toBe(true);
    expect(bytes).toEqual(frozen);
  }, 60_000);

  it('rolls a journal-only defeat forward once from the exact spent checkpoint', async () => {
    const { combat, continued, storage, write, key, bytes, account, selected, resume, clock } = await playElite(true);
    const { runId } = fixture;
    const { admission } = JSON.parse(selected);
    const retry = () => recoverIssuedFinish(account, runId, admission);
    const primary = bytes.get(DUNGEON_KEYS.primary)!;
    storage.setItem = (name, value) => {
      write(name, value);
      if (name === key) throw Error('stage landed');
    };
    expect(await combat.finish()).toBe('refused');
    continued.dispose();
    storage.setItem = write;
    expect(resume().issuedFeatReview).toBeNull();
    expect(readIssuedFinish(storage, account, runId)).toBeNull();
    const staged = bytes.get(key)!;
    const { source, ...legacy } = JSON.parse(staged);
    expect(source).toBe(primary);
    write(key, JSON.stringify(legacy));
    expect(await retry()).toBe(false);
    write(key, staged);
    write(DUNGEON_KEYS.primary, primary + ' ');
    expect(await retry()).toBe(false);
    write(DUNGEON_KEYS.primary, primary);
    expect(await recoverIssuedFinish(account, runId, { ...admission, createdAt: 0 })).toBe(false);
    clock.mockReturnValue(4);
    expect(await retry()).toBe(false);
    clock.mockReturnValue(3);
    storage.setItem = (name, value) => {
      if (name === DUNGEON_KEYS.primary) throw Error('no space');
      write(name, value);
    };
    expect(await retry()).toBe(false);
    expect(bytes.get(DUNGEON_KEYS.primary)).toBe(primary);
    expect(bytes.get(issuedCommitKey(key))).toBeUndefined();
    storage.setItem = write;
    expect(await retry()).toBe(true);
    const saved = createDungeonStorage().inspect().primary;
    assert(saved.status === 'valid');
    expect(saved.state.phase).toBe('defeat');
    expect(bytes.get(issuedCommitKey(key))).toBe(staged);
    const frozen = new Map(bytes);
    expect(await retry()).toBe(true);
    expect(bytes).toEqual(frozen);
  }, 60_000);

  it.each(['saved', 'refused', 'lost'])('retains only exact evidence after replacement (commit %s)', async fault => {
    const { combat, continued, storage, write, key, bytes, account, selected, resume, clock, journal, primary: victoryPrimary } = await playElite(true);
    const { runId } = fixture;
    const { admission } = JSON.parse(selected);
    const commit = issuedCommitKey(key);
    const primary = bytes.get(DUNGEON_KEYS.primary)!;
    storage.setItem = (name, value) => {
      if (name === commit && fault === 'refused') throw Error('no space');
      write(name, value);
      if (name === commit && fault === 'lost') throw Error('lost commit acknowledgement');
    };
    expect(await combat.finish()).toBe(fault === 'saved' ? 'saved' : 'uncertain');
    continued.dispose();
    storage.setItem = write;
    const pending = () => readIssuedFinish(storage, account, runId);
    const finish = pending();
    assert(finish);
    clock.mockReturnValue(5);
    if (fault === 'refused') expect(bytes.has(commit)).toBe(false);
    else expect(bytes.get(commit)).toBe(bytes.get(key));
    expect(await recoverIssuedFinish(account, runId, admission)).toBe(true);
    const saves = createDungeonStorage();
    expect(saves.replace(saves.inspect(), freshDungeon('replacement', 7)).ok).toBe(true);
    expect(pending()).toEqual(finish);
    expect(readIssuedFinish(storage, { ...account, rankedNamespace: 'elsewhere' }, runId)).toBeNull();
    const frozen = new Map(bytes);
    expect(await recoverIssuedFinish(account, runId, admission)).toBe(true);
    expect(bytes).toEqual(frozen);
    if (fault !== 'saved') return;
    const text = bytes.get(key)!;
    bytes.delete(commit);
    expect(pending()).toBeNull();
    expect(await recoverIssuedFinish(account, runId, admission)).toBe(false);
    write(commit, text + ' ');
    expect(pending()).toBeNull();
    write(commit, text);
    write(dungeonEndKey(runId), '1');
    expect(pending()).toBeNull();
    bytes.delete(dungeonEndKey(runId));
    const altered = JSON.parse(text);
    altered.admission.ruleset.id = rankedDungeonV1.id;
    write(key, JSON.stringify(altered));
    write(commit, JSON.stringify(altered));
    expect(pending()).toBeNull();
    write(commit, text);
    write(key, journal);
    write(DUNGEON_KEYS.primary, victoryPrimary);
    clock.mockReturnValue(3);
    expect(resume().issuedFeatReview).toBeNull();
    write(key, selected);
    write(DUNGEON_KEYS.primary, primary);
    expect(resume().issuedFeatReview).toBeNull();
  }, 60_000);

  it('reopens an earned pick after close and saves the replayed elite victory', async () => {
    const { combat, continued, pickup, path, elite, bytes, key, selected, resume, choose, clock } = await playElite();
    expect(await combat.finish()).toBe('saved');
    expect(await combat.finish()).toBe('refused');
    const victory = continued.snapshot;
    continued.dispose();
    const text = bytes.get(key)!;
    const committed = JSON.parse(text);
    expect(committed.chunks.slice(0, -1)).toEqual(JSON.parse(selected).chunks);
    expect(committed.chunks.at(-1)).toEqual({ runId: fixture.runId, from: fixture.through + 1, inputs: [
      ...[...pickup.cells, ...path.cells].map(destination => ({ type: 'walk', destination })),
      ...elite.decisions.map(decision => ({ type: 'combat', decision })),
    ] });
    expect(replayIssuedFeatJournal(JSON.stringify({ ...committed,
      admission: { ...committed.admission, createdAt: 2 } }), fixture.playerId, 3)).toBeNull();
    expect(dungeonProgressStats(victory).battlesWon).toBe(2);
    expect(victory.party.find(hero => hero.heroId === 'fighter')).toMatchObject({ xp: 125, level: 2 });
    expect(victory.floors[0].loot?.at(-1)).toMatchObject({ cell: 267, remaining: 1 });
    const verify = vi.fn(replayIssuedFeatJournal);
    const reopened = resume(verify);
    expect(verify).toHaveBeenCalledWith(text, fixture.playerId, 3);
    expect(verify.mock.results[0].value?.state).toEqual(victory);
    expect(reopened.snapshot).toEqual(victory);
    expect(reopened.issuedFeatReview).toEqual({ offer: null, pick });
    expect(await choose(reopened)).toBe('stale');
    clock.mockReturnValue(4);
    expect(resume().issuedFeatReview).toBeNull();
    expect(replayIssuedFeatJournal(text, fixture.playerId, 4)).toBeNull();
  }, 60_000);

  it.each(['journal', 'primary'])('recovers only a paired elite victory after lost %s acknowledgement', async slot => {
    const { combat, continued, storage, write, bytes, key, selected, resume, choose } = await playElite();
    const checkpoint = continued.snapshot;
    const primary = bytes.get(DUNGEON_KEYS.primary);
    const stop = slot === 'journal' ? key : DUNGEON_KEYS.primary;
    storage.setItem = (name, value) => {
      write(name, value);
      if (name === stop) throw Error('lost victory acknowledgement');
    };
    expect(await combat.finish()).toBe(slot === 'journal' ? 'refused' : 'uncertain');
    storage.setItem = write;
    const interrupted = new Map(bytes);
    expect(bytes.get(key)).not.toBe(selected);
    expect(await combat.finish()).toBe('refused');
    continued.dispose();

    // Inspect the canonical replay already performed by fresh Continue.
    const verify = vi.fn(replayIssuedFeatJournal);
    const reopened = resume(verify);
    expect(verify).toHaveBeenCalledWith(interrupted.get(key), fixture.playerId, 3);
    const result = verify.mock.results[0];
    assert(result.type === 'return' && result.value);
    const victory = result.value.state;
    expect(dungeonProgressStats(victory).battlesWon).toBe(2);
    expect(victory.party.find(hero => hero.heroId === 'fighter')?.xp).toBe(125);
    expect(victory.floors[0].loot?.filter(item => item.cell === 267)).toMatchObject([{ remaining: 1 }]);
    if (slot === 'journal') {
      expect(bytes.get(DUNGEON_KEYS.primary)).toBe(primary);
      expect(reopened.snapshot).toEqual(checkpoint);
      expect(reopened.issuedFeatReview).toBeNull();
    } else {
      expect(reopened.snapshot).toEqual(victory);
      expect(reopened.issuedFeatReview).toEqual({ offer: null, pick });
    }
    expect(await choose(reopened)).toBe('stale');
    expect(bytes).toEqual(interrupted);
  }, 60_000);

  it('refuses a completed elite victory queued through expiry without advancing either store', async () => {
    const { combat, bytes, clock } = await playElite();
    const before = new Map(bytes);
    const queued = combat.finish();
    clock.mockReturnValue(4);
    expect(await queued).toBe('stale');
    expect(bytes).toEqual(before);
  }, 60_000);

  it('rejects a walk alone after the choice even with its matching digest', () => {
    const held = replayIssuedFeatJournal(fixture.selected, fixture.playerId, 3);
    assert(held);
    const { id, depth, revision } = held.state;
    const step = stepDungeon(held.state, { id, depth, revision, destination: 85 });
    assert(step.ok);
    expect(held.appendEncounter(3, [{ type: 'walk', destination: 85 }], digest(step.state))).toBeNull();
  }, 60_000);

  it('serializes competing confirmations and restores both backup generations without a second spend', async () => {
    const { resume, choose, locks, bytes, key, selected, account, state } = scenario();
    const saved = { ...state, revision: state.revision + 1 };
    const first = resume(), stale = resume();
    expect(first.issuedFeatReview?.offer?.earnedTier).toBe(2);
    expect(await Promise.all([choose(first), choose(stale)])).toEqual(['saved', 'stale']);
    expect(locks.slice(0, 2)).toEqual([DUNGEON_KEYS.primary + ':writer', DUNGEON_KEYS.primary]);
    expect(bytes.get(key)).toBe(selected);
    const local = new RankedDungeonCapture(account);
    local.admitIssuedFeatsTestOnly(issuedRankedDungeonFeats);
    local.attach(saved);
    expect(local.reviewIssuedFeat(saved)).toBeNull();
    const continued = resume();
    expect(continued.snapshot).toEqual(saved);
    expect(continued.issuedFeatReview).toEqual({ offer: null, pick });
    expect(await choose(continued)).toBe('stale');
    expect(continued.continue(continued.inspect(), 'backup')).toBe(true);
    expect(continued.snapshot).toEqual(state);
    expect(await choose(continued)).toBe('stale');
    expect(await continued.save()).toBe(true);
    const older = resume();
    expect(older.snapshot).toEqual(state);
    expect(older.issuedFeatReview).toBeNull();
    expect(await choose(older)).toBe('stale');
    expect(older.continue(older.inspect(), 'backup')).toBe(true);
    expect(await older.save()).toBe(true);
    expect(resume().issuedFeatReview).toEqual({ offer: null, pick });
    expect(bytes.get(key)).toBe(selected);
  }, 60_000);

  it('rolls back a failed primary and retries on a fresh Continue', async () => {
    const { resume, storage, write, choose, bytes, key, journal, selected } = scenario();
    const retry = resume();
    storage.setItem = (name, value) => {
      if (name === DUNGEON_KEYS.primary) throw Error('interrupted');
      write(name, value);
    };
    expect(await choose(retry)).toBe('uncertain');
    expect(bytes.get(key)).toBe(journal);
    storage.setItem = write;
    expect(await choose(resume())).toBe('saved');
    expect(bytes.get(key)).toBe(selected);
  }, 60_000);

  it.each(['journal', 'primary'])('keeps the tier closed after lost %s acknowledgement', async (slot) => {
    const { key, storage, write, choose, resume, bytes, selected } = scenario();
    const stop = slot === 'journal' ? key : DUNGEON_KEYS.primary;
    storage.setItem = (name, value) => {
      write(name, value);
      if (name === stop) throw Error('lost acknowledgement');
    };
    expect(await choose(resume())).not.toBe('saved');
    storage.setItem = write;
    const recovery = resume();
    expect(recovery.issuedFeatReview).toEqual(stop === key ? null : { offer: null, pick });
    expect(await choose(recovery)).toBe('stale');
    expect(bytes.get(key)).toBe(selected);
  }, 60_000);

  it('keeps the committed journal when the provider changes after publication', async () => {
    const { resume, storage, initial, write, choose, bytes, key, selected } = scenario();
    const swapped = resume();
    const replacement = { ...storage, getItem: (name: string) => initial.get(name) ?? null };
    storage.setItem = (name, value) => {
      write(name, value);
      if (name === DUNGEON_KEYS.primary) vi.stubGlobal('window', { localStorage: replacement });
    };
    expect(await choose(swapped)).toBe('uncertain');
    expect(bytes.get(key)).toBe(selected);
    storage.setItem = write;
    vi.stubGlobal('window', { localStorage: storage });
    expect(resume().issuedFeatReview?.pick).toEqual(pick);
  }, 60_000);

  it('refuses confirmation queued through the deadline', async () => {
    const { resume, choose, clock, bytes, initial } = scenario();
    const expired = resume();
    const pending = choose(expired);
    clock.mockReturnValue(4);
    expect(await pending).toBe('stale');
    expect(bytes).toEqual(initial);
  }, 60_000);

  it('refuses confirmation after journal replacement', async () => {
    const { resume, write, key, journal, choose, bytes } = scenario();
    const replaced = resume();
    write(key, journal + ' ');
    expect(await choose(replaced)).toBe('stale');
    expect(bytes.get(key)).toBe(journal + ' ');
  }, 60_000);

  it('preserves a replacement journal during backup rotation', async () => {
    const { storage, write, key, choose, resume, bytes, initial } = scenario();
    storage.setItem = (name, value) => {
      write(name, value);
      if (name === DUNGEON_KEYS.backup) write(key, 'replacement');
    };
    expect(await choose(resume())).toBe('uncertain');
    expect(bytes.get(key)).toBe('replacement');
    expect(bytes.get(DUNGEON_KEYS.primary)).toBe(initial.get(DUNGEON_KEYS.primary));
  }, 60_000);
});
