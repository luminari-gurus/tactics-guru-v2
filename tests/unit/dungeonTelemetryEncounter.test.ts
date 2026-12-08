import { afterEach, assert, expect, it, vi } from 'vitest';
import { DungeonSession, EncounterStartError } from '../../src/app/DungeonSession';
import { freshDungeon } from '../../src/domain/dungeon';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
import { bindTelemetry } from '../../src/telemetry/telemetry';
import { atEncounter } from '../helpers/dungeonFixtures';

// The real BattleSession, except that construction can be made to fail on demand.
const fail = vi.hoisted(() => ({ construct: false }));
vi.mock('../../src/app/BattleSession', async original => {
  const { BattleSession } = await original<typeof import('../../src/app/BattleSession')>();
  return { BattleSession: class extends BattleSession {
    constructor(...args: ConstructorParameters<typeof BattleSession>) {
      if (fail.construct) throw Error('construction defect');
      super(...args);
    }
  } };
});
afterEach(() => { bindTelemetry(); fail.construct = false; });

it('reports a battle that cannot be constructed as encounter_start, not as a save failure', async () => {
  const entries = new Map<string, string>();
  const data = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); } };
  const state = atEncounter(freshDungeon('telemetry-encounter', 64)), storage = createDungeonStorage(() => data);
  assert(storage.save(state).ok);
  const session = new DungeonSession(state, storage, null, () => 0, (task, _unavailable) => { void Promise.resolve().then(task); });
  assert(session.continue(session.inspect()));
  const error = vi.fn(), failures = () => error.mock.calls.map(([, failure, context]) => ({ failure, ...context }));
  bindTelemetry({ event: vi.fn(), error });
  fail.construct = true;
  await expect(session.startEncounter()).rejects.toBeInstanceOf(EncounterStartError);
  expect(failures()).toEqual([{ failure: 'encounter_start', route: 'dungeon', phase: 'battle' }]);
  await session.flushPlaytime();
});
