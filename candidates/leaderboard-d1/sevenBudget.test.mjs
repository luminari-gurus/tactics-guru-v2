import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashJson } from '../../src/domain/contentIdentity.ts';
import { playerFeatPins } from '../../src/domain/rankedDungeonProductionFeats.ts';
import { decodeProductionWorld } from '../../src/domain/rankedProductionSave.ts';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';
import { advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay.ts';
import { verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish.ts';
import { rankedDungeonCheckpointLimits } from '../../src/server/rankedDungeonVerification.ts';
import { fixture, player } from './dispatchFixture.mjs';
import { enqueue } from './finish.mjs';
import { source } from './sevenFixture.mjs';
import { processDelivery } from './verifier.mjs';

const { buildSync } = createRequire(join(process.env.MF_ROOT, 'package.json'))('esbuild');

function measure(t, label, verify) {
  const start = performance.now();
  const cpu = process.threadCpuUsage();
  const output = verify();
  const { user, system } = process.threadCpuUsage(cpu);
  t.diagnostic(`${label} Node wall ${(performance.now() - start).toFixed(1)} ms, thread CPU ${((user + system) / 1000).toFixed(1)} ms`);
  return output;
}

// Count accepted transitions from the verifier's own progress. Commands include
// enemy turns. Charge a feat pick like an item choice. Exclude speculative probes.
function work({ replay, commands, reloads }) {
  return commands + reloads.length + replay.inputs.reduce((sum, group) =>
    sum + (group.type === 'walk' ? group.cells.length : group.type === 'combat' ? 0 : 1), 0);
}

test('measure seven-board prefix reconstruction and lease boundaries', async t => {
  const key = randomBytes(32);
  const id = randomUUID();
  const received = Date.now() - 180000;
  const { lease, result, output } = source(t, key, id, received);
  const { attempt, replay, checkpoint } = lease;
  const window = { ...attempt.ruleset, rulesetId: attempt.rulesetId, runId: id,
    seed: attempt.seed, createdAt: attempt.createdAt };
  const first = measure(t, 'prefix', () => verifyProductionFeatFinish({ ...lease, checkpoint: undefined }, key));
  assert.equal(first.checkpoint, checkpoint);
  assert.deepEqual(measure(t, 'resume', () => verifyProductionFeatFinish(lease, key)), output);
  const prefix = JSON.parse(Buffer.from(checkpoint.split('.')[0], 'base64url').toString());
  const full = JSON.parse(advanceProductionCheckpoint(null, replay, window, received));
  assert.equal(full.battles.at(-1).outcome, 'playerLoss');
  assert.equal(full.battles.length, 12);
  assert.equal(hashJson(decodeProductionWorld(full.world, playerFeatPins).state), result.state_hash);
  assert.equal(result.battles_won, 11);
  assert.equal(result.floors_cleared, 3);
  const picks = prefix.replay.inputs.filter(group => group.type === 'feat').length;
  assert.ok(picks > 0);
  const budget = rankedDungeonCheckpointLimits.work;
  t.diagnostic(`${picks} earned picks, ${work(prefix)} prefix units, ${work(full) - work(prefix)} remaining, ${work(full)} total, ordinary budget ${budget}`);
  assert.ok(work(prefix) > budget && work(full) > work(prefix));

  // Without a browser reload there is no checkpoint boundary at all.
  const uninterrupted = JSON.parse(replay);
  for (const group of uninterrupted.inputs) {
    if (group.type === 'combat') group.decisions = group.decisions.filter(d => d.type !== 'reload');
  }
  const single = measure(t, 'no reload', () => verifyProductionFeatFinish({
    attempt, receivedAt: received, replay: JSON.stringify(uninterrupted),
  }, key));
  assert.equal(single.status, 'verified');
  assert.deepEqual(single.score, output.score);

  const script = buildSync({
    entryPoints: [fileURLToPath(new URL('./jobs.mjs', import.meta.url))],
    bundle: true, format: 'esm', write: false, external: ['node:*'],
  }).outputFiles[0].text;
  const f = await fixture(t, productionFeatBoard, { script, compatibilityFlags: ['nodejs_compat'],
    bindings: { CHECKPOINT_KEY: key.toString('hex') } }, received + 1);
  assert.deepEqual(await f.issue(id, attempt.seed), attempt);
  await enqueue(f.db, player, id, replay, null, received);
  // Observe only successful renewals, excluding claims and lease release.
  await f.db.prepare('CREATE TABLE renewals (revision INTEGER)').run();
  await f.db.prepare(`CREATE TRIGGER observe AFTER UPDATE OF lease_until ON ranked_finish_jobs
    WHEN NEW.lease_id = OLD.lease_id BEGIN INSERT INTO renewals VALUES (NEW.revision); END`).run();
  const body = JSON.stringify({ runId: id });
  async function deliver(label) {
    const worker = await f.worker();
    const start = performance.now();
    const event = await worker.queue('local', [{ id: label, body, timestamp: new Date(), attempts: 1 }]);
    t.diagnostic(`${label} local queue wall ${(performance.now() - start).toFixed(1)} ms`);
    assert.equal(event.outcome, 'ok');
    return event;
  }
  const saved = () => f.db.prepare('SELECT checkpoint, revision, received_at FROM ranked_finish_jobs').first();
  // Synthetic expiry at the first renewal, before real-time queue delivery.
  const times = [received + 10, received + 60010];
  assert.equal(await processDelivery(f.db, body, key, () => times.shift()), 'leaseLost');
  assert.deepEqual(await saved(), { checkpoint: null, revision: 0, received_at: received });
  assert.deepEqual(await f.results(), []);
  // Missing producer leaves the committed prefix available for inspection.
  assert.deepEqual((await deliver('prefix')).retryMessages, [{ msgId: 'prefix', delaySeconds: 60 }]);
  await f.restart();
  assert.deepEqual(await saved(), { checkpoint, revision: 1, received_at: received });
  assert.deepEqual((await deliver('resume')).explicitAcks, ['resume']);
  assert.deepEqual((await deliver('duplicate')).explicitAcks, ['duplicate']);
  assert.deepEqual((await f.db.prepare('SELECT revision FROM renewals ORDER BY rowid').all()).results,
    [{ revision: 0 }, { revision: 1 }]);
  assert.deepEqual(await saved(), { checkpoint: null, revision: 2, received_at: received });
  const rows = await f.results();
  assert.equal(rows.length, 1);
  const [{ accepted_at, ...actual }] = rows;
  assert.ok(accepted_at > attempt.ruleset.finishBy);
  assert.deepEqual(actual, result);
});
