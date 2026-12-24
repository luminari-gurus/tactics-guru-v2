import { assert, describe, expect, it, vi } from 'vitest';
import { stepDungeon, type DungeonState } from '../../src/domain/dungeon';
import { digest, RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { replayIssuedFeatJournal } from '../../src/persistence/issuedFeatJournal';
import { issuedRankedDungeonFeats } from '../../src/domain/rankedDungeonFeatPolicy';
import { pick, setupSecondWind } from './rankedDungeonReplayFixture';

describe('earned Second Wind', () => {
  const suite = setupSecondWind();
  const { scenario, foreignStorage } = suite;

  it('replays the earned tier and rejects invalid choices, framing and expiry', () => {
    const { journal, runId, playerId, through } = suite.fixture;
    const captured = JSON.parse(journal);
    const state: DungeonState = JSON.parse(suite.fixture.victory);
    const earned = replayIssuedFeatJournal(journal, playerId, 2);
    const xp = state.party.find(hero => hero.heroId === 'fighter')?.xp;
    const choiceChunk = { runId, from: through, inputs: [{ type: 'feat', heroId: 'fighter', ...pick }] };
    const saved = { ...state, revision: state.revision + 1 };
    const selectedHead = { through: through + 1, digest: digest(saved) };
    expect(xp).toBe(70);
    assert(earned);
    expect(earned.state).toEqual(state);
    expect(earned.review.offer?.earnedTier).toBe(2);
    expect(earned.appendChoice(4, pick.candidateId)).toBeNull();
    const selected = earned.appendChoice(3, pick.candidateId);
    assert(selected);
    const committed = JSON.parse(selected);
    expect(committed.chunks.at(-1)).toEqual(choiceChunk);
    expect(committed.head).toEqual(selectedHead);
    expect(selected).toBe(suite.fixture.selected);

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
    const { runId } = suite.fixture;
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

  it.each(['expired', 'signed out'])('saves ordinary playtime without authorizing an offer (%s)', async identity => {
    const { account, resume, choose, advance, bytes, key, journal, state } = scenario();
    if (identity === 'expired') account.expiredRankedOwner = account.rankedOwner;
    account.rankedOwner = undefined;
    const handle = resume();
    expect(handle.issuedFeatReview).toBeNull();
    expect(await choose(handle)).toBe('stale');
    handle.setPlaytimeActive(true);
    advance();
    await handle.flushPlaytime();
    expect(handle.hasUnsavedProgress).toBe(false);
    expect(createDungeonStorage().inspect().primary).toMatchObject({
      status: 'valid', state: { stats: { activeMs: state.stats!.activeMs + 500 } },
    });
    expect(bytes.get(key)).toBe(journal);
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
      return replay && { ...replay, appendChoice(at, candidateId) {
        const proposed = replay.appendChoice(at, candidateId);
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

  it('rejects a walk alone after the choice even with its matching digest', () => {
    const held = replayIssuedFeatJournal(suite.fixture.selected, suite.fixture.playerId, 3);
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
