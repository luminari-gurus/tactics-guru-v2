import { assert, describe, expect, it, vi } from 'vitest';
import { dungeonProgressStats } from '../../src/domain/runStats';
import { DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { replayIssuedFeatJournal } from '../../src/persistence/issuedFeatJournal';
import { pick, setupSecondWind } from './rankedDungeonReplayFixture';

describe('earned Second Wind', () => {
  const suite = setupSecondWind();
  const { playElite } = suite;

  it('reopens an earned pick after close and saves the replayed elite victory', async () => {
    const { combat, continued, pickup, path, elite, bytes, key, selected, resume, choose, clock } = await playElite();
    expect(await combat.finish()).toBe('saved');
    expect(await combat.finish()).toBe('refused');
    const victory = continued.snapshot;
    continued.dispose();
    const text = bytes.get(key)!;
    const committed = JSON.parse(text);
    expect(committed.chunks.slice(0, -1)).toEqual(JSON.parse(selected).chunks);
    expect(committed.chunks.at(-1)).toEqual({ runId: suite.fixture.runId, from: suite.fixture.through + 1, inputs: [
      ...[...pickup.cells, ...path.cells].map(destination => ({ type: 'walk', destination })),
      ...elite.decisions.map(decision => ({ type: 'combat', decision })),
    ] });
    expect(replayIssuedFeatJournal(JSON.stringify({ ...committed,
      admission: { ...committed.admission, createdAt: 2 } }), suite.fixture.playerId, 3)).toBeNull();
    expect(dungeonProgressStats(victory).battlesWon).toBe(2);
    expect(victory.party.find(hero => hero.heroId === 'fighter')).toMatchObject({ xp: 125, level: 2 });
    expect(victory.floors[0].loot?.at(-1)).toMatchObject({ cell: 267, remaining: 1 });
    const verify = vi.fn(replayIssuedFeatJournal);
    const reopened = resume(verify);
    expect(verify).toHaveBeenCalledWith(text, suite.fixture.playerId, 3);
    expect(verify.mock.results[0].value?.state).toEqual(victory);
    expect(reopened.snapshot).toEqual(victory);
    expect(reopened.issuedFeatReview).toEqual({ offer: null, pick });
    expect(await choose(reopened)).toBe('stale');
    clock.mockReturnValue(4);
    expect(resume().issuedFeatReview).toBeNull();
    expect(replayIssuedFeatJournal(text, suite.fixture.playerId, 4)).toBeNull();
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
    expect(verify).toHaveBeenCalledWith(interrupted.get(key), suite.fixture.playerId, 3);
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
});
