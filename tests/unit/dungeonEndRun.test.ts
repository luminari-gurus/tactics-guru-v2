import { assert, expect, it, vi } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { dungeonRunRecord } from '../../src/domain/runRecords';
import { createRunRecordsStorage, selectedRunRecords } from '../../src/persistence/runRecordsStorage';
import { RunHistory } from '../../src/app/RunHistory';
import { freshDungeon, startDungeonBattle } from '../../src/domain/dungeon';
import { createDungeonStorage, DUNGEON_KEYS, resumableDungeonSlot } from '../../src/persistence/dungeonStorage';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions';
import type { RankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';
import { dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { atEncounter } from '../helpers/dungeonFixtures';

function setup(battle = false, serialize?: ConstructorParameters<typeof DungeonSession>[4]) {
  const entries = new Map<string, string>();
  const data = { getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); } };
  let state = freshDungeon('end-run-fixture', 64);
  if (battle) { const made = startDungeonBattle(atEncounter(state)); assert(made.ok); state = made.state; }
  const storage = createDungeonStorage(() => data);
  assert(storage.save(state).ok);
  const record = vi.fn(async () => ({ ok: true as const }));
  const history = new RunHistory('dungeon');
  history.record = record;
  history.resume = vi.fn(async () => ({ ok: true as const }));
  const session = new DungeonSession(state, storage, history, () => 0, serialize);
  assert(session.continue(session.inspect()));
  const staleStorage = createDungeonStorage(() => data);
  const stale = new DungeonSession(state, staleStorage, null, () => 0);
  assert(stale.continue(stale.inspect()));
  return { state, data, entries, storage, session, stale, staleStorage, record };
}

it.each([false, true])('ends the active run (battle=%s), seals history, blocks stale saves and reload', async battle => {
  const { state, data, entries, storage, session, stale, staleStorage, record } = setup(battle);
  if (battle) assert(await session.startEncounter());
  const previousPrimary = entries.get(DUNGEON_KEYS.primary)!;
  expect(await session.endRun()).toBe('ended');
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ id: state.id, outcome: 'abandoned', mode: 'dungeon' }));
  expect(resumableDungeonSlot(storage.inspect())).toBeNull();
  // Restore stale bytes as if cleanup were interrupted. The receipt still wins.
  data.setItem(DUNGEON_KEYS.primary, previousPrimary);
  data.setItem(DUNGEON_KEYS.backup, previousPrimary);
  expect(resumableDungeonSlot(createDungeonStorage(() => data).inspect())).toBeNull();
  expect(await stale.retry(stale.inspect(), true)).toBe(false);
  expect(staleStorage.save(state).ok).toBe(false);
  expect(entries.has(dungeonEndKey(state.id))).toBe(true);
});

it('ends an unsaved dungeon without accessing storage or acquiring the writer lock', async () => {
  const state = freshDungeon('unsaved-end-run', 64);
  const denied = vi.fn(() => { throw new DOMException('denied', 'SecurityError'); });
  const serialize = vi.fn<NonNullable<ConstructorParameters<typeof DungeonSession>[4]>>(
    (_task, unavailable) => unavailable());
  const session = new DungeonSession(state, createDungeonStorage(denied), null, () => 0, serialize);
  session.playUnsaved();

  expect(await session.endRun()).toBe('ended');
  expect(denied).not.toHaveBeenCalled();
  expect(serialize).not.toHaveBeenCalled();
  expect(await session.save()).toBe(false);
});

it('refuses lock contention without changing the run or recording abandonment', async () => {
  const { state, session, entries, record } = setup(false, (_task, unavailable) => unavailable(true));
  const before = new Map(entries);
  expect(await session.endRun()).toBe('refused');
  expect(entries).toEqual(before);
  expect(session.snapshot).toEqual(state);
  expect(record).not.toHaveBeenCalled();
});

it('does not end a run when a dismissed request reaches its queued write', async () => {
  let run!: () => void;
  const serialize = vi.fn<NonNullable<ConstructorParameters<typeof DungeonSession>[4]>>(task => { run = task; });
  const { state, session, entries, record } = setup(false, serialize);
  const saved = new Map(entries);
  const request = new AbortController();
  const pending = session.endRun({ signal: request.signal });
  expect(serialize).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), { waitForPrimary: false });
  request.abort();
  run();
  expect(await pending).toBe('refused');
  expect(entries).toEqual(saved);
  expect(session.snapshot).toEqual(state);
  expect(record).not.toHaveBeenCalled();
});

it('rechecks an unreadable receipt without rewriting or recording a second abandonment', async () => {
  const { state, data, storage, session, entries, record } = setup();
  const key = dungeonEndKey(state.id);
  let readable = false;
  vi.spyOn(data, 'getItem').mockImplementation(name => {
    if (name === key && entries.has(key) && !readable) throw new DOMException('denied', 'SecurityError');
    return entries.get(name) ?? null;
  });
  const write = vi.spyOn(data, 'setItem');
  expect(await session.endRun()).toBe('uncertain');
  const receipt = entries.get(key)!;
  expect(JSON.parse(receipt)).toMatchObject({ id: state.id, outcome: 'abandoned' });
  expect(await session.endRun({ checkOnly: true })).toBe('uncertain');
  readable = true;
  expect(await session.endRun({ checkOnly: true })).toBe('ended');
  expect(entries.get(key)).toBe(receipt);
  expect(write.mock.calls.filter(([name]) => name === key)).toEqual([[key, receipt]]);
  expect(resumableDungeonSlot(storage.inspect())).toBeNull();
  expect(record).not.toHaveBeenCalled();
});

it('retains the saved run after a known receipt write refusal', async () => {
  const { state, data, storage, session, entries, record } = setup();
  const key = dungeonEndKey(state.id);
  const originalSet = data.setItem;
  vi.spyOn(data, 'setItem').mockImplementation((name, text) => {
    if (name === key) throw new DOMException('quota', 'QuotaExceededError');
    originalSet(name, text);
  });
  const primary = entries.get(DUNGEON_KEYS.primary);
  expect(await session.endRun()).toBe('refused');
  expect(session.status).toContain('quota');
  expect(await session.endRun({ checkOnly: true })).toBe('refused');
  expect(entries.get(DUNGEON_KEYS.primary)).toBe(primary);
  expect(resumableDungeonSlot(storage.inspect())).toBe('primary');
  expect(entries.has(key)).toBe(false);
  expect(record).not.toHaveBeenCalled();
});

it('does not end a run after another writer has replaced its save', async () => {
  const { state, storage, session, entries } = setup();
  const next = freshDungeon('newer-run', 65);
  assert(storage.replace(storage.inspect(), next).ok);
  expect(await session.endRun()).toBe('refused');
  expect(entries.has(dungeonEndKey(state.id))).toBe(false);
  expect(storage.inspect().primary).toMatchObject({ status: 'valid', state: { id: next.id } });
});

it('does not record stale abandonment during replacement before End Run history is reconciled', async () => {
  const { state, data, entries, session, record } = setup();
  const store = createRunRecordsStorage(() => data, async action => action());
  const history = new RunHistory('dungeon', store, () => 999);
  const stale = new DungeonSession(state, createDungeonStorage(() => data), history, () => 0);
  assert(stale.continue(stale.inspect()));
  await history.whenIdle();
  record.mockImplementationOnce(async () => ({ ok: true as const }));
  // Leave the authoritative history receipt pending, as after navigation or failed publication.
  const authoritative = dungeonRunRecord(state, 123, true)!;
  expect(await session.endRun()).toBe('ended');
  data.setItem(dungeonEndKey(state.id), JSON.stringify(authoritative));
  expect(await stale.replace(stale.inspect(), 'next-after-end', 65)).toBe(true);
  expect(selectedRunRecords(store.inspect())?.records ?? []).toEqual([]);
  expect(entries.get(dungeonEndKey(state.id))).toBe(JSON.stringify(authoritative));
  await history.record(authoritative);
  expect(selectedRunRecords(store.inspect())?.records).toEqual([authoritative]);
});

const admission: RankedDungeonAdmission = {
  runId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  playerId: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  seed: 64, status: 'open', createdAt: 1, rulesetId: rankedDungeonV1.id,
  ruleset: { ...rankedDungeonV1, opensAt: 0, closesAt: 2, finishBy: 3 },
};

it.each([false, true])('retires ranked run offline (battle=%s) and never freezes a stale finish', async battle => {
  const values: Record<string, string> = {};
  const data = new Proxy({
    getItem: (key: string) => values[key] ?? null,
    setItem: (key: string, value: string) => { values[key] = value; },
    removeItem: (key: string) => { delete values[key]; },
  }, { ownKeys: () => Object.keys(values), getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
  let online = false;
  const retire = vi.fn(async (_owner: string, _id: string, _status: 'abandoned' | 'replaced') => {
    if (!online) throw Error('offline');
  });
  const finish = vi.fn(async () => { throw Error('must not submit a score'); });
  const account = { rankedOwner: admission.playerId, rankedNamespace: 'fixture', canConnect: true,
    retireRankedDungeon: retire, rankedDungeonFinish: finish };
  const capture = () => new RankedDungeonCapture(account, () => data as unknown as Storage);
  let state = freshDungeon(admission.runId, admission.seed, rankedDungeonV1.encounterPolicy, true);
  if (battle) { const made = startDungeonBattle(atEncounter(state)); assert(made.ok); state = made.state; }
  const ranked = capture(), stale = capture(), storage = createDungeonStorage(() => data);
  assert(ranked.begin(admission, state));
  assert(storage.save(state).ok);
  const session = new DungeonSession(state, storage, null, () => 0, undefined, ranked);
  assert(session.continue(session.inspect()));
  stale.attach(session.snapshot, false, false);
  if (battle) assert(await session.startEncounter());
  expect(await session.endRun()).toBe('ended');
  await ranked.flushRetirements();
  const key = `fixture:ranked:v1:${admission.playerId}:${admission.runId}`;
  expect(JSON.parse(values[key])).toMatchObject({ retired: 'abandoned', chunks: [] });
  expect(JSON.parse(values[key]).retirementAcknowledged).toBeUndefined();
  expect(stale.save({ ...state, phase: 'defeat' }, () => true, () => true)).toBe('captureFailed');
  online = true;
  const reloaded = capture();
  await reloaded.flushRetirements();
  await reloaded.flushFinishes();
  expect(retire).toHaveBeenLastCalledWith(admission.playerId, admission.runId, 'abandoned');
  expect(JSON.parse(values[key]).retirementAcknowledged).toBe(true);
  expect(finish).not.toHaveBeenCalled();
});
