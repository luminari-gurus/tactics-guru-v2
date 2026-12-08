import { afterEach, assert, expect, it, vi } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { freshLocalDungeon, startDungeonBattle, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
import { boundaryLedger, resolveKeyedEvent } from '../../src/telemetry/ledger';
import { sanitizeEvent } from '../../src/telemetry/privacy';
import { bindTelemetry, type Properties, type TelemetryEvent } from '../../src/telemetry/telemetry';
import { atCell, dungeonContactApproach, dungeonVictoryBoundary } from '../helpers/dungeonFixtures';

afterEach(() => bindTelemetry());

const good = (result: DungeonResult) => { assert(result.ok, result.ok ? '' : result.reason); return result.state; };
function memory() {
  const entries = new Map<string, string>();
  return { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); } };
}
function continued(state: DungeonState, data = memory(), serialize?: ConstructorParameters<typeof DungeonSession>[4]) {
  const storage = createDungeonStorage(() => data);
  assert(storage.save(state).ok);
  const session = new DungeonSession(state, storage, null, undefined, serialize);
  assert(session.continue(session.inspect()));
  return { session, data };
}
/** Records what the browser sink would send, through the same bounded ledger it uses. */
function sink() {
  const sent: { name: TelemetryEvent; properties: Properties; key?: string }[] = [], once = boundaryLedger();
  bindTelemetry({ event: (name, properties, key, duplicate) => {
    const chosen = resolveKeyedEvent(once, name, properties, key, duplicate);
    if (chosen) sent.push({ name, properties: chosen, key: chosen === properties ? key : undefined });
  }, error: vi.fn() });
  return sent;
}
const endings = (sent: ReturnType<typeof sink>) => sent.filter(item => item.name === 'dungeon_ended').map(item => item.properties);
const lockUnavailable: ConstructorParameters<typeof DungeonSession>[4] = (_task, unavailable) => unavailable(true);
function contactEntry(slot = 0, seed = 13) {
  const { state, approach, target } = dungeonContactApproach(slot, seed);
  return good(startDungeonBattle(atCell(state, approach), target));
}
const finished = (entry: DungeonState, outcome: 'playerWin' | 'playerLoss') => ({ ...entry, activeBattle: { ...entry.activeBattle!, outcome,
  units: entry.activeBattle!.units.map(unit => unit.side === (outcome === 'playerWin' ? 'enemy' : 'player') ? { ...unit, hp: 0 } : unit) } });
async function accept(decided: DungeonState) {
  const { session, data } = continued(decided);
  expect(await session.startEncounter()).toBeNull();
  return { session, data };
}

it('sends only an allowlisted ending', () => {
  const kept = sanitizeEvent({ uuid: 'e', event: 'dungeon_ended', properties: { route: 'dungeon', ending: 'replaced', runId: 'secret' } }, '', '', false)!;
  expect(kept.properties).toMatchObject({ route: 'dungeon', ending: 'replaced' });
  expect(JSON.stringify(kept)).not.toMatch(/secret|runId/);
  const invalid = sanitizeEvent({ uuid: 'e', event: 'dungeon_ended', properties: { ending: 'victory' } }, '', '', false)!;
  expect(invalid.properties).not.toHaveProperty('ending');
});

it('reports an accepted party defeat as the end of the run, once across a replay of that defeat', async () => {
  const entry = contactEntry(), lost = finished(entry, 'playerLoss');
  const sent = sink();
  await accept(lost);
  await accept(lost);
  expect(sent.filter(item => ['dungeon_encounter_outcome', 'dungeon_ended'].includes(item.name)).map(item => item.name))
    .toEqual(['dungeon_encounter_outcome', 'dungeon_ended']);
  expect(endings(sent)).toEqual([{ route: 'dungeon', phase: 'defeat', floor_band: '1', mode: 'local', ending: 'defeat' }]);
});

it('a victory that clears a floor, or leaving the dungeon, does not end the run', async () => {
  // The floor's last required encounter: accepting this victory clears floor 1 through the session.
  const boundary = dungeonVictoryBoundary(5, 2); assert(boundary);
  expect(boundary.snapshot.floors[0].completed).toBe(2);
  const sent = sink();
  const { session } = await accept(finished(boundary.snapshot, 'playerWin'));
  expect(session.snapshot.floors[0].completed).toBe(3);
  expect(sent.filter(item => item.name === 'dungeon_floor_cleared')).toHaveLength(1);
  session.dispose();
  expect(endings(sent)).toEqual([]);
});

it('reports an accepted End Run once, and nothing for a refused one', async () => {
  const sent = sink();
  const { session: locked } = continued(freshLocalDungeon('ending-locked', 5), memory(), lockUnavailable);
  expect(await locked.endRun()).toBe('refused');
  expect(endings(sent)).toEqual([]);

  const { session } = continued(freshLocalDungeon('ending-end-run', 5));
  expect(await session.endRun()).toBe('ended');
  expect(await session.endRun()).toBe('refused');
  expect(endings(sent)).toEqual([{ route: 'dungeon', phase: 'exploration', floor_band: '1', mode: 'local', ending: 'ended' }]);
});

it('reports a confirmed receipt once, in the tab that wrote it', async () => {
  const state = freshLocalDungeon('ending-recheck', 5);
  const { session, data } = continued(state);
  const staleStorage = createDungeonStorage(() => data);
  const stale = new DungeonSession(state, staleStorage);
  assert(stale.continue(stale.inspect()));
  const getItem = data.getItem;
  const key = dungeonEndKey(state.id);
  const read = vi.spyOn(data, 'getItem').mockImplementation(name => {
    const text = getItem(name);
    if (name === key && text !== null) throw new DOMException('denied', 'SecurityError');
    return text;
  });
  const writer = sink();
  expect(await session.endRun()).toBe('uncertain');
  expect(endings(writer)).toEqual([]);

  read.mockRestore();
  expect(await session.endRun({ checkOnly: true })).toBe('ended');
  expect(endings(writer)).toEqual([{ route: 'dungeon', phase: 'exploration', floor_band: '1', mode: 'local', ending: 'ended' }]);

  const observer = sink();
  expect(await stale.endRun()).toBe('ended');
  expect(endings(observer)).toEqual([]);
});

it('a defeated run cannot be ended again', async () => {
  const { session } = await accept(finished(contactEntry(), 'playerLoss'));
  const sent = sink();
  expect(await session.endRun()).toBe('refused');
  expect(endings(sent)).toEqual([]);
});

it('reports a run discarded by an accepted replacement before the new start, and nothing when refused', async () => {
  const sent = sink();
  const { session: locked } = continued(freshLocalDungeon('ending-replace-locked', 5), memory(), lockUnavailable);
  expect(await locked.replace(locked.inspect(), 'ending-refused', 8)).toBe(false);
  expect(endings(sent)).toEqual([]);

  const { session } = continued(freshLocalDungeon('ending-replaced', 5));
  sent.length = 0;
  expect(await session.replace(session.inspect(), 'ending-new', 9)).toBe(true);
  expect(sent.map(item => [item.name, item.properties.ending])).toEqual([['dungeon_ended', 'replaced'], ['dungeon_started', undefined]]);
  expect(endings(sent)[0]).toEqual({ route: 'dungeon', phase: 'exploration', floor_band: '1', mode: 'local', ending: 'replaced' });
});

it('a defeat whose save failed is not reported again when its stored battle is replaced', async () => {
  // The defeat is accepted before its follow-up save; when that save fails, storage keeps the battle-phase run.
  const entry = contactEntry(), lost = finished(entry, 'playerLoss');
  const sent = sink();
  await accept(lost);
  const { session } = continued(lost);
  expect(session.snapshot.phase).toBe('battle');
  expect(await session.replace(session.inspect(), 'ending-after-failed-defeat-save', 9)).toBe(true);
  expect(endings(sent).map(item => item.ending)).toEqual(['defeat']);
  expect(sent.at(-1)!.name).toBe('dungeon_started');
});

it('an End Run with no durable receipt is not reported again when a stored copy is replaced', async () => {
  const run = freshLocalDungeon('ending-local-only', 5);
  const sent = sink();
  // Playing unsaved (storage refused at startup) ends locally without writing an end receipt.
  const localOnly = new DungeonSession(run, createDungeonStorage(() => memory()));
  localOnly.playUnsaved();
  sent.length = 0;
  expect(await localOnly.endRun()).toBe('ended');
  const { session } = continued(run);
  expect(await session.replace(session.inspect(), 'ending-after-local-end', 9)).toBe(true);
  expect(endings(sent).map(item => item.ending)).toEqual(['ended']);
});

it('replacing a defeated run does not end it twice', async () => {
  const { session } = await accept(finished(contactEntry(), 'playerLoss'));
  const sent = sink();
  expect(await session.replace(session.inspect(), 'ending-after-defeat', 9)).toBe(true);
  expect(endings(sent)).toEqual([]);
  expect(sent.map(item => item.name)).toEqual(['dungeon_started']);
});
