import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { rankedFloorLimit } from '../../domain/rankedDungeonAdmission.ts';
import { dormantFeatBoard, issuedFeatFixtureId, productionFeatBoard, rangerL4Board, fighterL4Board, mageRayBoard, magePairBoard, bashBoard, cleaveBoard, manyshotBoard, rankedDungeonV2, rankedShopRuleset } from '../../domain/rankedDungeonVersions.ts';
import type { RankedDungeonScore } from '../../domain/rankedDungeon';
import type { RankedFinishReceipt, RankedFinishRejection } from '../../domain/rankedDungeonFinish';
import { transaction } from './migrations.ts';
import type { StoredAttempt } from './store';

const leaseMs = 60_000;
const maxEvidenceAge = 7 * 24 * 60 * 60_000;
const maxPendingPerPlayer = 4;
const selectOwned = `FROM ranked_finish_jobs j JOIN ranked_attempts a USING (run_id) WHERE a.player_id = ? AND j.run_id = ?`;
const rejectJob = `UPDATE ranked_finish_jobs SET status = 'rejected', reason = ?, replay = NULL, checkpoint = NULL,
  lease_id = NULL, lease_until = NULL WHERE status = 'pending' AND`;

export type FinishOutput =
  | { readonly status: 'pending'; readonly checkpoint: string }
  | { readonly status: 'rejected'; readonly reason: RankedFinishRejection }
  | { readonly status: 'verified'; readonly score: RankedDungeonScore; readonly stateHash: string };

export interface FinishLease {
  readonly runId: string;
  readonly leaseId: string;
  readonly revision: number;
}

export interface ClaimedFinish extends FinishLease {
  readonly replay: string;
  readonly checkpoint?: string;
  readonly attempt: StoredAttempt;
}

type SubmissionError = RankedFinishRejection | 'notFound' | 'submissionConflict' | 'queueFull';

export class RankedFinishJobs {
  private readonly db: DatabaseSync;
  private readonly getAttempt: (playerId: string, runId: string) => StoredAttempt | undefined;

  constructor(db: DatabaseSync, getAttempt: (playerId: string, runId: string) => StoredAttempt | undefined) {
    this.db = db;
    this.getAttempt = getAttempt;
  }

  expire(now = Date.now()) {
    this.db.prepare(rejectJob + ' received_at <= ?').run('evidenceExpired', now - maxEvidenceAge);
  }

  receipt(playerId: string, runId: string): RankedFinishReceipt | undefined {
    const row = this.db.prepare(`SELECT j.status, j.reason ${selectOwned}`).get(playerId, runId) as
      { status: RankedFinishReceipt['status']; reason: RankedFinishRejection | null } | undefined;
    if (!row) return;
    return row.status === 'rejected' ? { runId, status: row.status, reason: row.reason! } : { runId, status: row.status };
  }

  enqueue(playerId: string, runId: string, replay: string, invalid?: RankedFinishRejection, now = Date.now(), acceptsShopHistory?: () => boolean):
    RankedFinishReceipt | { readonly error: SubmissionError } {
    const digest = createHash('sha256').update(replay, 'utf8').digest('hex');
    return transaction(this.db, () => {
      this.expire(now);
      const existing = this.db.prepare(`SELECT j.digest ${selectOwned}`).get(playerId, runId);
      if (existing) return existing.digest === digest ? this.receipt(playerId, runId)! : { error: 'submissionConflict' };
      const attempt = this.getAttempt(playerId, runId);
      if (!attempt) return { error: 'notFound' };
      if (attempt.status !== 'open') return { error: 'attemptClosed' };
      if (attempt.createdAt > now || now >= attempt.ruleset.finishBy) return { error: 'finishWindowClosed' };
      if (invalid) return { error: invalid };
      // Recheck the accepted prefix under the same writer as the first finish receipt.
      if (rankedShopRuleset(attempt.rulesetId) && !acceptsShopHistory?.()) return { error: 'submissionConflict' };
      const pending = this.db.prepare(`SELECT count(*) AS count FROM ranked_finish_jobs j JOIN ranked_attempts a USING (run_id)
        WHERE j.status = 'pending' AND a.player_id = ?`).get(playerId);
      if (Number(pending?.count) >= maxPendingPerPlayer) return { error: 'queueFull' };
      this.db.prepare(`INSERT INTO ranked_finish_jobs (run_id, digest, received_at, status, replay)
        VALUES (?, ?, ?, 'pending', ?)`).run(runId, digest, now, replay);
      return { runId, status: 'pending' };
    });
  }

  /** Called in the same transaction as the attempt retirement. */
  retire(runId: string) {
    this.db.prepare(rejectJob + ' run_id = ?').run('attemptClosed', runId);
  }

  /** Remove sensitive queued evidence when an owner deletes their profile. */
  deletePlayerEvidence(playerId: string): void {
    this.db.prepare(rejectJob + ' run_id IN (SELECT run_id FROM ranked_attempts WHERE player_id = ?)')
      .run('attemptClosed', playerId);
  }

  claim(now = Date.now()): ClaimedFinish | undefined {
    const job = this.claimNext(now);
    if (!job) return;
    const { receivedAt: _receivedAt, ...lease } = job;
    return lease;
  }

  claimForWorker(now = Date.now()) {
    return this.claimNext(now, undefined, true);
  }

  claimRuleset(rulesetId: string, now = Date.now()) {
    return this.claimNext(now, rulesetId);
  }

  private claimNext(now: number, rulesetId?: string, includeProductionFeats = false) {
    return transaction(this.db, () => {
      this.expire(now);
      const internal = [issuedFeatFixtureId, dormantFeatBoard.id, rangerL4Board.id, fighterL4Board.id, mageRayBoard.id, magePairBoard.id, bashBoard.id, cleaveBoard.id, manyshotBoard.id];
      const boards = rulesetId !== undefined ? [rulesetId] : includeProductionFeats ? internal : [...internal, productionFeatBoard.id];
      const row = this.db.prepare(`SELECT j.run_id AS runId, a.player_id AS playerId, j.replay, j.checkpoint, j.revision, j.received_at AS receivedAt
        FROM ranked_finish_jobs j JOIN ranked_attempts a USING (run_id)
        WHERE a.status = 'open' AND j.status = 'pending' AND (j.lease_until IS NULL OR j.lease_until <= ?)
        AND a.ruleset_id ${rulesetId === undefined ? 'NOT IN (' + boards.map(() => '?').join(', ') + ')' : '= ?'}
        ORDER BY j.received_at, j.run_id LIMIT 1`).get(now, ...boards) as {
        runId: string; playerId: string; replay: string; checkpoint: string | null; revision: number; receivedAt: number;
      } | undefined;
      if (!row) return;
      const leaseId = randomUUID();
      this.db.prepare('UPDATE ranked_finish_jobs SET lease_id = ?, lease_until = ? WHERE run_id = ?')
        .run(leaseId, now + leaseMs, row.runId);
      return { runId: row.runId, leaseId, receivedAt: row.receivedAt, revision: row.revision, replay: row.replay, checkpoint: row.checkpoint ?? undefined,
        attempt: this.getAttempt(row.playerId, row.runId)! };
    });
  }

  complete(lease: FinishLease, output: FinishOutput, now = Date.now()): boolean | 'invalidScore' {
    return transaction(this.db, () => {
      this.expire(now);
      if (output.status === 'verified') {
        const board = this.db.prepare(`SELECT r.encounter_policy AS encounterPolicy
          FROM ranked_attempts a JOIN rulesets r ON r.id = a.ruleset_id WHERE a.run_id = ?`).get(lease.runId);
        if (!board) return false;
        const encountersPerFloor = board.encounterPolicy === rankedDungeonV2.encounterPolicy ? 4 : 3;
        if (output.score.battlesWon > rankedFloorLimit * encountersPerFloor) return 'invalidScore';
      }
      const next = this.db.prepare(`UPDATE ranked_finish_jobs SET status = ?, reason = ?, checkpoint = ?,
        replay = CASE WHEN ? = 'pending' THEN replay ELSE NULL END,
        revision = revision + 1, lease_id = NULL, lease_until = NULL
        WHERE run_id = ? AND status = 'pending' AND revision = ? AND lease_id = ? AND lease_until > ?
        AND EXISTS (SELECT 1 FROM ranked_attempts a WHERE a.run_id = ranked_finish_jobs.run_id AND a.status = 'open')`)
        .run(output.status, output.status === 'rejected' ? output.reason : null,
          output.status === 'pending' ? output.checkpoint : null, output.status, lease.runId, lease.revision, lease.leaseId, now);
      if (!next.changes) return false;
      if (output.status !== 'pending') {
        this.db.prepare("UPDATE ranked_attempts SET status = 'finished' WHERE run_id = ? AND status = 'open'").run(lease.runId);
      }
      if (output.status === 'verified') {
        this.db.prepare(`INSERT INTO ranked_results (run_id, player_id, ruleset_id, floors_cleared, battles_won, accepted_at, state_hash)
          SELECT run_id, player_id, ruleset_id, ?, ?, ?, ? FROM ranked_attempts WHERE run_id = ?`)
          .run(output.score.floorsCleared, output.score.battlesWon, now, output.stateHash, lease.runId);
      }
      return true;
    });
  }
}
