import { assert, expect, it } from 'vitest';
import { rankedDungeonReplayLimits, verifyRankedDungeonReplay } from '../../src/domain/rankedDungeonReplay';
import { expectedRankedDungeon, rankedDungeonFixture, rankedDungeonFixtureAttempt as attempt } from '../fixtures/replays/rankedDungeonFixture';

const fixture = rankedDungeonFixture;
const verify = (input: unknown = fixture) => verifyRankedDungeonReplay(JSON.stringify(input), attempt, attempt.playerId);

it('derives the pinned defeat and ranking score from accepted inputs and enemy turns', () => {
  const result = verify();
  assert(result.ok, JSON.stringify(result));
  const { battles, reloads, ...summary } = result;
  const { battles: expectedBattles, reload, ...expected } = expectedRankedDungeon;
  expect(summary).toMatchObject(expected);
  expect(battles.map(({ stateHash, ...receipt }) => receipt)).toEqual(expectedBattles);
  expect(reloads).toEqual([reload]);
}, 30_000);

it('rejects a missing terminal combat and a missing player decision', () => {
  expect(verify({ ...fixture, inputs: fixture.inputs.slice(0, 1) })).toMatchObject({ ok: false, reason: 'missingInput' });
  const inputs = fixture.inputs.slice(0, 2);
  const last = inputs.at(-1)!;
  assert(last.type === 'combat');
  inputs[inputs.length - 1] = { ...last, decisions: last.decisions.slice(0, -1) };
  expect(verify({ ...fixture, inputs })).toMatchObject({ ok: false, reason: 'missingInput' });
}, 30_000);

it('rejects a remote step, an enemy command, an invalid undo, and any action after defeat', () => {
  const inputs = [...fixture.inputs];
  const [walk, combat] = inputs;
  assert(walk.type === 'walk' && combat.type === 'combat');
  expect(verify({ ...fixture, inputs: [{ ...walk, cells: [399] }, ...inputs.slice(1)] }))
    .toMatchObject({ ok: false, reason: 'invalidTransition', inputIndex: 0 });
  for (const first of [{ type: 'endTurn', unitId: 5 }, { type: 'undoMove', unitId: 2 }]) {
    expect(verify({ ...fixture, inputs: [walk, { ...combat, decisions: [first, ...combat.decisions] }, ...inputs.slice(2)] }))
      .toMatchObject({ ok: false, reason: 'invalidTransition', inputIndex: 1, decisionIndex: 0 });
  }
  expect(verify({ ...fixture, inputs: [...inputs, walk] })).toMatchObject({ ok: false, reason: 'invalidTransition' });
}, 30_000);

it('uses production reload rules and rejects undo across the save boundary', () => {
  const inputs = [...fixture.inputs];
  const combat = inputs[1];
  assert(combat.type === 'combat');
  inputs[1] = { ...combat, decisions: [combat.decisions[0], { type: 'reload' }, ...combat.decisions.slice(1)] };
  expect(verify({ ...fixture, inputs })).toMatchObject({ ok: false, reason: 'invalidTransition', inputIndex: 1, decisionIndex: 2 });
});

it('rejects unknown format, rules, RNG, content, ruleset and encounter policy', () => {
  for (const change of [
    { version: 2 }, { versions: { ...fixture.versions, rules: 123 } }, { versions: { ...fixture.versions, rng: 2 } },
    { versions: { ...fixture.versions, content: 'other' } }, { rulesetId: 'another' }, { encounterPolicy: 'dungeon-encounters-v5' },
  ]) {
    expect(verify({ ...fixture, ...change })).toMatchObject({ ok: false, reason: 'unsupportedVersion' });
  }
});

it('refuses client totals or snapshots and binds verification to the issued attempt', () => {
  for (const injected of [{ score: { floorsCleared: 9000 } }, { state: { phase: 'defeat' } }]) {
    expect(verify({ ...fixture, ...injected })).toMatchObject({ ok: false, reason: 'invalidReplay' });
  }
  expect(verify({ ...fixture, seed: fixture.seed + 1 })).toMatchObject({ ok: false, reason: 'attemptMismatch' });
  expect(verifyRankedDungeonReplay(JSON.stringify(fixture), { ...attempt, status: 'abandoned' }, attempt.playerId))
    .toMatchObject({ ok: false, reason: 'attemptMismatch' });
  expect(verifyRankedDungeonReplay(JSON.stringify(fixture), attempt, 'someone-else'))
    .toMatchObject({ ok: false, reason: 'attemptMismatch' });
});

it('applies byte and action limits before replaying a large group', () => {
  expect(verifyRankedDungeonReplay('é'.repeat(rankedDungeonReplayLimits.bytes / 2 + 1), attempt, attempt.playerId))
    .toMatchObject({ ok: false, reason: 'resourceLimit' });
  expect(verify({ ...fixture, inputs: [{ type: 'walk', cells: Array(rankedDungeonReplayLimits.inputs + 1).fill(0) }] }))
    .toMatchObject({ ok: false, reason: 'resourceLimit' });
});
