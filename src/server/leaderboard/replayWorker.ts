import { readFile } from 'node:fs/promises';
import { createRankedDungeonVerificationWorker, rankedDungeonCheckpointLimits } from '../rankedDungeonVerification';
import type { RankedDungeonAttempt } from '../../domain/rankedDungeon';
import { rankedDungeonReplayLimits } from '../../domain/rankedDungeonReplay';
import { isPlainRecord } from '../../domain/validation';

export async function runReplayWorker(): Promise<void> {
  const keyFile = process.env.LEADERBOARD_CHECKPOINT_KEY_FILE;
  if (!keyFile) throw new Error('LEADERBOARD_CHECKPOINT_KEY_FILE is required');
  const verify = createRankedDungeonVerificationWorker(await readFile(keyFile));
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
  const attempt: RankedDungeonAttempt = { playerId: input.attempt.playerId, runId: input.attempt.runId,
    rulesetId: input.attempt.rulesetId, seed: input.attempt.seed, status: input.attempt.status };
  console.log(JSON.stringify(verify(input.replay, attempt, input.playerId, input.checkpoint)));
}
