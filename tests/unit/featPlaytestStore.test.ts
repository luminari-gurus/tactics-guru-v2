import { afterEach, expect, it, vi } from 'vitest';
import { createFeatPlaytestStore, type FeatBoundary, type FeatMode } from '../../src/persistence/featPlaytestStore';
import { DUNGEON_KEYS, DUNGEON_RECENT_BACKUP_KEY } from '../../src/persistence/dungeonStorage';
import { dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { RUN_STORAGE_KEYS } from '../../src/persistence/runStorage';

afterEach(() => vi.unstubAllGlobals());
const initial = { id: 'game', seed: 13, revision: 0, ended: false };
const text = JSON.stringify(initial);
function harness(mode: FeatMode) {
  const data = new Map<string, string>(), locks: string[] = [];
  const config = { grant: 'start' as 'start' | 'resume' | 'closed', denied: '', lose: '', inside: () => {} };
  const keys = mode === 'local-dungeon' ? DUNGEON_KEYS : RUN_STORAGE_KEYS;
  const held = new Set<string>();
  vi.stubGlobal('navigator', { locks: { async request(name: string, options: unknown, run: (lock: object | null) => unknown) {
    expect(options).toEqual({ ifAvailable: true });
    locks.push(name);
    if (name === keys.primary) config.inside();
    if (config.denied === name || held.has(name)) return run(null);
    held.add(name);
    try { return await run({}); } finally { held.delete(name); }
  } } });
  const storage = {
    getItem: (name: string) => data.get(name) ?? null,
    setItem(name: string, value: string) { data.set(name, value); if (name === config.lose) throw Error('lost reply'); },
    removeItem: () => { throw Error('unexpected deletion'); },
  };
  const store = createFeatPlaytestStore<FeatBoundary, number>({
    mode, fresh: () => text,
    async read(raw) { try { return JSON.parse(raw); } catch { return null; } },
    async next(source, revision) { return JSON.stringify({ ...source, revision }); },
  }, () => config.grant, () => storage);
  return { data, locks, config, keys, ...store };
}

for (const mode of ['local-dungeon', 'short-run'] as const) {
  it(mode + ' starts only on a locked empty pair and continues after enrollment pauses', async () => {
    const h = harness(mode), empty = (await h.review())!;
    h.config.inside = () => { h.config.grant = 'resume'; };
    expect(await h.start(empty, 'game', 13)).toBe('stale');
    expect(h.data.size).toBe(0);
    h.config.grant = 'start';
    h.config.inside = () => {};
    for (const key of mode === 'local-dungeon' ? [h.keys.primary + ':writer', h.keys.primary] : [h.keys.primary]) {
      h.config.denied = key;
      expect(await h.start(empty, 'game', 13)).toBe('failed');
      expect(h.data.size).toBe(0);
    }
    h.config.denied = '';
    expect(await h.start(empty, 'game', 13)).toBe('committed');
    h.config.grant = 'resume';
    const a = (await h.review())!, b = (await h.review())!;
    expect(await h.advance(a, 2)).toBe('failed');
    expect(await h.advance(a, 1)).toBe('committed');
    expect(await h.advance(b, 1)).toBe('stale');
    expect(h.data.get(h.keys.backup)).toBe(text);
    expect(h.locks.slice(-2)).toEqual(mode === 'local-dungeon'
      ? [h.keys.primary + ':writer', h.keys.primary] : [h.keys.primary, h.keys.primary]);
  });

  it(mode + ' preserves mixed slots, requires explicit recovery, rejects a newer primary and rechecks uncertain writes', async () => {
    const h = harness(mode), { primary, backup } = h.keys;
    h.data.set(backup, text);
    const review = (await h.review())!;
    expect(review.status).toBe('recoverable');
    expect(await h.start(review, 'game', 13)).toBe('stale');
    h.config.inside = () => { h.data.set(primary, 'foreign'); };
    expect(await h.recover(review)).toBe('stale');
    h.config.inside = () => {};
    for (const raw of ['foreign', JSON.stringify({ ...initial, id: 'other' }), JSON.stringify({ ...initial, ended: true })]) {
      h.data.set(primary, raw);
      expect((await h.review())?.status).toBe('protected');
      expect(h.data.get(primary)).toBe(raw);
    }
    h.data.delete(primary);
    expect(await h.recover((await h.review())!)).toBe('committed');
    expect([...h.data.values()]).toEqual([text, text]);
    const current = (await h.review())!;
    h.config.lose = primary;
    expect(await h.advance(current, 1)).toBe('uncertain');
    expect(await h.advance(current, 1)).toBe('stale');
    expect(await h.review()).toMatchObject({ status: 'current', state: { revision: 1 } });
    expect(h.data.get(backup)).toBe(text);
  });
}

it('protects pending sidecars and an ended Dungeon even if they appear during a write', async () => {
  for (const key of [DUNGEON_RECENT_BACKUP_KEY, dungeonEndKey('game'), DUNGEON_KEYS.primary + ':pending-playtime']) {
    const h = harness('local-dungeon'), review = (await h.review())!;
    h.config.inside = () => { h.data.set(key, 'preserve'); };
    expect(await h.start(review, 'game', 13)).toBe('stale');
    expect([...h.data]).toEqual([[key, 'preserve']]);
  }
});

it('keeps an ended Dungeon exportable and never resumes or restores over its primary', async () => {
  for (const backup of [null, text]) {
    const h = harness('local-dungeon');
    h.data.set(h.keys.primary, JSON.stringify({ ...initial, revision: 1, ended: true }));
    if (backup) h.data.set(h.keys.backup, backup);
    const before = [...h.data];
    const reviewed = (await h.review())!;
    expect(reviewed).toMatchObject({ status: 'current', state: { ended: true } });
    expect(await h.advance(reviewed, 2)).toBe('stale');
    expect(await h.recover(reviewed)).toBe('stale');
    expect(await h.start(reviewed, 'game', 13)).toBe('stale');
    expect([...h.data]).toEqual(before);
  }
});
