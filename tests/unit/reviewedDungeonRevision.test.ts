import { afterEach, assert, expect, it, vi } from 'vitest';
import { freshDungeon, startDungeonBattle, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon, encodeDungeonRollback } from '../../src/domain/dungeonSaveEnvelope';
import { createDungeonStorage, DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { commitReviewedDungeonRevision } from '../../src/persistence/reviewedDungeonRevision';
import { atEncounter } from '../helpers/dungeonFixtures';

const writerLock = DUNGEON_KEYS.primary + ':writer';
const primaryLock = DUNGEON_KEYS.primary;
const fullLock = [writerLock, primaryLock];

function locks(opts: { contested?: boolean; beforePrimary?: () => void } = {}) {
  const held: string[] = [];
  const requests: string[] = [];
  vi.stubGlobal('navigator', { locks: {
    async request(key: string, ...args: unknown[]) {
      requests.push(key);
      const run = args.at(-1) as (lock: object | null) => unknown;
      if (opts.contested) return run(null);
      held.push(key);
      try {
        if (key === primaryLock) opts.beforePrimary?.();
        return await run({});
      } finally { held.pop(); }
    },
  } });
  return { held, requests };
}

function encode(state: DungeonState) {
  const saved = encodeDungeon(state);
  assert(saved.ok);
  return saved.text;
}

function fixture(options: { tracked?: boolean; lock?: ReturnType<typeof locks> } = {}) {
  const before = freshDungeon('reviewed-dungeon-seam', 13, undefined, options.tracked ?? true);
  const current = { ...before, revision: 1 };
  const values = new Map<string, string>([[DUNGEON_KEYS.primary, encode(current)], [DUNGEON_KEYS.backup, encode(before)]]);
  let obscureReadback = false;
  let primed = false;
  const writes: string[] = [];
  const provider = {
    getItem(key: string) {
      if (primed && key === DUNGEON_KEYS.primary) {
        primed = false;
        return null;
      }
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (options.lock) expect(options.lock.held).toEqual(fullLock);
      writes.push(key);
      values.set(key, value);
      if (obscureReadback && key === DUNGEON_KEYS.primary) primed = true;
    },
    removeItem(key: string) {
      if (options.lock) expect(options.lock.held).toEqual(fullLock);
      values.delete(key);
    },
  };
  const store = createDungeonStorage(() => provider);
  return { before, current, values, provider, store, writes,
    unreadableWrite: () => { obscureReadback = true; } };
}

const increment = (current: DungeonState) => ({ ...current, revision: current.revision + 1 });
// Only the test supplies this synthetic opt-in. No production issuer of this
// admission exists, and the fixture bytes still use the unchanged Dungeon codec.
const local = { admit: () => 'local-opt-in' as const, prepare: increment };
afterEach(() => vi.unstubAllGlobals());

it('uses both actual writer locks and the existing writer to save and rotate exact snapshots', async () => {
  const lock = locks();
  const f = fixture({ lock });
  const reviewed = f.store.inspect();
  const transition = {
    admit: vi.fn((current: DungeonState) => {
      expect(lock.held).toEqual(fullLock);
      expect(current).toEqual(f.current);
      return 'local-opt-in' as const;
    }),
    prepare: vi.fn(increment),
  };
  expect(await commitReviewedDungeonRevision(f.store, reviewed, transition)).toBe('committed');
  expect(lock.requests).toEqual(fullLock);
  expect(transition.admit).toHaveBeenCalledTimes(2);
  expect(transition.prepare).toHaveBeenCalledTimes(1);
  expect(f.writes.sort()).toEqual([DUNGEON_KEYS.primary, DUNGEON_KEYS.backup].sort());
  const saved = f.store.inspect();
  expect(saved.primary).toMatchObject({ status: 'valid', text: encode(increment(f.current)), state: increment(f.current) });
  expect(saved.backup).toMatchObject({ status: 'valid', text: reviewed.primary.text, state: f.current });
  expect([...f.values.keys()].sort()).toEqual([DUNGEON_KEYS.primary, DUNGEON_KEYS.backup].sort());
  expect(decodeDungeon(reviewed.primary.text!)).toEqual({ ok: true, state: f.current });
});

it.each(['primary', 'backup'] as const)('does not prepare or write after the reviewed %s changes with the same revision', async slot => {
  const f = fixture();
  const reviewed = f.store.inspect();
  const prior = reviewed[slot];
  assert(prior.status === 'valid');
  const replacement = encode({ ...prior.state, id: 'different-dungeon' });
  locks({ beforePrimary: () => f.values.set(DUNGEON_KEYS[slot], replacement) });
  const prepare = vi.fn(increment);
  expect(await commitReviewedDungeonRevision(f.store, reviewed, { ...local, prepare })).toBe('stale');
  expect(prepare).not.toHaveBeenCalled();
  expect(f.writes).toEqual([]);
  expect(f.values.get(DUNGEON_KEYS[slot])).toBe(replacement);
});

it('refuses if rollback checkpoint identity changes despite unchanged primary and backup bytes', async () => {
  const f = fixture({ tracked: false });
  const rollback = encodeDungeonRollback(f.before);
  assert(rollback.ok);
  f.values.set(DUNGEON_KEYS.backup, rollback.text);
  f.values.set(DUNGEON_BACKUP_CHECKPOINT_KEY, JSON.stringify([rollback.checkpoint]));
  const reviewed = f.store.inspect();
  expect(reviewed.backup).toMatchObject({ status: 'valid', checkpoint: rollback.checkpoint });
  locks({ beforePrimary: () => f.values.delete(DUNGEON_BACKUP_CHECKPOINT_KEY) });
  expect(await commitReviewedDungeonRevision(f.store, reviewed, local)).toBe('stale');
  expect(f.values.get(DUNGEON_KEYS.primary)).toBe(reviewed.primary.text);
  expect(f.values.get(DUNGEON_KEYS.backup)).toBe(reviewed.backup.text);
  expect(f.writes).toEqual([]);
});

it('refuses absent or contended locks without evaluating admission or writing', async () => {
  const f = fixture();
  const reviewed = f.store.inspect();
  const admit = vi.fn(local.admit);
  vi.stubGlobal('navigator', {});
  expect(await commitReviewedDungeonRevision(f.store, reviewed, { ...local, admit })).toBe('unavailable');
  const lock = locks({ contested: true });
  expect(await commitReviewedDungeonRevision(f.store, reviewed, { ...local, admit })).toBe('contended');
  expect(lock.requests).toEqual([writerLock]);
  expect(f.writes).toEqual([]);
  expect(admit).not.toHaveBeenCalled();
});

it('rejects legacy, ranked, unqualified and active-battle sources under lock', async () => {
  const lock = locks(), f = fixture({ lock });
  const reviewed = f.store.inspect();
  const prepare = vi.fn(increment);
  for (const scope of ['legacy', 'ranked', 'unavailable'] as const) {
    const admit = vi.fn(() => { expect(lock.held).toEqual(fullLock); return scope; });
    expect(await commitReviewedDungeonRevision(f.store, reviewed, { admit, prepare })).toBe('notAdmitted');
    expect(admit).toHaveBeenCalledTimes(1);
  }
  expect(await commitReviewedDungeonRevision(f.store, reviewed, { ...local, prepare: () => null })).toBe('notAdmitted');
  const battle = startDungeonBattle(atEncounter(f.current));
  assert(battle.ok);
  f.values.set(DUNGEON_KEYS.primary, encode(battle.state));
  expect(await commitReviewedDungeonRevision(f.store, f.store.inspect(), { ...local, prepare })).toBe('notAdmitted');
  expect(prepare).not.toHaveBeenCalled();
  expect(f.writes).toEqual([]);
});

it('refuses if opt-in admission is revoked during proposal preparation under the writer locks', async () => {
  const lock = locks(), f = fixture({ lock });
  const reviewed = f.store.inspect();
  let admitted = true;
  const admit = vi.fn(() => {
    expect(lock.held).toEqual(fullLock);
    return admitted ? 'local-opt-in' as const : 'ranked' as const;
  });
  const prepare = vi.fn((current: DungeonState) => {
    admitted = false;
    return increment(current);
  });
  expect(await commitReviewedDungeonRevision(f.store, reviewed, { admit, prepare })).toBe('notAdmitted');
  expect(admit).toHaveBeenCalledTimes(2);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(f.store.inspect()).toEqual(reviewed);
  expect(f.writes).toEqual([]);
});

it('rejects cross-run and non-consecutive proposals before reaching the writer', async () => {
  const lock = locks(), f = fixture({ lock });
  const reviewed = f.store.inspect();
  for (const patch of [{ id: 'other-run' }, { seed: 14 }, { revision: 99 }, { phase: 'defeat' as const }])
    expect(await commitReviewedDungeonRevision(f.store, reviewed, { ...local, prepare: state => ({ ...increment(state), ...patch }) }))
      .toBe('invalidNext');
  expect(f.writes).toEqual([]);
});

it('admits only one of two exact-copy reviews and never reports failed readback as success', async () => {
  const lock = locks(), f = fixture({ lock });
  const reviewed = f.store.inspect();
  const second = createDungeonStorage(() => f.provider);
  const prepare = vi.fn(increment);
  expect(await Promise.all([
    commitReviewedDungeonRevision(f.store, reviewed, { ...local, prepare }),
    commitReviewedDungeonRevision(second, reviewed, { ...local, prepare }),
  ])).toEqual(['committed', 'stale']);
  expect(prepare).toHaveBeenCalledTimes(1);
  const newer = f.store.inspect();
  f.unreadableWrite();
  expect(await commitReviewedDungeonRevision(f.store, newer, local)).toBe('uncertain');
  // The actual primary put happened; blindly retrying would be wrong.
  const reloaded = createDungeonStorage(() => f.provider).inspect();
  expect(reloaded.primary).toMatchObject({ status: 'valid', state: { revision: 3 } });
  expect(await commitReviewedDungeonRevision(second, newer, local)).toBe('stale');
});
