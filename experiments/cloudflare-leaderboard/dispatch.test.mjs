import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rankedDungeonFixture, rankedDungeonFixtureAttempt } from '../../tests/fixtures/replays/rankedDungeonFixture.ts';
import { rankedDungeonLongFixture } from '../../tests/fixtures/replays/rankedDungeonLongFixture.ts';
import { verifyRankedDungeonReplay, rankedDungeonReplayLimits } from '../../src/domain/rankedDungeonReplay.ts';
import { createRankedDungeonVerificationWorker, rankedDungeonCheckpointLimits } from '../../src/server/rankedDungeonVerification.ts';
import { surveyReplay } from './survey.ts';
import { schema, enqueue, dispatch, claim, commit } from './dispatch.mjs';

const { Miniflare } = createRequire(join(process.env.MF_ROOT, 'package.json'))('miniflare');

async function runtime(dir, run) {
  const mf = new Miniflare({
    host: '127.0.0.1', port: 0, cf: false, modules: true, script: 'export default {}', compatibilityDate: '2026-07-01',
    outboundService: () => new Response(null, { status: 403 }),
    d1Databases: { DB: 'fictional-jobs' }, d1Persist: dir,
  });
  try {
    await run(await mf.getD1Database('DB'));
  } finally {
    await mf.dispose();
  }
}

test('recover missed dispatch, resume and commit once despite duplicate deliveries', async t => {
  const { replay } = rankedDungeonLongFixture(2000);
  await restartWitness(t, replay, {
    score: { battlesWon: 9, floorsCleared: 3 },
    replayBytes: 140725, messageBytes: 34, peakBytes: 33875, restart: 1, sliceLimit: 250,
  });
});

test('reopen and reclaim a signed checkpoint larger than 128 KiB', async t => {
  await restartWitness(t, surveyReplay(), {
    score: { battlesWon: 31, floorsCleared: 9 },
    replayBytes: 204845, messageBytes: 31, peakBytes: 152848, restart: 259, restartBytes: 131730, sliceLimit: 275,
    stateHash: 'sha256:aa333991b9e91536c8a70a02c80a1ba7041f125716059cdb29b1d2cf01d5f87e',
  });
});

async function restartWitness(t, replay, fixture) {
  // Preserve every recorded step, including legal backtracking, in its own group.
  const text = JSON.stringify({ ...replay, inputs: replay.inputs.flatMap(group =>
    group.type === 'walk' ? group.cells.map(cell => ({ type: 'walk', cells: [cell] })) : [group]) });
  const { runId, seed, rulesetId } = replay;
  const attempt = { runId, seed, rulesetId, playerId: 'fixture', status: 'open' };
  const expected = verifyRankedDungeonReplay(text, attempt, attempt.playerId);
  assert.equal(expected.ok, true);
  assert.deepEqual(expected.score, fixture.score);
  if (fixture.stateHash) assert.equal(expected.stateHash, fixture.stateHash);
  assert.equal(Buffer.byteLength(text), fixture.replayBytes);
  assert.equal(rankedDungeonReplayLimits.bytes, 262144);
  assert.equal(rankedDungeonCheckpointLimits.bytes, 262144);
  assert.ok(Buffer.byteLength(text) > 131072 && Buffer.byteLength(text) <= 262144);
  const tooLarge = 'é'.repeat(131073); // Only a UTF-8 rejection probe.
  const key = randomBytes(32);
  const dir = await mkdtemp(join(tmpdir(), 'fictional-jobs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pending = { runId, status: 'pending' };
  const verified = { runId, status: 'verified' };
  const message = JSON.stringify({ runId });
  assert.ok(Buffer.byteLength(message) <= 76);
  assert.equal(Buffer.byteLength(message), fixture.messageBytes);
  let now = 1, peak = 0, slices = 0;
  async function delivery(db) {
    const sent = [];
    await dispatch(db, now, body => sent.push(body));
    assert.deepEqual(sent, [message]);
    return sent[0];
  }
  function processSlice(verify, lease) {
    const { playerId, runId, seed, rulesetId, checkpoint } = lease;
    const pinned = { playerId, runId, seed, rulesetId, status: 'open' };
    assert.deepEqual(pinned, attempt);
    assert.ok(lease.replay === text);
    assert.equal(lease.revision, slices++);
    assert.equal(Boolean(checkpoint), lease.revision > 0);
    const output = verify(lease.replay, pinned, playerId, checkpoint ?? undefined);
    assert.ok(output.work <= rankedDungeonCheckpointLimits.work);
    if (output.status === 'pending') peak = Math.max(peak, Buffer.byteLength(output.checkpoint));
    return output;
  }

  await runtime(dir, async db => {
    await db.prepare(schema).run();
    await assert.rejects(enqueue(db, attempt, tooLarge), /Evidence too large/);
    assert.deepEqual(await enqueue(db, attempt, text), pending);
    await assert.rejects(enqueue(db, attempt, text + ' '), /Submission conflict/);
    // Stop after the receipt, before sending anything.
  });

  let abandoned;
  await runtime(dir, async db => {
    const first = await delivery(db);
    assert.deepEqual(await enqueue(db, attempt, text), pending);
    const duplicate = await delivery(db);
    const [a, b] = await Promise.all([claim(db, first, now), claim(db, duplicate, now)]);
    assert.equal([a, b].filter(Boolean).length, 1);
    let lease = a ?? b;
    await assert.rejects(commit(db, lease, { status: 'pending', checkpoint: tooLarge }, now), /Evidence too large/);
    const verify = createRankedDungeonVerificationWorker(key);
    while (slices < fixture.restart - 1) {
      const step = processSlice(verify, lease);
      assert.equal(step.status, 'pending');
      assert.equal(await commit(db, lease, step, now), true);
      lease = await claim(db, await delivery(db), now);
    }
    assert.ok(peak <= 131072);
    const output = processSlice(verify, lease);
    assert.equal(output.status, 'pending');
    assert.equal(await commit(db, lease, output, now), true);
    assert.equal(await commit(db, lease, output, now), false);
    abandoned = await claim(db, await delivery(db), now);
    assert.ok(abandoned.checkpoint === output.checkpoint);
    assert.equal(abandoned.revision, fixture.restart);
    if (fixture.restartBytes) {
      assert.equal(Buffer.byteLength(abandoned.checkpoint), fixture.restartBytes);
      assert.ok(Buffer.byteLength(abandoned.checkpoint) > 131072);
      assert.ok(Buffer.byteLength(abandoned.checkpoint) <= rankedDungeonCheckpointLimits.bytes);
    }
  });

  await runtime(dir, async db => {
    const verify = createRankedDungeonVerificationWorker(key);
    now += 59_999;
    await dispatch(db, now, () => assert.fail('active lease'));
    assert.equal(await claim(db, message, now), null);
    now++;
    const stale = verify(abandoned.replay, attempt, attempt.playerId, abandoned.checkpoint);
    assert.equal(await commit(db, abandoned, stale, now), false);
    const reclaimed = await claim(db, await delivery(db), now);
    assert.notEqual(reclaimed.leaseId, abandoned.leaseId);
    assert.equal(reclaimed.revision, abandoned.revision);
    assert.ok(reclaimed.checkpoint === abandoned.checkpoint);
    const resumed = processSlice(verify, reclaimed);
    assert.ok(stale.checkpoint === resumed.checkpoint);
    assert.equal(await commit(db, abandoned, stale, now), false);
    assert.equal(await commit(db, reclaimed, resumed, now), true);
    for (;;) {
      assert.ok(slices < fixture.sliceLimit);
      const lease = await claim(db, await delivery(db), now);
      const output = processSlice(verify, lease);
      if (output.status === 'complete') {
        assert.deepEqual(output.result, expected);
        now += 60_000;
        const winner = await claim(db, await delivery(db), now);
        assert.equal(await commit(db, lease, output, now), false);
        const final = verify(winner.replay, attempt, attempt.playerId, winner.checkpoint);
        assert.deepEqual(final, output);
        assert.equal(await commit(db, winner, final, now), true);
        assert.equal(await commit(db, winner, final, now), false);
        assert.equal(await commit(db, lease, output, now), false);
        break;
      }
      assert.equal(await commit(db, lease, output, now), true);
    }
  });

  await runtime(dir, async db => {
    assert.equal(await claim(db, message, now), null);
    await dispatch(db, now, () => assert.fail('terminal dispatch'));
    await assert.rejects(enqueue(db, { ...attempt, rulesetId: 'later' }, text), /Submission conflict/);
    assert.deepEqual(await enqueue(db, attempt, text), verified);
    const { results } = await db.prepare('SELECT runId, rulesetId, status, revision, replay, checkpoint, result FROM jobs').all();
    assert.deepEqual(results, [{ ...verified, rulesetId, revision: slices, replay: null, checkpoint: null,
      result: JSON.stringify({ score: expected.score, stateHash: expected.stateHash }) }]);
  });
  assert.equal(peak, fixture.peakBytes);
  t.diagnostic(JSON.stringify({ restart: fixture.restart, restartBytes: Buffer.byteLength(abandoned.checkpoint),
    replayBytes: Buffer.byteLength(text), peakCheckpointBytes: peak,
    messageBytes: Buffer.byteLength(message), slices }));
}

test('a failed send leaves its job retryable while a later reference settles first', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fictional-pair-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await runtime(dir, async db => {
    await db.prepare(schema).run();
    const ids = ['first', 'second'];
    const [first, second] = ids.map(runId => JSON.stringify({ runId }));
    for (const runId of ids) {
      const attempt = { ...rankedDungeonFixtureAttempt, runId };
      const replay = JSON.stringify(rankedDungeonFixture).replaceAll(rankedDungeonFixture.runId, runId);
      assert.deepEqual(await enqueue(db, attempt, replay), { runId, status: 'pending' });
    }

    // Hold both references and deliver them in reverse order, then let both
    // leases expire to exercise dispatch recovery without another enqueue.
    const held = [];
    await dispatch(db, 0, body => held.push(body));
    assert.deepEqual(held, [first, second]);
    assert.equal((await claim(db, held[1], 0)).runId, 'second');
    assert.equal((await claim(db, held[0], 0)).runId, 'first');

    let now = 60_000;
    const sent = [];
    const failure = Error('fictional send failure');
    await assert.rejects(dispatch(db, now, async body => {
      if (body === first) throw failure;
      sent.push(body);
    }), error => error instanceof AggregateError && error.errors.length === 1 &&
      error.errors[0].cause === failure && error.errors[0].message.includes('first'));
    assert.deepEqual(sent, [second]);

    async function settle(message, runId) {
      const lease = await claim(db, message, now);
      assert.equal(lease.runId, runId);
      const attempt = { ...rankedDungeonFixtureAttempt, runId };
      const result = verifyRankedDungeonReplay(lease.replay, attempt, attempt.playerId);
      assert.equal(result.ok, true);
      assert.equal(await commit(db, lease, { status: 'complete', result }, ++now), true);
      assert.equal(await claim(db, message, now), null);
    }

    // Deliver in reverse admission order. The older job is still eligible.
    await settle(sent[0], 'second');
    await dispatch(db, now, body => sent.push(body));
    assert.deepEqual(sent, [second, first]);
    await settle(sent[1], 'first');
    assert.deepEqual((await db.prepare('SELECT runId, status, revision FROM jobs ORDER BY runId').all()).results,
      ids.map(runId => ({ runId, status: 'verified', revision: 1 })));
  });
});
