import { isDeepStrictEqual } from 'node:util';
import { hashJson } from '../../domain/contentIdentity';
import { scoreRankedDungeon } from '../../domain/rankedDungeon';
import { rankedInputLimits } from '../../domain/rankedDungeonAdmission';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../../domain/rankedDungeonFeatPolicy';
import { isPlainRecord } from '../../domain/validation';
import { replayIssuedFeatJournal } from '../../persistence/issuedFeatJournal';
import type { ClaimedFinish, FinishOutput } from './finishJobs';
import type { LeaderboardStore } from './store';

// Isolated synthetic entry point. Never register this board for live issuance.
export function submitIssuedFeatFinish(store: LeaderboardStore, playerId: string, runId: string, replay: string, now = Date.now()) {
  const attempt = store.getAttempt(playerId, runId);
  if (!attempt || attempt.rulesetId !== rankedDungeonFeatsL10.id) return { error: 'notFound' } as const;
  const invalid = Buffer.byteLength(replay) > rankedInputLimits.bytes ? 'resourceLimit'
    : !issuedRankedDungeonFeats(attempt, playerId, now) ? 'unsupportedVersion' : undefined;
  // The queue resolves retries before checking the window or current attempt status.
  return store.finishes.enqueue(playerId, runId, replay, invalid, now);
}

function verify({ replay, attempt, receivedAt }: ClaimedFinish & { receivedAt: number }): FinishOutput {
  const { playerId } = attempt;
  if (!issuedRankedDungeonFeats(attempt, playerId, receivedAt)) return { status: 'rejected', reason: 'unsupportedVersion' };
  let journal: unknown;
  try { journal = JSON.parse(replay); } catch { return { status: 'rejected', reason: 'invalidReplay' }; }
  // SQLite pins the feat version by board ID. Captures may also carry it explicitly.
  const expanded = { ...attempt, ruleset: { ...attempt.ruleset, featVersion: rankedDungeonFeatsL10.featVersion } };
  if (!isPlainRecord(journal) || !(isDeepStrictEqual(journal.admission, attempt) || isDeepStrictEqual(journal.admission, expanded)))
    return { status: 'rejected', reason: 'attemptMismatch' };
  const verified = replayIssuedFeatJournal(replay, playerId, receivedAt);
  if (!verified) return { status: 'rejected', reason: 'invalidReplay' };
  if (!verified.selectedCheckpoint || verified.state.phase !== 'defeat') return { status: 'rejected', reason: 'missingInput' };
  const score = scoreRankedDungeon(verified.state, attempt, playerId, rankedDungeonFeatsL10);
  return score ? { status: 'verified', score, stateHash: hashJson(verified.state) }
    : { status: 'rejected', reason: 'attemptMismatch' };
}

/** One bounded two-encounter journal per lease. A process exit leaves the original bytes recoverable. */
export function processIssuedFeatFinish(store: LeaderboardStore, clock = Date.now) {
  const job = store.finishes.claimRuleset(rankedDungeonFeatsL10.id, clock());
  if (!job) return;
  const output = verify(job);
  return store.finishes.complete(job, output, clock());
}
