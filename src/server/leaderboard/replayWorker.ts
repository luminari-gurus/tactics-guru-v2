import { readIssuedOpening } from '../../domain/shopBalance';
import { productionFeatBoard } from '../../domain/rankedDungeonVersions';
import { verifyProductionFeatFinish } from './productionFeatFinish';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { isPlayableDungeonAdmission, isRankedDungeonAdmission } from '../../domain/rankedDungeonAdmission';
import type { ClaimedFinish } from './finishJobs';
import { workerToken } from './workerCredentials';
import { createRankedDungeonVerificationWorker, rankedDungeonCheckpointLimits } from '../rankedDungeonVerification';
import type { RankedDungeonAttempt } from '../../domain/rankedDungeon';
import { rankedDungeonReplayLimits } from '../../domain/rankedDungeonReplay';
import { isPlainRecord } from '../../domain/validation';

export async function runReplayWorker(): Promise<void> {
  const keyFile = process.env.LEADERBOARD_CHECKPOINT_KEY_FILE;
  if (!keyFile) throw new Error('LEADERBOARD_CHECKPOINT_KEY_FILE is required');
  const key = await readFile(keyFile);
  const verify = createRankedDungeonVerificationWorker(key);
  const maxEnvelopeBytes = 6 * (rankedDungeonReplayLimits.bytes + rankedDungeonCheckpointLimits.bytes) + 2048;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > maxEnvelopeBytes) throw new Error('Worker envelope is too large');
    chunks.push(chunk);
  }
  const input: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!isPlainRecord(input) || typeof input.replay !== 'string' || typeof input.playerId !== 'string' ||
    (input.checkpoint !== undefined && typeof input.checkpoint !== 'string') ||
    !isPlainRecord(input.attempt) || typeof input.attempt.playerId !== 'string' ||
    typeof input.attempt.runId !== 'string' || typeof input.attempt.seed !== 'number' ||
    typeof input.attempt.rulesetId !== 'string' || input.attempt.status !== 'open') {
    throw new Error('Invalid worker envelope');
  }
  if (input.attempt.rulesetId === productionFeatBoard.id) {
    if (!isPlayableDungeonAdmission(input.attempt, input.playerId) || typeof input.receivedAt !== 'number' ||
        !Number.isSafeInteger(input.receivedAt)) throw new Error('Invalid feat worker envelope');
    console.log(JSON.stringify(verifyProductionFeatFinish({ attempt: input.attempt, replay: input.replay,
      checkpoint: input.checkpoint, receivedAt: input.receivedAt }, key)));
    return;
  }
  const opening = input.attempt.shopOpening === undefined ? undefined : readIssuedOpening(input.attempt.rulesetId, input.attempt.shopOpening);
  if (opening === null) throw new Error('Invalid issued material inventory');
  const attempt: RankedDungeonAttempt = { ...(opening && { shopOpening: opening }), playerId: input.attempt.playerId, runId: input.attempt.runId,
    rulesetId: input.attempt.rulesetId, seed: input.attempt.seed, status: input.attempt.status };
  console.log(JSON.stringify(verify(input.replay, attempt, input.playerId, input.checkpoint)));
}

/** The queue runner never opens SQLite. Only the API can lease and commit a revision. */
export async function runReplayQueueWorker(): Promise<void> {
  const { LEADERBOARD_WORKER_API_URL: address, LEADERBOARD_WORKER_TOKEN_FILE: tokenFile,
    LEADERBOARD_CHECKPOINT_KEY_FILE: keyFile } = process.env;
  if (!address || !tokenFile || !keyFile) throw new Error('Worker API origin, token file and checkpoint key file are required');
  const api = new URL(address);
  if (!['http:', 'https:'].includes(api.protocol) || api.origin !== address) throw new Error('Worker API URL must be an exact origin');
  const token = workerToken(tokenFile);
  const key = await readFile(keyFile);
  const verify = createRankedDungeonVerificationWorker(key);
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  const request = (action: string, body?: object) => fetch(`${api.origin}/internal/replay/${action}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10_000)]),
  });
  const measure = process.env.LEADERBOARD_LOG_VERIFIER_METRICS === '1';
  let unavailable = false;
  console.log('Replay queue worker started');
  try {
    while (!stop.signal.aborted) {
      try {
        const claimed = await request('claim');
        if (claimed.status === 204) {
          unavailable = false;
          await delay(1000, undefined, { signal: stop.signal });
          continue;
        }
        if (claimed.status !== 200) {
          await claimed.body?.cancel();
          throw new Error(`Claim failed with HTTP ${claimed.status}`);
        }
        const claim = await claimed.json() as ClaimedFinish & { receivedAt: number };
        const { runId, leaseId, revision, replay, checkpoint, attempt } = claim;
        if (attempt.runId !== runId || (!isPlayableDungeonAdmission(attempt, attempt.playerId) && !isRankedDungeonAdmission(attempt, attempt.playerId))) {
          throw new Error('Invalid ranked attempt claim');
        }
        const start = performance.now();
        const cpu = measure ? process.cpuUsage() : undefined;
        const feat = attempt.rulesetId === productionFeatBoard.id;
        if (feat && !Number.isSafeInteger(claim.receivedAt)) throw new Error('Missing finish receipt time');
        const job = feat ? verifyProductionFeatFinish(claim, key)
          : verify(replay, attempt, attempt.playerId, checkpoint);
        if (cpu) {
          const { user, system } = process.cpuUsage(cpu);
          console.log(JSON.stringify({ event: 'replaySlice', wallMs: Math.round(performance.now() - start),
            cpuMs: Math.round((user + system) / 1000), peakRssKiB: process.resourceUsage().maxRSS, status: job.status === 'pending' ? 'pending' : 'complete' }));
        }
        // A mismatched signing key or incompatible checkpoint is an infrastructure failure.
        // Leave the lease recoverable after the verifier is restored.
        if (job.status === 'complete' && !job.result.ok && job.result.reason === 'invalidCheckpoint') {
          throw new Error('The stored checkpoint could not be authenticated');
        }
        const output = job.status === 'pending' ? { status: 'pending', checkpoint: job.checkpoint }
          : job.status !== 'complete' ? job
          : job.result.ok ? { status: 'verified', score: job.result.score, stateHash: job.result.stateHash }
          : { status: 'rejected', reason: job.result.reason };
        const completed = await request('complete', { lease: { runId, leaseId, revision }, output });
        await completed.body?.cancel();
        if (completed.status !== 200 && completed.status !== 409) throw new Error(`Commit failed with HTTP ${completed.status}`);
        unavailable = false;
      } catch (error) {
        if (stop.signal.aborted) break;
        if (!unavailable) console.error('Replay worker will retry', error instanceof Error ? error.message : error);
        unavailable = true;
        await delay(3000, undefined, { signal: stop.signal }).catch(() => {});
      }
    }
  } finally {
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
  }
}
