// Internal storage only. Outputs come from a trusted verifier, never a request.
import { rankedFloorLimit } from '../../src/domain/rankedDungeonAdmission.ts';
import { issuedFeatFixtureId, rankedDungeonV2 } from '../../src/domain/rankedDungeonVersions.ts';
import { expiry } from './finish.mjs';
import { issuedAttempts, stored } from './issuance.mjs';

const leaseMs = 60_000;

export async function claim(db, now = Date.now()) {
  const leaseId = crypto.randomUUID();
  const [, job, attempt] = await db.batch([
    expiry(db, now),
    db.prepare(`UPDATE ranked_finish_jobs SET lease_id = ?, lease_until = ?
      WHERE run_id = (
        SELECT j.run_id FROM ranked_finish_jobs j JOIN ranked_attempts a USING (run_id)
        JOIN player_profiles p ON p.id = a.player_id JOIN rulesets r ON r.id = a.ruleset_id
        WHERE j.status = 'pending' AND (j.lease_until IS NULL OR j.lease_until <= ?)
          AND j.replay IS NOT NULL AND j.digest IS NOT NULL AND a.status = 'open'
          AND a.created_at IS NOT NULL AND r.finish_by IS NOT NULL AND p.deleted_at IS NULL
          AND a.ruleset_id <> ?
        ORDER BY j.received_at, j.run_id LIMIT 1
      ) RETURNING run_id AS runId, revision, replay, checkpoint`).bind(leaseId, now + leaseMs, now, issuedFeatFixtureId),
    db.prepare(`${issuedAttempts}
      AND a.run_id = (SELECT run_id FROM ranked_finish_jobs WHERE lease_id = ?)`).bind(leaseId),
  ]);
  const row = job.results[0];
  if (!row) return;
  return { ...row, leaseId, checkpoint: row.checkpoint ?? undefined, attempt: stored(attempt.results[0]) };
}

const owned = `run_id = ? AND revision = ? AND lease_id = ? AND lease_until > ? AND status = 'pending'
  AND EXISTS (SELECT 1 FROM ranked_attempts a WHERE a.run_id = ranked_finish_jobs.run_id AND a.status = 'open')`;

export async function renew(db, { runId, revision, leaseId }, now = Date.now()) {
  const [, update] = await db.batch([
    expiry(db, now),
    db.prepare(`UPDATE ranked_finish_jobs SET lease_until = ? WHERE ${owned} RETURNING run_id`)
      .bind(now + leaseMs, runId, revision, leaseId, now),
  ]);
  return update.results.length === 1;
}

export async function complete(db, { runId, revision, leaseId }, output, now = Date.now()) {
  const { status } = output;
  const verified = status === 'verified';
  const pending = status === 'pending';
  if (pending && (typeof output.checkpoint !== 'string' || new TextEncoder().encode(output.checkpoint).length > 256 * 1024)) {
    throw new RangeError('Invalid checkpoint size');
  }
  // Immutable board pins allow the reference score check before the write batch.
  if (verified) {
    const board = await db.prepare(`SELECT r.encounter_policy FROM ranked_attempts a
      JOIN rulesets r ON r.id = a.ruleset_id WHERE a.run_id = ?`).bind(runId).first();
    if (!board) return false;
    if (output.score.battlesWon > rankedFloorLimit * (board.encounter_policy === rankedDungeonV2.encounterPolicy ? 4 : 3)) {
      await expiry(db, now).run();
      return 'invalidScore';
    }
  }
  // Fresh per invocation, even on a retry of the very same lease. Zero rows
  // in the conditional update must leave every subsequent write inert.
  const settlement = pending ? null : crypto.randomUUID();
  const statements = [
    expiry(db, now),
    db.prepare(`UPDATE ranked_finish_jobs SET status = ?, reason = ?, checkpoint = ?,
        revision = revision + 1, lease_id = NULL, lease_until = NULL, settlement_id = ?
      WHERE ${owned} RETURNING run_id`).bind(status, status === 'rejected' ? output.reason : null,
        pending ? output.checkpoint : null, settlement, runId, revision, leaseId, now),
  ];
  const winner = 'SELECT run_id FROM ranked_finish_jobs WHERE run_id = ? AND settlement_id = ?';
  if (!pending) {
    statements.push(db.prepare(`UPDATE ranked_attempts SET status = 'finished' WHERE run_id IN (${winner})`)
      .bind(runId, settlement));
  }
  if (verified) {
    statements.push(db.prepare(`INSERT INTO ranked_results (run_id, floors_cleared, battles_won, accepted_at, state_hash)
      SELECT run_id, ?, ?, ?, ? FROM ranked_attempts WHERE run_id IN (${winner})`)
      .bind(output.score.floorsCleared, output.score.battlesWon, now, output.stateHash, runId, settlement));
  }
  const [, update] = await db.batch(statements);
  return update.results.length === 1;
}
