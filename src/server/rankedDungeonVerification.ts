import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { RankedDungeonAttempt } from '../domain/rankedDungeon';
import { prepareRankedDungeonReplay, verifyRankedDungeonReplaySlice,
  type RankedDungeonReplayProgress, type RankedDungeonVerification } from '../domain/rankedDungeonReplay';
import { hasShape } from '../domain/validation';

const checkpointVersion = 1;
export const rankedDungeonCheckpointLimits = { work: 24, bytes: 256 * 1024 } as const;

type Checkpoint = {
  readonly version: typeof checkpointVersion;
  readonly identity: string;
  readonly progress: RankedDungeonReplayProgress;
};

type CheckpointFailure = { readonly ok: false; readonly reason: 'invalidCheckpoint' | 'checkpointLimit' };
export type RankedDungeonVerificationJob =
  | { readonly status: 'pending'; readonly work: number; readonly checkpoint: string }
  | { readonly status: 'complete'; readonly work: number; readonly result: RankedDungeonVerification | CheckpointFailure };

function checkpointIdentity(text: string, attempt: RankedDungeonAttempt) {
  const replayDigest = createHash('sha256').update(text, 'utf16le').digest('hex');
  return JSON.stringify([attempt.playerId, attempt.runId, attempt.seed, attempt.rulesetId, replayDigest]);
}

/** Run bounded verification jobs on a Node worker. Replicas must share a dedicated secret.
 * The caller persists pending tokens and atomically replaces the previous token for that attempt.
 * Repeating with the same token and work budget produces the same result. */
export function createRankedDungeonVerificationWorker(secret: Uint8Array, workLimit: number = rankedDungeonCheckpointLimits.work) {
  if (secret.byteLength < 32) throw new RangeError('Checkpoint signing key requires at least 32 bytes');
  if (!Number.isInteger(workLimit) || workLimit < 1 || workLimit > rankedDungeonCheckpointLimits.work) {
    throw new RangeError('Invalid verification job work limit');
  }
  const key = Buffer.from(secret);
  const sign = (bytes: string) => createHmac('sha256', key).update('ranked-dungeon-checkpoint\0' + bytes).digest();

  function loadCheckpoint(token: string, identity: string, shops: boolean): RankedDungeonReplayProgress | null {
    if (typeof token !== 'string' || token.length > rankedDungeonCheckpointLimits.bytes) return null;
    const separator = token.lastIndexOf('.');
    if (separator <= 0) return null;
    const body = token.slice(0, separator);
    const signature = token.slice(separator + 1);
    if (!/^[A-Za-z0-9_-]{43}$/.test(signature)) return null;
    const bytes = Buffer.from(signature, 'base64url');
    if (bytes.toString('base64url') !== signature || !timingSafeEqual(bytes, sign(body))) return null;
    // Only the worker can sign this structure. Validate the format and binding before
    // handing its private state to the domain. No client snapshot can enter this path.
    try {
      const checkpoint: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (!hasShape(checkpoint, ['version', 'identity', 'progress']) ||
        checkpoint.version !== checkpointVersion || checkpoint.identity !== identity ||
        !hasShape(checkpoint.progress, ['dungeon', 'inputIndex', 'decisionIndex', 'battle', 'commands', 'battles', 'reloads', ...(shops ? ['shopBalance'] : [])])) return null;
      return checkpoint.progress as unknown as RankedDungeonReplayProgress;
    } catch {
      return null;
    }
  }

  return function verifyJob(text: string, attempt: RankedDungeonAttempt, playerId: string, previous?: string):
    RankedDungeonVerificationJob {
    const prepared = prepareRankedDungeonReplay(text, attempt, playerId);
    if (!prepared.ok) return { status: 'complete', work: 0, result: prepared };
    const identity = checkpointIdentity(text, attempt);
    const continuation = previous === undefined ? undefined : loadCheckpoint(previous, identity, !!prepared.replay.shopOpening);
    if (continuation === null) return { status: 'complete', work: 0, result: { ok: false, reason: 'invalidCheckpoint' } };
    const slice = verifyRankedDungeonReplaySlice(prepared.replay, attempt, playerId, workLimit, continuation);
    if (slice.status === 'complete') return slice;
    const saved: Checkpoint = { version: checkpointVersion, identity, progress: slice.progress };
    const body = Buffer.from(JSON.stringify(saved), 'utf8').toString('base64url');
    const checkpoint = body + '.' + sign(body).toString('base64url');
    if (checkpoint.length > rankedDungeonCheckpointLimits.bytes) {
      return { status: 'complete', work: slice.work, result: { ok: false, reason: 'checkpointLimit' } };
    }
    return { status: 'pending', work: slice.work, checkpoint };
  };
}
