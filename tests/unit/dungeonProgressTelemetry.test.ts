import { afterEach, assert, expect, it, vi } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { floorBand } from '../../src/app/dungeonProgressTelemetry';
import { freshDungeon, freshLocalDungeon, startDungeonBattle, travelDungeon, type DungeonState } from '../../src/domain/dungeon';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
import { sanitizeEvent } from '../../src/telemetry/privacy';
import { bindTelemetry, type Properties, type TelemetryEvent } from '../../src/telemetry/telemetry';
import { atCell, atEncounter, atStairApproach, checkedDungeon, dungeonJourney, dungeonVictoryBoundary } from '../helpers/dungeonFixtures';

afterEach(() => bindTelemetry());

function memory() {
  const entries = new Map<string, string>();
  return { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); } };
}
/** A Continued session over a saved state, with a sink recording every analytics event and its dedup key. */
function continued(state: DungeonState, data = memory(), serialize?: ConstructorParameters<typeof DungeonSession>[4]) {
  const storage = createDungeonStorage(() => data);
  assert(storage.save(state).ok);
  const session = new DungeonSession(state, storage, null, undefined, serialize);
  assert(session.continue(session.inspect()));
  return { session, data, storage };
}
function sink() {
  const sent: { name: TelemetryEvent; properties: Properties; key?: string }[] = [];
  bindTelemetry({ event: (name, properties, key) => { sent.push({ name, properties, key }); }, error: vi.fn() });
  return sent;
}
const progress = (sent: ReturnType<typeof sink>) => sent.filter(item => item.name.startsWith('dungeon_'));
const stepTo = (session: DungeonSession, destination: number) => session.step({ ...session.spatialBoundary, destination });
const cleared = (() => { const journey = dungeonJourney(5, 1); assert(journey.won); return journey.state; })();

it('buckets floor depth into bounded bands', () => {
  expect([1, 2, 5, 6, 10, 11, 20, 21, 50, 51, 8192].map(floorBand)).toEqual(['1', '2', '5', '6-10', '6-10', '11-20', '11-20', '21-50', '21-50', '51+', '51+']);
});

it('sends only allowlisted progression properties', () => {
  const result = sanitizeEvent({ uuid: 'e', event: 'dungeon_floor_entered', properties: { route: 'dungeon', phase: 'exploration',
    floor_band: '6-10', direction: 'descend', first_visit: true, mode: 'ranked', slot: 'backup', persistence: 'saved',
    depth: 7, runId: 'secret', revision: 9 } }, '', '', false)!;
  expect(result.properties).toMatchObject({ floor_band: '6-10', direction: 'descend', first_visit: true, mode: 'ranked', slot: 'backup', persistence: 'saved' });
  expect(JSON.stringify(result)).not.toMatch(/secret|depth|revision/);
  const invalid = sanitizeEvent({ uuid: 'e', event: 'dungeon_started', properties: { floor_band: 7, first_visit: 'yes', mode: 'other' } }, '', '', false)!;
  for (const key of ['floor_band', 'first_visit', 'mode']) expect(invalid.properties).not.toHaveProperty(key);
});

it('reports an accepted Continue with its slot and resumed phase, and nothing for a rejected one', () => {
  const sent = sink();
  const { session } = continued(freshLocalDungeon('progress-continue', 5));
  expect(progress(sent)).toEqual([{ name: 'dungeon_continued', key: undefined,
    properties: { route: 'dungeon', phase: 'exploration', floor_band: '1', slot: 'primary', mode: 'local' } }]);
  const stale = session.inspect(); session.inspect();
  expect(session.continue(stale)).toBe(false);
  expect(progress(sent)).toHaveLength(1);

  const made = startDungeonBattle(atEncounter(freshDungeon('progress-battle', 64))); assert(made.ok);
  continued(made.state);
  expect(progress(sent).at(-1)).toMatchObject({ name: 'dungeon_continued', properties: { phase: 'battle', slot: 'primary' } });
});

it('reports an accepted fresh run once and nothing when replacement is refused', async () => {
  const sent = sink();
  const { session: locked } = continued(freshLocalDungeon('progress-locked', 5), memory(), (_task, unavailable) => unavailable(true));
  sent.length = 0;
  expect(await locked.replace(locked.inspect(), 'progress-refused', 8)).toBe(false);
  expect(progress(sent)).toEqual([]);
  const { session } = continued(freshLocalDungeon('progress-old', 5));
  sent.length = 0;
  expect(await session.replace(session.inspect(), 'progress-new', 9)).toBe(true);
  expect(progress(sent)).toEqual([{ name: 'dungeon_started', key: 'progress-new',
    properties: { route: 'dungeon', phase: 'exploration', floor_band: '1', mode: 'local', persistence: 'saved' } }]);
});

it('reports explicit unsaved play as an unsaved fresh run', () => {
  const sent = sink();
  const session = new DungeonSession(freshLocalDungeon('progress-unsaved', 3), createDungeonStorage(() => memory()));
  session.playUnsaved();
  expect(progress(sent)).toEqual([{ name: 'dungeon_started', key: 'progress-unsaved',
    properties: { route: 'dungeon', phase: 'exploration', floor_band: '1', mode: 'local', persistence: 'unsaved' } }]);
});

it('reports first arrival on a floor, then a revisit, only after the travel is published', async () => {
  const sent = sink();
  const { session } = continued(atStairApproach(cleared));
  sent.length = 0;
  const downstairs = cleared.floors[0].descriptor.downstairs;
  expect(await stepTo(session, downstairs)).toBe(true);
  expect(session.snapshot.depth).toBe(2);
  expect(progress(sent)).toEqual([{ name: 'dungeon_floor_entered', key: `${cleared.id}:arrived:2`,
    properties: { route: 'dungeon', phase: 'exploration', floor_band: '2', direction: 'descend', first_visit: true, mode: 'local' } }]);

  const second = atStairApproach(checkedDungeon(travelDungeon(atCell(cleared, downstairs), 'descend', cleared.revision)), 'ascend');
  const { session: back } = continued(second);
  sent.length = 0;
  expect(await stepTo(back, second.floors[1].descriptor.upstairs)).toBe(true);
  expect(progress(sent)).toEqual([{ name: 'dungeon_floor_entered', key: `${second.id}:travel:${back.snapshot.revision}`,
    properties: { route: 'dungeon', phase: 'exploration', floor_band: '1', direction: 'ascend', first_visit: false, mode: 'local' } }]);
});

it('does not report travel whose save was refused, or ordinary steps', async () => {
  const sent = sink();
  const { session, data } = continued(atStairApproach(cleared));
  sent.length = 0;
  createDungeonStorage(() => data).save(freshLocalDungeon('progress-conflict', 2));
  expect(await stepTo(session, cleared.floors[0].descriptor.downstairs)).toBe(false);
  expect(session.snapshot.depth).toBe(1);
  expect(progress(sent)).toEqual([]);
});

it('reports a floor cleared once, when its last required victory is accepted', async () => {
  const boundary = dungeonVictoryBoundary(5, 2); assert(boundary);
  const entry = boundary.snapshot, battle = entry.activeBattle!;
  expect(entry.floors[0].completed).toBe(2);
  const terminal = { ...entry, activeBattle: { ...battle, outcome: 'playerWin' as const,
    units: battle.units.map(unit => unit.side === 'enemy' ? { ...unit, hp: 0 } : unit) } };
  const sent = sink();
  const { session } = continued(terminal);
  sent.length = 0;
  expect(await session.startEncounter()).toBeNull();
  expect(progress(sent)).toEqual([{ name: 'dungeon_floor_cleared', key: `${entry.id}:cleared:1`,
    properties: { route: 'dungeon', phase: expect.any(String), floor_band: '1', mode: 'local' } }]);
  expect(['exploration', 'reward']).toContain(progress(sent)[0].properties.phase);
});
