// Internal delivery only. The caller supplies a dedicated checkpoint key and
// processing clock. Only the compact reference comes from the transport.
import { isRankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission.ts';
import { createRankedDungeonVerificationWorker } from '../../src/server/rankedDungeonVerification.ts';
import { claimMessage, complete, renew } from './processing.mjs';

export async function processDelivery(db, message, key, clock = Date.now) {
  const verify = createRankedDungeonVerificationWorker(key);
  const lease = await claimMessage(db, message, clock());
  if (!lease) return 'skipped';
  const { attempt, replay, checkpoint } = lease;
  // claimMessage checks the original receivedAt against the pinned window.
  // Unsupported pins and unreadable checkpoints are recoverable worker errors.
  if (attempt.runId !== lease.runId || !isRankedDungeonAdmission(attempt, attempt.playerId)) {
    throw new Error('Invalid ranked attempt claim');
  }
  const job = verify(replay, attempt, attempt.playerId, checkpoint);
  if (job.status === 'complete' && !job.result.ok && job.result.reason === 'invalidCheckpoint') {
    throw new Error('Cannot authenticate stored checkpoint');
  }
  const output = job.status === 'pending' ? { status: 'pending', checkpoint: job.checkpoint }
    : job.result.ok ? { status: 'verified', score: job.result.score, stateHash: job.result.stateHash }
    : { status: 'rejected', reason: job.result.reason };

  // Cross an I/O boundary after synchronous work and recheck ownership at commit.
  if (!await renew(db, lease, clock())) return 'leaseLost';
  const committed = await complete(db, lease, output, clock());
  if (committed === false) return 'leaseLost';
  if (committed !== true) throw new Error('Invalid verifier score');
  return output.status;
}
