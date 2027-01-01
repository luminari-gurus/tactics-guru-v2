import type { ClassFeatSaveContext } from '../domain/classFeatSaveEnvelope';
import { DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_KEYS, DUNGEON_RECENT_BACKUP_KEY, serializeBrowserDungeonWrite } from './dungeonStorage';
import { isDungeonAccountClosed } from './dungeonEndReceipt';
import { RUN_STORAGE_KEYS, serializeBrowserRunWrite, type RunStorageAccess } from './runStorage';

export type FeatMode = ClassFeatSaveContext['mode'];
export type FeatBoundary = Readonly<{ id: string; seed: number; revision: number; ended: boolean }>;
export interface FeatRules<State extends FeatBoundary, Action> {
  mode: FeatMode;
  fresh(id: string, seed: number): string | null;
  read(text: string): Promise<State | null>;
  next(state: State, action: Action): Promise<string | null>;
}
type Slots = Readonly<{ primary: string | null; backup: string | null }>;
export type FeatReview<T> = Slots & (
  | { status: 'empty' | 'protected' }
  | { status: 'current' | 'recoverable'; state: T }
);
export type WriteResult = 'committed' | 'stale' | 'failed' | 'uncertain';
const same = (a: Slots, b: Slots) => a.primary === b.primary && a.backup === b.backup;
const matches = (a: FeatBoundary, b: FeatBoundary) => a.id === b.id && a.seed === b.seed;

/** Only a reviewed pair can authorize a transition. Reconstruct the input from
 * its immutable bytes, never the mutable presentation object or a supplied save. */
export function createFeatPlaytestStore<T extends FeatBoundary, A>(rules: FeatRules<T, A>,
  access: () => 'start' | 'resume' | 'closed', provider: () => RunStorageAccess = () => localStorage) {
  const dungeon = rules.mode === 'local-dungeon';
  const keys = dungeon ? DUNGEON_KEYS : RUN_STORAGE_KEYS;
  let written: Slots | undefined;
  const reviews = new WeakSet<FeatReview<T>>();
  const slots = (s: RunStorageAccess): Slots => ({ primary: s.getItem(keys.primary), backup: s.getItem(keys.backup) });
  const protectedSlot = (s: RunStorageAccess, id?: string) => dungeon && (
    [DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_RECENT_BACKUP_KEY, keys.primary + ':pending-playtime',
      keys.backup + ':pending-playtime', 'tactics-guru:pending-dungeon-defeat'].some(key => s.getItem(key) !== null)
    || (id !== undefined && isDungeonAccountClosed(s, id)));
  async function locked<R>(run: (s: RunStorageAccess) => R, unavailable: R): Promise<R> {
    if (!dungeon) {
      let value = unavailable;
      await serializeBrowserRunWrite(() => { value = run(provider()); }, () => { value = unavailable; }, { ifAvailable: true });
      return value;
    }
    return new Promise(resolve => {
      const task = () => {
        try { resolve(run(provider())); } catch { resolve(unavailable); }
      };
      const fail = () => resolve(unavailable);
      serializeBrowserDungeonWrite(task, fail, { waitForPrimary: false });
    });
  }

  async function review(): Promise<FeatReview<T> | null> {
    const pair = await locked(slots, null);
    if (!pair) return null;
    const primary = pair.primary === null ? null : await rules.read(pair.primary);
    const backup = pair.backup === null ? null : await rules.read(pair.backup);
    return locked<FeatReview<T> | null>(s => {
      if (!same(pair, slots(s))) return null;
      let result: FeatReview<T> = { ...pair, status: 'protected' };
      if (access() !== 'closed' && !protectedSlot(s, (primary ?? backup)?.id)) {
        if (pair.primary === null && pair.backup === null) result = { ...pair, status: 'empty' };
        else if (pair.primary === null && backup && !backup.ended)
          result = { ...pair, status: 'recoverable', state: backup };
        else if (primary && (pair.backup === null || backup && matches(primary, backup) &&
          (!backup.ended && backup.revision < primary.revision || pair.backup === pair.primary)))
          result = { ...pair, status: 'current', state: primary };
      }
      reviews.add(result);
      return Object.freeze(result);
    }, null);
  }

  function publish(pair: FeatReview<T>, id: string, text: string): Promise<WriteResult> {
    return locked<WriteResult>(s => {
      if (!reviews.has(pair) || !same(slots(s), pair) || protectedSlot(s, id)) return 'stale';
      const grant = access();
      if (grant === 'closed' || pair.status === 'empty' && grant !== 'start') return 'stale';
      reviews.delete(pair);
      // The old primary stays readable if backup rotation or quota fails.
      const backup = pair.primary ?? pair.backup;
      try {
        if (pair.primary !== null) s.setItem(keys.backup, pair.primary);
        if (!same(slots(s), { primary: pair.primary, backup }) || protectedSlot(s, id)) return 'uncertain';
        s.setItem(keys.primary, text);
        const expected = { primary: text, backup };
        if (!same(slots(s), expected) || protectedSlot(s, id)) return 'uncertain';
        written = expected;
        return 'committed';
      } catch { return 'uncertain'; }
    }, 'failed');
  }

  return {
    review,
    wasPublished(pair: Slots) { return written !== undefined && same(written, pair); },
    async start(pair: FeatReview<T>, id: string, seed: number): Promise<WriteResult> {
      if (!reviews.has(pair) || pair.status !== 'empty' || access() !== 'start') return 'stale';
      const text = rules.fresh(id, seed);
      const first = text && await rules.read(text);
      return text && first && first.id === id && first.seed === seed && first.revision === 0 && !first.ended
        ? publish(pair, id, text) : 'failed';
    },
    async recover(pair: FeatReview<T>): Promise<WriteResult> {
      if (!reviews.has(pair) || pair.status !== 'recoverable' || pair.backup === null) return 'stale';
      const saved = await rules.read(pair.backup);
      return saved && !saved.ended ? publish(pair, saved.id, pair.backup) : 'stale';
    },
    async advance(pair: FeatReview<T>, action: A): Promise<WriteResult> {
      if (!reviews.has(pair) || pair.status !== 'current' || pair.primary === null) return 'stale';
      const source = await rules.read(pair.primary);
      if (!source || source.ended) return 'stale';
      const text = await rules.next(source, action);
      const next = text && await rules.read(text);
      if (!text || !next || !matches(next, source) || !Number.isSafeInteger(next.revision) ||
          next.revision !== source.revision + 1) return 'failed';
      return publish(pair, source.id, text);
    },
  };
}
