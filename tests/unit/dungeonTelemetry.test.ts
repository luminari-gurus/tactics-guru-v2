import { afterEach, assert, expect, it, vi } from 'vitest';
import { DungeonSession, inspectionIssue } from '../../src/app/DungeonSession';
import { resolveAppEntry, telemetryEligible } from '../../src/app/routes';
import { freshDungeon, startDungeonBattle } from '../../src/domain/dungeon';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite, type DungeonInspection } from '../../src/persistence/dungeonStorage';
import { classifySaveIssue, syncDungeonTelemetryPhase } from '../../src/telemetry/dungeon';
import { sanitizeEvent } from '../../src/telemetry/privacy';
import { bindTelemetry, setTelemetryContext, telemetryContext } from '../../src/telemetry/telemetry';
import { atEncounter } from '../helpers/dungeonFixtures';

afterEach(() => { bindTelemetry(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function memory() {
  const entries = new Map<string, string>();
  return { entries, data: { getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); } } };
}
function saved(serialize?: ConstructorParameters<typeof DungeonSession>[4], battle = false) {
  const { entries, data } = memory();
  let state = freshDungeon('telemetry-fixture', 64);
  if (battle) { const made = startDungeonBattle(atEncounter(state)); assert(made.ok); state = made.state; }
  const storage = createDungeonStorage(() => data);
  assert(storage.save(state).ok);
  const session = new DungeonSession(state, storage, null, () => 0, serialize);
  assert(session.continue(session.inspect()));
  return { state, entries, data, storage, session };
}
function sink() {
  const event = vi.fn(), error = vi.fn();
  bindTelemetry({ event, error });
  return { event, error, failures: () => error.mock.calls.map(([, failure, context]) => ({ failure, ...context })) };
}

it('collects only on eligible entries, including prefixed base paths', () => {
  for (const base of ['/', '/tactics/']) {
    const root = base.replace(/\/$/, '');
    expect(telemetryEligible(resolveAppEntry(`${root}/`, '?game=dungeon', base))).toBe(true);
    expect(telemetryEligible(resolveAppEntry(`${root}/dungeon`, '', base))).toBe(false);
    expect(telemetryEligible(resolveAppEntry(`${root}/`, '', base))).toBe(false);
    expect(telemetryEligible(resolveAppEntry(`${root}/qbert`, '', base))).toBe(false);
    for (const route of ['battle', 'run', 'map']) expect(telemetryEligible(resolveAppEntry(`${root}/${route}`, '', base))).toBe(true);
  }
});

it('classifies storage refusal reasons into a fixed set without raw text', () => {
  expect(classifySaveIssue('changed')).toBe('conflict');
  expect(classifySaveIssue('uncertainWrite')).toBe('uncertain');
  expect(classifySaveIssue('unavailable')).toBe('unavailable');
  expect(classifySaveIssue('security')).toBe('unavailable');
  expect(classifySaveIssue('quota')).toBe('quota');
  expect(classifySaveIssue('recoveryRequired')).toBe('recovery_required');
  expect(classifySaveIssue('this dungeon has ended')).toBe('ended');
  expect(classifySaveIssue('this dungeon has ended in defeat')).toBe('ended');
  expect(classifySaveIssue('this dungeon has already ended')).toBe('ended');
  expect(classifySaveIssue('ranked replay could not be saved')).toBe('other');
  expect(classifySaveIssue('secret user text')).toBe('other');
  expect(classifySaveIssue(undefined)).toBe('other');
});

it('keeps only allowlisted dungeon context in sent payloads', () => {
  const result = sanitizeEvent({ uuid: 'e', event: '$exception', properties: {
    route: 'dungeon', phase: 'exploration', save_issue: 'exclusive_access', failure: 'save_write',
    seed: 64, runId: 'secret', cell: 12, party: ['mage'], reason: 'secret', $exception_list: [],
  } }, 'https://game.invalid', 'release', false)!;
  expect(result.properties).toMatchObject({ route: 'dungeon', phase: 'exploration', save_issue: 'exclusive_access' });
  expect(JSON.stringify(result)).not.toMatch(/secret|seed|runId|cell|party|"reason"/);
  const invalid = sanitizeEvent({ uuid: 'e', event: 'app_entered', properties: { route: 'dungeon', phase: 'ready', save_issue: 'raw text' } }, '', '', false)!;
  expect(invalid.properties).toMatchObject({ route: 'dungeon' });
  expect(invalid.properties).not.toHaveProperty('phase');
  expect(invalid.properties).not.toHaveProperty('save_issue');
});

it('reports exclusive-access refusal once per save as a sanitized save_write failure', async () => {
  const { session } = saved((_task, unavailable) => unavailable(true));
  const { failures } = sink();
  expect(await session.save()).toBe(false);
  expect(failures()).toEqual([{ failure: 'save_write', route: 'dungeon', phase: 'exploration', save_issue: 'exclusive_access' }]);
});

it('classifies conflicting and damaged saves without sending reason text', async () => {
  const { session, data } = saved();
  const { failures, error } = sink();
  assert(createDungeonStorage(() => data).save(freshDungeon('other-tab', 7)).ok);
  expect(await session.save()).toBe(false);
  expect(failures()).toContainEqual(expect.objectContaining({ failure: 'save_write', save_issue: 'conflict' }));
  error.mockClear();
  data.setItem(DUNGEON_KEYS.primary, 'damaged');
  session.inspect();
  expect(failures()).toContainEqual({ failure: 'save_read', route: 'dungeon', phase: 'exploration', save_issue: 'recovery_required' });
  expect(JSON.stringify(error.mock.calls)).not.toContain('damaged');
});

it('does not report blocked moves or rejected commands as errors', async () => {
  const { session } = saved();
  const { error } = sink();
  expect(await session.step({ ...session.spatialBoundary, destination: -1 })).toBe(false);
  expect(error).not.toHaveBeenCalled();
});

it('tracks the dungeon lifecycle phase in shared context', async () => {
  saved();
  expect(telemetryContext().phase).toBe('exploration');
  saved(undefined, true);
  expect(telemetryContext().phase).toBe('battle');
});

it('telemetry sink failures cannot change dungeon saves', async () => {
  const { session } = saved((_task, unavailable) => unavailable());
  bindTelemetry({ event() { throw Error('blocked'); }, error() { throw Error('blocked'); } });
  const before = session.snapshot;
  await expect(session.save()).resolves.toBe(false);
  expect(session.snapshot).toEqual(before);
});

it('reports exclusive-access refusal of removal and reset under their own failure codes', async () => {
  const { session } = saved((_task, unavailable) => unavailable(true));
  const { failures } = sink();
  expect(await session.remove('backup', session.inspect())).toBe(false);
  expect(await session.replace(session.inspect(), 'telemetry-next', 9)).toBe(false);
  expect(failures()).toEqual([
    { failure: 'save_remove', route: 'dungeon', phase: 'exploration', save_issue: 'exclusive_access' },
    { failure: 'save_reset', route: 'dungeon', phase: 'exploration', save_issue: 'exclusive_access' },
  ]);
});

it('summarizes each inspection as one save_read report with the most severe issue', () => {
  const slot = (status: string, reason = 'corrupt') => status === 'invalid' ? { status, text: 'x', reason } : { status, text: null };
  const review = (primary: ReturnType<typeof slot>, backup: ReturnType<typeof slot>) => ({ primary, backup }) as unknown as DungeonInspection;
  expect(inspectionIssue(review(slot('invalid'), slot('unavailable')))).toBe('recovery_required');
  expect(inspectionIssue(review(slot('unavailable'), slot('invalid', 'incompatible')))).toBe('incompatible');
  expect(inspectionIssue(review(slot('missing'), slot('unavailable')))).toBe('unavailable');
  expect(inspectionIssue(review(slot('missing'), slot('missing')))).toBeNull();

  const { session, data } = saved();
  const { failures } = sink();
  data.setItem(DUNGEON_KEYS.primary, 'damaged'); data.setItem(DUNGEON_KEYS.backup, 'damaged');
  session.inspect();
  expect(failures()).toEqual([{ failure: 'save_read', route: 'dungeon', phase: 'exploration', save_issue: 'recovery_required' }]);
});

it('restores the dungeon phase once a battle no longer owns the shared context', () => {
  setTelemetryContext({ phase: 'player' });
  syncDungeonTelemetryPhase('battle', true);
  expect(telemetryContext().phase).toBe('player');
  setTelemetryContext({ phase: 'ended' });
  syncDungeonTelemetryPhase('battle');
  expect(telemetryContext().phase).toBe('battle');
});

it('does not treat an exception from a started write task as lock unavailability', async () => {
  vi.stubGlobal('navigator', { locks: { request: async (_key: string, ...args: unknown[]) => (args.at(-1) as (lock: object) => unknown)({}) } });
  const unavailable = vi.fn();
  serializeBrowserDungeonWrite(() => { throw Error('task defect'); }, unavailable);
  let ran = false;
  serializeBrowserDungeonWrite(() => { ran = true; }, unavailable);
  await vi.waitFor(() => expect(ran).toBe(true));
  expect(unavailable).not.toHaveBeenCalled();
  vi.stubGlobal('navigator', { locks: { request: async () => { throw Error('lock failure'); } } });
  serializeBrowserDungeonWrite(() => {}, unavailable);
  await vi.waitFor(() => expect(unavailable).toHaveBeenCalledTimes(1));
});

it('restores the dungeon phase once the battle session is no longer live', async () => {
  const { session } = saved(undefined, true);
  const battle = await session.startEncounter();
  assert(battle);
  expect(telemetryContext().phase).toBe('player');
  session.syncTelemetryPhase();
  expect(telemetryContext().phase).toBe('player');
  battle.dispose();
  session.syncTelemetryPhase();
  expect(telemetryContext().phase).toBe('battle');
});

it('tells the player when a write task fails unexpectedly, without reporting a save failure', async () => {
  const { session } = saved();
  const { failures } = sink();
  const rethrown = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => {});
  vi.spyOn(session as unknown as { stepNow: () => boolean }, 'stepNow').mockImplementation(() => { throw Error('task defect'); });
  expect(await session.step({ ...session.spatialBoundary, destination: -1 })).toBe(false);
  expect(session.status).toContain('an unexpected error occurred');
  expect(failures()).toEqual([]);
  expect(rethrown).toHaveBeenCalledOnce();
});
