import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { dungeonFeatJourney as journey } from '../../src/domain/dungeonFeatJourney';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { freshLocalDungeon } from '../../src/domain/dungeon';
import { planFixtureContact, planFixtureReadyApproach } from '../helpers/issue726DurableContact';
import { recordFixtureVictory, recordFixtureDefeat } from '../helpers/issue726VictoryRoute';

const id = 'durable-ready-fixture';
async function read(text: string | null) {
  assert(text);
  const value = await journey.read(text);
  assert(value);
  return value;
}
async function walk(start: Awaited<ReturnType<typeof read>>, ...path: number[]) {
  let state = start;
  for (const destination of path) state = await read(await journey.next(state, {
    type: 'step', command: { id, depth: 1, revision: state.revision, destination },
  }));
  return state;
}
it('replays the legal vault, settles once and carries only the confirmed skill into the next encounter', async () => {
  const start = await read(journey.fresh(id, 73));
  const origin = planFixtureReadyApproach(id, 73, [25,26,46]); assert(origin);
  const frame = await planFixtureContact(origin, { id, depth: 1, revision: 3, destination: 66 }); assert(frame);
  const recorded = await recordFixtureVictory(frame); assert(recorded);
  let state = await walk(start, 25, 26, 46, 66);
  expect(state.battle?.state).toEqual(frame.initial);
  const pick = { type: 'pick', heroId: 'fighter', earnedTier: 2, candidateId: 'class-feat:fighter:taunt' } as const;
  expect(await journey.next(state, pick)).toBeNull();
  for (const command of [...recorded.commands, recorded.command]) {
    const previous = state.revision;
    state = await read(await journey.next(state, { type: 'turn', command }));
    expect(state.revision).toBe(previous + 1);
    if (state.battle) expect(state.battle.stats?.boundary).toEqual({ battle: 0, command: state.battle.state.commandCount });
  }
  expect(state.battle).toBeNull();
  expect(state.save.party.map(h => [h.xp, h.hp])).toEqual([[70,24],[0,0],[0,0]]);
  expect(state.view.floors[0].loot).toHaveLength(1);
  const playerMoves = recorded.commands.filter(command => command.type === 'move' && command.unitId <= 3);
  expect(state.view.stats).toMatchObject({ coverage: 'whole-run', enemiesKilled: 2, movesTaken: 3 + playerMoves.length,
    boundary: { battle: 0, command: recorded.state.commandCount } });
  expect(await journey.next(state, { type: 'turn', command: recorded.command })).toBeNull();
  expect(await journey.next(state, { ...pick, earnedTier: 4 })).toBeNull();
  const chosen = await read(await journey.next(state, pick));
  expect(await journey.next(chosen, pick)).toBeNull();
  expect(chosen.view.stats).toEqual(state.view.stats);
  const next = await walk(chosen, 66, 86, 85);
  expect(next.battle?.catalog.abilities['ability:taunt']).toBeDefined();
  expect(next.battle?.catalog.abilities['ability:second_wind']).toBeUndefined();
  assert(next.battle);
  const live = new BattleSession(next.battle.catalog, next.battle.initial, next.battle.initial.seed, undefined, true);
  if (live.phase === 'player') assert(live.prepare({ type: 'endTurn', unitId: live.active.id }).ok);
  assert(live.phase === 'enemy' ? live.nextEnemy() : live.confirm());
  const command = live.replay!.commands[0];
  const nextBytes = await journey.next(next, { type: 'turn', command });
  const continued = await read(nextBytes);
  expect(continued.battle?.state).toEqual(live.state);
  expect(continued.battle?.stats).toEqual({ ...chosen.view.stats,
    movesTaken: chosen.view.stats!.movesTaken + 2, boundary: { battle: 1, command: 1 } });
  expect((await read(nextBytes)).battle?.stats).toEqual(continued.battle?.stats);
});
it('refuses legacy records, non-contact, malformed commands, wrong version and noncanonical active bytes', async () => {
  const old = encodeDungeon(freshLocalDungeon(id, 73)); assert(old.ok);
  expect(await journey.read(old.text)).toBeNull();
  const state = await walk(await read(journey.fresh(id, 73)), 25, 26, 46);
  const text = await journey.next(state, { type: 'step', command: { id, depth: 1, revision: 3, destination: 66 } });
  assert(text);
  const { digest: _, ...body } = JSON.parse(text);
  for (const change of [{ destination: 26 }, { format: 2 }, { commands: [{ type: 'endTurn', unitId: 99 }] }]) {
    const bad = { ...body, ...change };
    expect(await journey.read(canonical({ ...bad, digest: hashJson(bad) }))).toBeNull();
  }
  expect(await journey.read(text + ' ')).toBeNull();
});

it('retains a replayed defeat boundary without counting enemy movement or allowing a new action', async () => {
  const origin = planFixtureReadyApproach(id, 73, [25,26,46]); assert(origin);
  const frame = await planFixtureContact(origin, { id, depth: 1, revision: 3, destination: 66 }); assert(frame);
  const recorded = await recordFixtureDefeat(frame); assert(recorded);
  let state = await walk(await read(journey.fresh(id, 73)), 25, 26, 46, 66);
  for (const command of [...recorded.commands, recorded.command])
    state = await read(await journey.next(state, { type: 'turn', command }));
  expect(state.ended).toBe(true);
  expect(state.view.stats).toMatchObject({ enemiesKilled: 0, movesTaken: 3,
    boundary: { battle: 0, command: recorded.state.commandCount } });
  expect(await journey.next(state, { type: 'turn', command: recorded.command })).toBeNull();
});
