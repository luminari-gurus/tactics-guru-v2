import { createHmac, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { hashJson } from '../../domain/contentIdentity';
import { scoreRankedDungeon } from '../../domain/rankedDungeon';
import { matchesIssuedDungeon, rankedInputLimits } from '../../domain/rankedDungeonAdmission';
import { productionFeatBoard, dormantFeatBoard, rangerL4Board, fighterL4Board, mageRayBoard, magePairBoard, bashBoard, cleaveBoard, manyshotBoard } from '../../domain/rankedDungeonVersions';
import { rankedDungeonProductionFeats as dormant, featPins, type RankedProductionFeatReplay } from '../../domain/rankedDungeonProductionFeats';
import { advanceProductionCheckpoint, decodeProductionFeatReplay } from '../../domain/rankedProductionFeatReplay';
import { decodeProductionWorld } from '../../domain/rankedProductionSave';
import { rankedDungeonCheckpointLimits } from '../rankedDungeonVerification';
import type { ClaimedFinish, FinishOutput } from './finishJobs';
import type { LeaderboardStore } from './store';

// SQLite stores the common pins. The immutable board ID
// selects the remaining pins, which the replay decoder checks against this build.
type Job = Pick<ClaimedFinish, 'attempt' | 'replay' | 'checkpoint'> & { receivedAt: number };

export function submitProductionFeatFinish(store: LeaderboardStore, owner: string, runId: string, replay: string, now: number) {
  const attempt = store.getAttempt(owner, runId);
  const board = attempt?.rulesetId === productionFeatBoard.id ? productionFeatBoard : dormantFeatBoard;
  if (attempt?.rulesetId !== board.id) return { error: 'notFound' } as const;
  const invalid = Buffer.byteLength(replay) > rankedInputLimits.bytes ? 'resourceLimit'
    : !matchesIssuedDungeon(attempt, owner, board) ? 'unsupportedVersion' : undefined;
  return store.finishes.enqueue(owner, runId, replay, invalid, now);
}

// Persist once at the last mid-combat reload. The suffix resumes the open
// group. The original receipt time survives retries and lease changes.
function split(replay: RankedProductionFeatReplay) {
  const { inputs } = replay;
  for (let i = inputs.length - 1; i >= 0; i--) {
    const group = inputs[i];
    if (group.type !== 'combat') continue;
    const { decisions } = group;
    for (let n = decisions.length - 1; n > 0; n--) {
      if (decisions[n - 1]?.type !== 'reload') continue;
      return {
        prefix: [...inputs.slice(0, i), { type: 'combat', decisions: decisions.slice(0, n) }],
        suffix: [{ type: 'combat', decisions: decisions.slice(n) }, ...inputs.slice(i + 1)],
      };
    }
  }
}

// Bind the exact submission and original server receipt, independent of lease/revision.
function signature(key: Uint8Array, job: Job, body: string) {
  return createHmac('sha256', key).update('ranked-production-feat-finish-v1\0')
    .update(JSON.stringify([job.attempt, job.receivedAt, job.replay, body])).digest('base64url');
}

export function verifyProductionFeatFinish(job: Job, key: Uint8Array): FinishOutput {
  const { attempt, replay, receivedAt, checkpoint } = job;
  const { playerId, runId, seed, createdAt, ruleset } = attempt;
  const pins = featPins(attempt.rulesetId);
  const board = [productionFeatBoard, dormantFeatBoard, rangerL4Board, fighterL4Board, mageRayBoard, magePairBoard, bashBoard, cleaveBoard, manyshotBoard]
    .find(candidate => candidate.id === attempt.rulesetId);
  if (!board || !matchesIssuedDungeon(attempt, playerId, board)) return { status: 'rejected', reason: 'unsupportedVersion' };
  const window = { ...ruleset, rulesetId: board.id, runId, seed, createdAt };
  const decoded = decodeProductionFeatReplay(replay, window, receivedAt);
  const invalid = { status: 'rejected', reason: 'invalidReplay' } as const;
  if (!decoded) return invalid;
  const parts = split(decoded);
  if (parts && checkpoint === undefined) {
    const prefix = advanceProductionCheckpoint(null, JSON.stringify({ ...decoded, inputs: parts.prefix }), window, receivedAt);
    if (!prefix) return invalid;
    const body = Buffer.from(prefix).toString('base64url');
    const token = body + '.' + signature(key, job, body);
    return token.length <= rankedDungeonCheckpointLimits.bytes ? { status: 'pending', checkpoint: token }
      : { status: 'rejected', reason: 'checkpointLimit' };
  }

  let previous = null;
  if (checkpoint !== undefined) {
    const body = checkpoint.slice(0, -44);
    if (!parts || checkpoint.length > rankedDungeonCheckpointLimits.bytes || !/^[\w-]+\.[\w-]{43}$/.test(checkpoint) ||
        !timingSafeEqual(Buffer.from(checkpoint.slice(-43)), Buffer.from(signature(key, job, body))))
      throw new Error('The stored checkpoint could not be authenticated');
    previous = Buffer.from(body, 'base64url').toString('utf8');
  }
  const additions = parts ? JSON.stringify({ ...decoded, inputs: parts.suffix }) : replay;
  const completed = advanceProductionCheckpoint(previous, additions, window, receivedAt);
  if (!completed) return invalid;
  const result = JSON.parse(completed);
  if (!isDeepStrictEqual(result.replay, decoded)) return invalid;
  const world = decodeProductionWorld(result.world, pins);
  if (!world || world.state.phase !== 'defeat') return { status: 'rejected', reason: 'missingInput' };
  const score = scoreRankedDungeon(world.state, attempt, playerId, pins);
  return score ? { status: 'verified', score, stateHash: hashJson(world.state) }
    : { status: 'rejected', reason: 'attemptMismatch' };
}

export function processProductionFeatFinish(store: LeaderboardStore, key: Uint8Array, clock: () => number) {
  if (key.byteLength < 32) throw new RangeError('Checkpoint signing key requires at least 32 bytes');
  const job = store.finishes.claimRuleset(dormant.id, clock());
  if (job) return store.finishes.complete(job, verifyProductionFeatFinish(job, key), clock());
}
