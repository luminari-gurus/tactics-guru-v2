// Internal storage only. Outputs come from a trusted verifier, never a request.
import { rankedFloorLimit } from '../../src/domain/rankedDungeonAdmission.ts';
import { productionFeatBoard, rankedDungeonV1, rankedDungeonV2, rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions.ts';
import { enqueue, expiry, maxEvidenceAge } from './finish.mjs';
import { issuedAttempts, stored } from './issuance.mjs';

const supported = [rankedDungeonV1.id, rankedDungeonV2.id, rankedDungeonV3.id, productionFeatBoard.id];
const leaseMs = 60_000;

// The pending receipt is the outbox. Use the same eligibility for sends and
// claims, including a second check at delivery after any intervening changes.
const eligible = `FROM ranked_finish_jobs j JOIN ranked_attempts a USING (run_id)
  JOIN player_profiles p ON p.id = a.player_id JOIN rulesets r ON r.id = a.ruleset_id
  WHERE j.status = 'pending' AND (j.lease_until IS NULL OR j.lease_until <= ?)
    AND j.replay IS NOT NULL AND j.digest IS NOT NULL AND a.status = 'open'
    AND a.created_at IS NOT NULL AND r.finish_by IS NOT NULL AND p.deleted_at IS NULL
    AND a.ruleset_id IN (?, ?, ?, ?)
    AND a.created_at <= j.received_at AND j.received_at < r.finish_by`;

function reference(runId) {
  if (typeof runId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(runId)) throw new TypeError('Invalid run ID');
  return JSON.stringify({ runId });
}

async function sendRows(rows, send) {
  const failures = [];
  for (const { run_id: runId } of rows) {
    try {
      await send(reference(runId));
    } catch (cause) {
      failures.push({ runId, cause });
    }
  }
  return failures;
}

export async function submit(db, player, runId, replay, invalid, send, now = Date.now(), session) {
  reference(runId);
  const receipt = await enqueue(db, player, runId, replay, invalid, now, session);
  if (receipt.status !== 'pending') return { receipt, failures: [] };
  const rows = await db.prepare(`SELECT j.run_id ${eligible} AND j.run_id = ?`).bind(now, ...supported, runId).all();
  return { receipt, failures: await sendRows(rows.results, send) };
}

// Follow next even on send failures. Start a fresh pass for missed sends,
// expired leases and checkpoints that became eligible behind the cursor.
export async function sweep(db, send, now = Date.now(), { after = 0, limit = 32 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 32 || !Number.isSafeInteger(after) || after < 0) {
    throw new RangeError('Invalid sweep bounds');
  }
  const [, page] = await db.batch([
    expiry(db, now, limit),
    db.prepare(`SELECT j.rowid AS cursor, j.run_id ${eligible}
      AND j.received_at > ? AND j.rowid > ? ORDER BY j.rowid LIMIT ?`)
      .bind(now, ...supported, now - maxEvidenceAge, after, limit),
  ]);
  const rows = page.results;
  return { failures: await sendRows(rows, send), next: rows.length === limit ? rows.at(-1).cursor : null };
}

export function referenceId(message) {
  if (typeof message !== 'string' || message.length > 76) return;
  return /^\{"runId":"([A-Za-z0-9-]{1,64})"\}$/.exec(message)?.[1];
}

export async function claimMessage(db, message, now = Date.now()) {
  const runId = referenceId(message);
  if (!runId) throw new TypeError('Invalid reference');
  return take(db, now, runId);
}

export function claim(db, now = Date.now()) {
  return take(db, now, null);
}

// A targeted delivery must never drain unrelated expired jobs.
function deliveryExpiry(db, now, runId) {
  if (runId === null) return expiry(db, now);
  return db.prepare(`UPDATE ranked_finish_jobs SET status = 'rejected', reason = 'evidenceExpired'
    WHERE run_id = ? AND status = 'pending' AND received_at <= ?`).bind(runId, now - maxEvidenceAge);
}

async function take(db, now, runId) {
  const leaseId = crypto.randomUUID();
  const [, job, attempt] = await db.batch([
    deliveryExpiry(db, now, runId),
    db.prepare(`UPDATE ranked_finish_jobs SET lease_id = ?, lease_until = ?
      WHERE run_id = (
        SELECT j.run_id ${eligible} AND (? IS NULL OR j.run_id = ?)
        ORDER BY j.received_at, j.run_id LIMIT 1
      ) RETURNING run_id AS runId, received_at AS receivedAt, revision, replay, checkpoint`)
      .bind(leaseId, now + leaseMs, now, ...supported, runId, runId),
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
    deliveryExpiry(db, now, runId),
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
      await deliveryExpiry(db, now, runId).run();
      return 'invalidScore';
    }
  }
  // Fresh per invocation, even on a retry of the very same lease. Zero rows
  // in the conditional update must leave every subsequent write inert.
  const settlement = pending ? null : crypto.randomUUID();
  const statements = [
    deliveryExpiry(db, now, runId),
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
