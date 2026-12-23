import { assert, describe, expect, it } from 'vitest';
import { issuedCommitKey } from '../../src/persistence/rankedDungeonCapture';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';
import { readIssuedFinish, recoverIssuedFinish } from '../../src/persistence/issuedFeatJournal';
import { setupSecondWind } from './rankedDungeonReplayFixture';

describe('earned Second Wind', () => {
  const suite = setupSecondWind();
  const { playElite } = suite;

  it('protects a staged defeat through disposal and Continue with pending playtime', async () => {
    const { combat, continued, advance, storage, write, key, bytes, account, selected, resume } = await playElite(true);
    const { runId } = suite.fixture;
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
    const read = storage.getItem;
    function failNextRead(target: string) {
      storage.getItem = name => {
        if (name !== target) return read(name);
        storage.getItem = read;
        throw Error('transient storage failure');
      };
    }
    const pending = new Map(bytes);
    failNextRead(key);
    const interrupted = resume();
    expect(storage.getItem).toBe(read);
    expect(interrupted.issuedFeatReview).toBeNull();
    await interrupted.flushPlaytime();
    expect(bytes).toEqual(pending);
    interrupted.dispose();
    const reopened = resume();
    expect(reopened.snapshot.stats!.activeMs).toBe(before + 500);
    await reopened.flushPlaytime();
    expect(reopened.issuedFeatReview).toBeNull();
    expect(bytes.get(DUNGEON_KEYS.primary)).toBe(primary);
    expect(bytes.get(key)).toBe(staged);
    expect(readIssuedFinish(storage, account, runId)).toBeNull();
    const receipt = DUNGEON_KEYS.primary + ':pending-playtime';
    expect(bytes.has(receipt)).toBe(true);
    failNextRead(receipt);
    expect(await recoverIssuedFinish(account, runId, admission)).toBe(false);
    expect(storage.getItem).toBe(read);
    expect(bytes).toEqual(pending);
    expect(await recoverIssuedFinish(account, runId, admission)).toBe(true);
    expect(bytes.has(receipt)).toBe(false);
    expect(createDungeonStorage().inspect().primary).toMatchObject({
      status: 'valid', state: { phase: 'defeat', stats: { activeMs: before + 500 } },
    });
    const frozen = new Map(bytes);
    expect(await recoverIssuedFinish(account, runId, admission)).toBe(true);
    expect(bytes).toEqual(frozen);
  }, 60_000);

  it('protects a staged source through expiry and sign-out until the original owner returns', async () => {
    const { account, combat, continued, storage, write, bytes, key, selected, advance, resume } = await playElite(true);
    const { runId, playerId } = suite.fixture;
    const { admission } = JSON.parse(selected);
    const retry = () => recoverIssuedFinish(account, runId, admission);
    const before = continued.snapshot.stats!.activeMs;
    continued.setPlaytimeActive(true);
    advance();
    storage.setItem = (name, value) => {
      write(name, value);
      if (name === key) throw Error('lost journal acknowledgement');
    };
    expect(await combat.finish()).toBe('refused');
    storage.setItem = write;
    account.rankedOwner = undefined;
    account.expiredRankedOwner = playerId;
    continued.dispose();
    await new Promise<void>((resolve, reject) => serializeBrowserDungeonWrite(resolve, reject));
    const pending = new Map(bytes);
    expect(bytes.get(DUNGEON_KEYS.primary)).toBe(JSON.parse(bytes.get(key)!).source);
    // Fail the guard's storage read after Continue has queued the clock save.
    const expired = resume();
    const read = storage.getItem;
    storage.getItem = name => {
      if (name !== key) return read(name);
      storage.getItem = read;
      throw Error('journal unavailable during clock save');
    };
    await expired.flushPlaytime();
    expect(storage.getItem).toBe(read);
    expect(bytes).toEqual(pending);
    expired.dispose();
    for (const identity of ['expired', 'signed out', 'different owner']) {
      if (identity === 'signed out') account.expiredRankedOwner = undefined;
      if (identity === 'different owner') account.rankedOwner = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
      const reopened = resume();
      expect(reopened.snapshot.stats!.activeMs).toBe(before + 500);
      await reopened.flushPlaytime();
      expect(reopened.issuedFeatReview).toBeNull();
      reopened.dispose();
      expect(await retry()).toBe(false);
      expect(readIssuedFinish(storage, account, runId)).toBeNull();
      expect(bytes, identity).toEqual(pending);
    }
    account.rankedOwner = playerId;
    expect(await retry()).toBe(true);
    expect(createDungeonStorage().inspect().primary).toMatchObject({
      status: 'valid', state: { phase: 'defeat', stats: { activeMs: before + 500 } },
    });
    account.rankedOwner = undefined;
    account.expiredRankedOwner = playerId;
    expect(readIssuedFinish(storage, account, runId)).toBeNull();
    expect(await retry()).toBe(false);
  }, 60_000);

  it('rolls a journal-only defeat forward once from the exact spent checkpoint', async () => {
    const { combat, continued, storage, write, key, bytes, account, selected, resume, clock } = await playElite(true);
    const { runId } = suite.fixture;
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
});
