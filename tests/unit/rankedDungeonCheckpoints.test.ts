import { createHmac } from 'node:crypto';
import { assert, expect, it } from 'vitest';
import { verifyRankedDungeonReplay, type RankedDungeonReplayProgress } from '../../src/domain/rankedDungeonReplay';
import { createRankedDungeonVerificationWorker, rankedDungeonCheckpointLimits, type RankedDungeonVerificationJob } from '../../src/server/rankedDungeonVerification';
import { rankedDungeonFixture as replay, rankedDungeonFixtureAttempt as attempt } from '../fixtures/replays/rankedDungeonFixture';

const key = Buffer.alloc(32, 71);
const text = JSON.stringify(replay);
const playerId = attempt.playerId;
type PendingJob = Extract<RankedDungeonVerificationJob, { status: 'pending' }>;

function payload(token: string): { version: number; identity: string; progress: RankedDungeonReplayProgress } {
  return JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
}

function pending(job: RankedDungeonVerificationJob) {
  assert(job.status === 'pending', JSON.stringify(job));
  expect(job.checkpoint.length).toBeLessThanOrEqual(rankedDungeonCheckpointLimits.bytes);
  expect(job).not.toHaveProperty('result');
  return job;
}

it('resumes after move and enemy checkpoints and matches the full result through the explicit browser reload', () => {
  const initial = createRankedDungeonVerificationWorker(key, 9);
  const single = createRankedDungeonVerificationWorker(key, 1);
  let job = pending(initial(text, attempt, playerId));
  // The first battle opens with derived enemy commands. Stop just after the reversible player move.
  for (let i = 0; !payload(job.checkpoint).progress.battle?.previousMove && i < 20; i++) {
    job = pending(single(text, attempt, playerId, job.checkpoint));
  }
  const moved = payload(job.checkpoint).progress;
  expect(moved.battle?.previousMove?.move).toEqual({ type: 'move', unitId: 2, to: { x: 5, y: 6 } });
  const undo = pending(single(text, attempt, playerId, job.checkpoint));
  expect(single(text, attempt, playerId, job.checkpoint)).toEqual(undo);
  expect(payload(undo.checkpoint).progress.battle?.undoUsed).toBe(true);
  expect(payload(undo.checkpoint).progress.dungeon.stats!.movesTaken).toBe(moved.dungeon.stats!.movesTaken - 1);
  job = undo;

  // Stop inside a derived plan, with commands still queued for the same enemy.
  for (let i = 0; !payload(job.checkpoint).progress.battle?.enemyQueue.length && i < 20; i++) {
    job = pending(single(text, attempt, playerId, job.checkpoint));
  }
  expect(payload(job.checkpoint).progress.battle?.enemyQueue.length).toBeGreaterThan(0);

  // A new factory models a worker restart, restoring only the persisted token.
  const worker = createRankedDungeonVerificationWorker(key);
  let result: RankedDungeonVerificationJob = job;
  let reloadSeen = false;
  let jobs = 0;
  while (result.status === 'pending' && jobs++ < 30) {
    const previous: PendingJob = result;
    result = worker(text, attempt, playerId, previous.checkpoint);
    expect(result.work).toBeLessThanOrEqual(rankedDungeonCheckpointLimits.work);
    if (!reloadSeen && result.status === 'pending' && payload(result.checkpoint).progress.reloads.length === 1) {
      // Replay the same slice at single-action granularity to touch the exact reload boundary.
      let edge: PendingJob = previous;
      for (let i = 0; payload(edge.checkpoint).progress.reloads.length === 0 && i < rankedDungeonCheckpointLimits.work; i++) {
        edge = pending(single(text, attempt, playerId, edge.checkpoint));
      }
      const reloaded = payload(edge.checkpoint).progress;
      expect(reloaded.reloads).toHaveLength(1);
      expect(reloaded.battle).toMatchObject({ previousMove: null, undoUsed: true });
      reloadSeen = true;
      result = edge;
    }
  }
  expect(reloadSeen).toBe(true);
  assert(result.status === 'complete', 'Verification did not terminate');
  expect(result.result).toEqual(verifyRankedDungeonReplay(text, attempt, playerId));
  expect(result.result).toMatchObject({ ok: true, depth: 2, score: { floorsCleared: 1, battlesWon: 4 } });
}, 60_000);

it('rejects tampering, another signer, a different run, player or transcript, and an obsolete format', () => {
  const worker = createRankedDungeonVerificationWorker(key, 1);
  const { checkpoint } = pending(worker(text, attempt, playerId));
  const invalid = { status: 'complete', work: 0, result: { ok: false, reason: 'invalidCheckpoint' } };
  const [body, signature] = checkpoint.split('.');
  expect(worker(text, attempt, playerId, (body[0] === 'x' ? 'y' : 'x') + body.slice(1) + '.' + signature)).toEqual(invalid);
  expect(worker(text, attempt, playerId, 'x'.repeat(rankedDungeonCheckpointLimits.bytes + 1))).toEqual(invalid);
  expect(createRankedDungeonVerificationWorker(Buffer.alloc(32, 72))(text, attempt, playerId, checkpoint)).toEqual(invalid);
  expect(worker(text + '\n', attempt, playerId, checkpoint)).toEqual(invalid);
  expect(worker(text, { ...attempt, playerId: 'another' }, 'another', checkpoint)).toEqual(invalid);
  expect(worker(JSON.stringify({ ...replay, runId: 'different-run' }), { ...attempt, runId: 'different-run' }, playerId, checkpoint))
    .toEqual(invalid);

  const old = Buffer.from(JSON.stringify({ ...payload(checkpoint), version: 0 })).toString('base64url');
  const oldSignature = createHmac('sha256', key).update('ranked-dungeon-checkpoint\0' + old).digest('base64url');
  expect(worker(text, attempt, playerId, old + '.' + oldSignature)).toEqual(invalid);
  expect(worker(text, { ...attempt, status: 'replaced' }, playerId, checkpoint))
    .toMatchObject({ status: 'complete', work: 0, result: { ok: false, reason: 'attemptMismatch' } });
});

it('rejects a missing decision encountered after resumption', () => {
  const incomplete = JSON.stringify({ ...replay, inputs: [replay.inputs[0], { type: 'combat', decisions: [] }] });
  const first = pending(createRankedDungeonVerificationWorker(key, 9)(incomplete, attempt, playerId));
  expect(createRankedDungeonVerificationWorker(key)(incomplete, attempt, playerId, first.checkpoint))
    .toMatchObject({ status: 'complete', result: { ok: false, reason: 'missingInput', inputIndex: 1, decisionIndex: 0 } });
});

it('bounds the worker configuration', () => {
  expect(() => createRankedDungeonVerificationWorker(Buffer.alloc(16))).toThrow(RangeError);
  for (const limit of [0, 0.5, rankedDungeonCheckpointLimits.work + 1, Infinity]) {
    expect(() => createRankedDungeonVerificationWorker(key, limit)).toThrow(RangeError);
  }
});
