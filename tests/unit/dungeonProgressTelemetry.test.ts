import { afterEach, assert, expect, it, vi } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { floorBand } from '../../src/app/dungeonProgressTelemetry';
import { freshDungeon, freshLocalDungeon, startDungeonBattle, travelDungeon, type DungeonState } from '../../src/domain/dungeon';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
import { boundaryLedger, resolveKeyedEvent } from '../../src/telemetry/ledger';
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
/** Records what the browser sink would send, through the same bounded ledger it uses. */
function sink() {
  const sent: { name: TelemetryEvent; properties: Properties; key?: string }[] = [], once = boundaryLedger();
  bindTelemetry({ event: (name, properties, key, duplicate) => {
    const chosen = resolveKeyedEvent(once, name, properties, key, duplicate);
    if (chosen) sent.push({ name, properties: chosen, key: chosen === properties ? key : undefined });
  }, error: vi.fn() });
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
  expect(progress(sent).filter(item => item.name !== 'dungeon_ended')).toEqual([{ name: 'dungeon_started', key: 'progress-new',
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
  expect(progress(sent)).toEqual([{ name: 'dungeon_floor_entered', key: undefined,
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

it('reports a floor cleared once, even when its accepted victory is replayed after a reload', async () => {
  const boundary = dungeonVictoryBoundary(5, 2); assert(boundary);
  const entry = boundary.snapshot, battle = entry.activeBattle!;
  expect(entry.floors[0].completed).toBe(2);
  const terminal = { ...entry, activeBattle: { ...battle, outcome: 'playerWin' as const,
    units: battle.units.map(unit => unit.side === 'enemy' ? { ...unit, hp: 0 } : unit) } };
  const sent = sink();
  const { session } = continued(terminal);
  sent.length = 0;
  expect(await session.startEncounter()).toBeNull();
  // A reload that resumes the same terminal battle accepts the victory again under the same key.
  const { session: replay } = continued(terminal);
  expect(await replay.startEncounter()).toBeNull();
  expect([session, replay].map(owner => owner.snapshot.floors[0].completed)).toEqual([3, 3]);
  const floorCleared = progress(sent).filter(item => item.name === 'dungeon_floor_cleared');
  expect(floorCleared).toEqual([{ name: 'dungeon_floor_cleared', key: `${entry.id}:cleared:1`,
    properties: { route: 'dungeon', phase: expect.any(String), floor_band: '1', mode: 'local' } }]);
  expect(['exploration', 'reward']).toContain(floorCleared[0].properties.phase);
});

it('still reports a revisit replayed at a revision rewound by a backup rollback', async () => {
  const downstairs = cleared.floors[0].descriptor.downstairs;
  const second = atStairApproach(checkedDungeon(travelDungeon(atCell(cleared, downstairs), 'descend', cleared.revision)), 'ascend');
  const sent = sink();
  const { session: first } = continued(second);
  expect(await stepTo(first, second.floors[1].descriptor.upstairs)).toBe(true);
  // Rolling back to the same floor-2 save rewinds the revision; the next ascent lands on the same revision.
  const { session: rolledBack } = continued(second);
  expect(await stepTo(rolledBack, second.floors[1].descriptor.upstairs)).toBe(true);
  expect(rolledBack.snapshot.revision).toBe(first.snapshot.revision);
  expect(progress(sent).filter(item => item.name === 'dungeon_floor_entered').map(item => item.properties))
    .toEqual([1, 2].map(() => expect.objectContaining({ direction: 'ascend', first_visit: false })));
});

it('reports a rollback re-arrival at an already counted floor as a revisit instead of dropping it', async () => {
  const start = atStairApproach(cleared), downstairs = cleared.floors[0].descriptor.downstairs;
  const sent = sink();
  const { session: first } = continued(start);
  expect(await stepTo(first, downstairs)).toBe(true);
  // A backup without floor 2 makes the next descent look new to the state, but this tab already counted it.
  const { session: rolledBack } = continued(start);
  expect(await stepTo(rolledBack, downstairs)).toBe(true);
  expect(progress(sent).filter(item => item.name === 'dungeon_floor_entered')).toEqual([
    { name: 'dungeon_floor_entered', key: `${cleared.id}:arrived:2`, properties: expect.objectContaining({ floor_band: '2', first_visit: true }) },
    { name: 'dungeon_floor_entered', key: undefined, properties: expect.objectContaining({ floor_band: '2', first_visit: false }) },
  ]);
});

it('counts adopting an already installed ranked admission as its start, once per run', () => {
  const state = freshLocalDungeon('progress-ranked-installed', 4), data = memory(), storage = createDungeonStorage(() => data);
  assert(storage.save(state).ok);
  const sent = sink();
  for (let load = 0; load < 2; load++) {
    const session = new DungeonSession(state, storage);
    assert(session.continue(session.inspect(), 'primary', true));
  }
  expect(progress(sent)).toEqual([{ name: 'dungeon_started', key: 'progress-ranked-installed',
    properties: { route: 'dungeon', phase: 'exploration', floor_band: '1', mode: 'ranked', persistence: 'saved' } }]);
});
