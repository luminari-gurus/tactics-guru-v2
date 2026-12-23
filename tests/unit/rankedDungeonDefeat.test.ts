import { assert, describe, expect, it } from 'vitest';
import { dungeonProgressStats } from '../../src/domain/runStats';
import { issuedCommitKey } from '../../src/persistence/rankedDungeonCapture';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { readIssuedFinish } from '../../src/persistence/issuedFeatJournal';
import { setupSecondWind } from './rankedDungeonReplayFixture';

describe('earned Second Wind', () => {
  const suite = setupSecondWind();
  const { playElite, continueElite } = suite;

  it.each(['retry', 'journal', 'primary', 'expired'])('freezes only a paired issued defeat (%s)', async fault => {
    const setup = await playElite(true);
    const { storage, write, bytes, key, selected, resume, clock, account } = setup;
    let { combat, continued } = setup;
    const { runId } = suite.fixture;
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
});
