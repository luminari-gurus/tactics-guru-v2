// Internal delivery only. The caller supplies a dedicated checkpoint key and
// processing clock. Only the compact reference comes from the transport.
import { isPlayableDungeonAdmission } from '../../src/domain/rankedDungeonAdmission.ts';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';
import { verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish.ts';
import { createRankedDungeonVerificationWorker } from '../../src/server/rankedDungeonVerification.ts';
import { claimMessage, complete, renew } from './processing.mjs';

export async function processDelivery(db, message, key, clock = Date.now) {
  const verify = createRankedDungeonVerificationWorker(key);
  const lease = await claimMessage(db, message, clock());
  if (!lease) return 'skipped';
  const { attempt, replay, checkpoint } = lease;
  // claimMessage checks the original receivedAt against the pinned window.
  // Unsupported pins and unreadable checkpoints are recoverable worker errors.
  if (attempt.runId !== lease.runId || !isPlayableDungeonAdmission(attempt, attempt.playerId)) {
    throw new Error('Invalid ranked attempt claim');
  }
  const output = attempt.rulesetId === productionFeatBoard.id
    ? verifyProductionFeatFinish(lease, key)
    : ordinaryOutput(verify, replay, attempt, checkpoint);

  // Cross an I/O boundary after synchronous work and recheck ownership at commit.
  if (!await renew(db, lease, clock())) return 'leaseLost';
  const committed = await complete(db, lease, output, clock());
  if (committed === false) return 'leaseLost';
  if (committed !== true) throw new Error('Invalid verifier score');
  return output.status;
}

function ordinaryOutput(verify, replay, attempt, checkpoint) {
  const job = verify(replay, attempt, attempt.playerId, checkpoint);
  if (job.status === 'complete' && !job.result.ok && job.result.reason === 'invalidCheckpoint') {
    throw new Error('Cannot authenticate stored checkpoint');
  }
  return job.status === 'pending' ? { status: 'pending', checkpoint: job.checkpoint }
    : job.result.ok ? { status: 'verified', score: job.result.score, stateHash: job.result.stateHash }
    : { status: 'rejected', reason: job.result.reason };
}
