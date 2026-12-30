import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { hashJson } from '../../src/domain/contentIdentity.ts';
import { scoreRankedDungeon } from '../../src/domain/rankedDungeon.ts';
import { playerFeatPins } from '../../src/domain/rankedDungeonProductionFeats.ts';
import { dormantFeatBoard, rangerL4Board, rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions.ts';
import { advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay.ts';
import { decodeProductionWorld } from '../../src/domain/rankedProductionSave.ts';
import { verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish.ts';
import { source } from './sevenFixture.mjs';
import { startSevenSlices } from './sevenSlices.mjs';

function run(t, job, budget, expectedWork, checkpoint, expected) {
  const advance = startSevenSlices(job);
  for (const invalid of [0, -1, 1.5, 25]) assert.throws(() => advance(invalid), RangeError);
  const { attempt } = job;
  const groups = JSON.parse(job.replay).inputs;
  // Count completed noncombat groups independently of the reducer cursor.
  const prior = [0];
  for (const group of groups) {
    prior.push(prior.at(-1) + (group.type === 'combat' ? 0 : group.type === 'walk' ? group.cells.length : 1));
  }
  let total = 0, calls = 0, enemy = 0, move = 0, walk = 0;
  for (;;) {
    const slice = advance(budget);
    calls++;
    assert.ok(slice.work > 0 && slice.work <= (budget ?? 24));
    total += slice.work;
    assert.ok(total <= expectedWork);
    if (slice.status === 'pending') {
      assert.equal(slice.work, budget ?? 24);
      const { inputIndex, decisionIndex, queued, hasPreviousMove, commands, reloads } = slice.cursor;
      const walked = groups[inputIndex].type === 'walk' ? decisionIndex : 0;
      assert.equal(prior[inputIndex] + walked + commands + reloads, total);
      // Observations are detached. The next call must ignore caller edits.
      slice.cursor.inputIndex = -1;
      if (groups[inputIndex].type === 'walk' && decisionIndex) walk++;
      if (queued) enemy++;
      if (hasPreviousMove) move++;
      continue;
    }
    assert.equal(slice.status, 'complete');
    assert.equal(total, expectedWork);
    assert.ok(slice.checkpoint === checkpoint, 'identical format-1 checkpoint bytes');
    const world = decodeProductionWorld(JSON.parse(slice.checkpoint).world, playerFeatPins);
    assert.equal(hashJson(world.state), expected.stateHash);
    assert.deepEqual(scoreRankedDungeon(world.state, attempt, attempt.playerId, playerFeatPins), expected.score);
    assert.throws(() => advance(), /ended/);
    t.diagnostic(`${total} units in ${calls} calls, pauses inside walks ${walk}, queued enemy commands ${enemy}, previous move ${move}`);
    assert.ok(walk && enemy && move);
    return;
  }
}

test('seven-board segmented replay matches the uninterrupted reducer and signed Node finish', t => {
  const key = randomBytes(32);
  const { lease, output } = source(t, key, randomUUID(), 6499);
  const { attempt, receivedAt, replay } = lease;
  const job = { attempt, receivedAt, replay };
  const { runId, seed, createdAt, rulesetId, ruleset } = attempt;
  const window = { ...ruleset, runId, seed, createdAt, rulesetId };
  const checkpoint = advanceProductionCheckpoint(null, replay, window, receivedAt);
  run(t, job, undefined, 732, checkpoint, output);
  run(t, job, 1, 732, checkpoint, output);
  const data = JSON.parse(replay);
  for (const group of data.inputs) {
    if (group.type === 'combat') group.decisions = group.decisions.filter(d => d.type !== 'reload');
  }
  const single = { ...job, replay: JSON.stringify(data) };
  const reference = verifyProductionFeatFinish(single, key);
  assert.equal(reference.status, 'verified');
  run(t, single, undefined, 730, advanceProductionCheckpoint(null, single.replay, window, receivedAt), reference);

  // Force a pause after the move and again after undo, then repeat the move.
  const combat = data.inputs.find(group => group.decisions?.some(d => d.type === 'move'));
  const index = combat.decisions.findIndex(d => d.type === 'move');
  const move = combat.decisions[index];
  combat.decisions.splice(index, 0, move, { type: 'undoMove', unitId: move.unitId });
  const undo = { ...job, replay: JSON.stringify(data) };
  const undoReference = verifyProductionFeatFinish(undo, key);
  assert.equal(undoReference.status, 'verified');
  run(t, undo, 1, 732, advanceProductionCheckpoint(null, undo.replay, window, receivedAt), undoReference);

  assert.equal(startSevenSlices(lease), null);
  for (const board of [dormantFeatBoard, rangerL4Board, rankedDungeonV3]) {
    assert.equal(startSevenSlices({ ...job, attempt: { ...attempt, rulesetId: board.id,
      ruleset: { ...ruleset, ...board } } }), null);
  }
  assert.equal(startSevenSlices({ ...job, receivedAt: ruleset.finishBy }), null);
  assert.equal(startSevenSlices({ ...job, replay: replay.replace(playerFeatPins.mechanicsVersion, 'other') }), null);
  assert.equal(startSevenSlices({ ...job, replay: replay.padEnd(262145) }), null);
  data.inputs[0].cells[0] = -1;
  const invalid = startSevenSlices({ ...job, replay: JSON.stringify(data) });
  assert.deepEqual(invalid(), { status: 'invalid', work: 0 });
  assert.throws(() => invalid(), /ended/);
});
