import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashJson } from '../../src/domain/contentIdentity.ts';
import { scoreRankedDungeon } from '../../src/domain/rankedDungeon.ts';
import { playerFeatPins } from '../../src/domain/rankedDungeonProductionFeats.ts';
import { advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay.ts';
import { decodeProductionWorld } from '../../src/domain/rankedProductionSave.ts';
import { verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish.ts';
import { rankedDungeonCheckpointLimits as limits } from '../../src/server/rankedDungeonVerification.ts';
import { source } from './sevenFixture.mjs';
import { startSevenSlices } from './sevenSlices.mjs';

const loader = createRequire(join(process.env.MF_ROOT, 'package.json')).resolve('tsx');
const child = fileURLToPath(new URL('./sevenRestartChild.mjs', import.meta.url));

function restart(t, job, key, stops, expected) {
  const dir = mkdtempSync(join(tmpdir(), 'seven-restart-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'token');
  let total = 0, peak = 0;
  const { attempt, receivedAt, replay } = job;
  t.diagnostic(`replay ${Buffer.byteLength(replay)} bytes`);
  for (const stop of [...stops, 'finish']) {
    const run = spawnSync(process.execPath, ['--import', loader, child], {
      input: JSON.stringify({ job, file, hex: key.toString('hex'), stop, prior: total }), encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    const { work, bytes, cursor, final, peak: largest } = JSON.parse(run.stdout);
    peak = Math.max(peak, largest);
    total += work;
    if (stop === 'finish') {
      const { runId, seed, createdAt, rulesetId, ruleset } = attempt;
      const window = { ...ruleset, runId, seed, createdAt, rulesetId };
      assert.ok(final === advanceProductionCheckpoint(null, replay, window, receivedAt), 'canonical terminal bytes');
      const { state } = decodeProductionWorld(JSON.parse(final).world, playerFeatPins);
      assert.equal(hashJson(state), expected.stateHash);
      assert.deepEqual(scoreRankedDungeon(state, attempt, attempt.playerId, playerFeatPins), expected.score);
      assert.equal(total, 732);
      assert.ok(peak <= limits.bytes);
      t.diagnostic(`${total} units, peak signed token ${peak} bytes, terminal comparison ${Buffer.byteLength(final)} bytes`);
    } else {
      const token = readFileSync(file, 'utf8');
      assert.equal(bytes, Buffer.byteLength(token));
      if (stop === 'late') assert.equal(cursor.reloads, 2);
      if (stop === 'move') assert.equal(JSON.parse(replay).inputs[cursor.inputIndex].decisions[cursor.decisionIndex].type, 'undoMove');
      if (stop === 'undo') assert.equal(cursor.hasPreviousMove, false);
      t.diagnostic(`${stop} after ${total} units, signed token ${bytes} bytes`);
    }
  }
  return readFileSync(file, 'utf8');
}

test('separate Node processes resume seven-board enemy, reload and undo pauses', t => {
  const key = randomBytes(32);
  const { lease, output } = source(t, key, randomUUID(), 6499);
  const { attempt, receivedAt, replay } = lease;
  const job = { attempt, receivedAt, replay };
  const checkpoint = restart(t, job, key, ['reload', 'enemy', 'late'], output);
  // Compare the pre-existing Node fixture's last reload with the new cursor.
  const body = token => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());
  const prefix = body(lease.checkpoint);
  const resumed = body(checkpoint);
  assert.ok(resumed.world === prefix.world);
  for (const name of ['inputIndex', 'decisionIndex', 'commands', 'battles', 'reloads']) {
    assert.deepEqual(resumed.cursor[name], prefix[name]);
  }
  const saved = { ...job, checkpoint };
  assert.throws(() => startSevenSlices(saved, Buffer.alloc(31)), RangeError);
  assert.equal(startSevenSlices(saved, randomBytes(32)), null);
  assert.equal(startSevenSlices({ ...saved, receivedAt: receivedAt - 1 }, key), null);
  assert.equal(startSevenSlices({ ...saved, replay: replay + ' ' }, key), null);
  assert.equal(startSevenSlices({ ...saved, attempt: { ...attempt, playerId: 'other' } }, key), null);
  for (const bad of [lease.checkpoint, checkpoint.slice(1), 'x'.repeat(limits.bytes + 1)]) {
    assert.equal(startSevenSlices({ ...saved, checkpoint: bad }, key), null);
  }

  const data = JSON.parse(replay);
  for (const group of data.inputs) {
    if (group.type === 'combat') group.decisions = group.decisions.filter(d => d.type !== 'reload');
  }
  const combat = data.inputs.find(group => group.decisions?.some(d => d.type === 'move'));
  const index = combat.decisions.findIndex(d => d.type === 'move');
  const move = combat.decisions[index];
  combat.decisions.splice(index, 0, move, { type: 'undoMove', unitId: move.unitId });
  const undo = { ...job, replay: JSON.stringify(data) };
  const expected = verifyProductionFeatFinish(undo, key);
  assert.equal(expected.status, 'verified');
  restart(t, undo, key, ['move', 'undo'], expected);
});
