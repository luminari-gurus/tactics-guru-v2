import { sessionGuard } from './lifecycle.mjs';

// Internal storage counterpart of RankedFinishJobs.enqueue. The caller supplies
// the original size-checked replay text and any preparation failure.
export const maxEvidenceAge = 7 * 24 * 60 * 60_000;
const maxPendingPerPlayer = 4;

export function expiry(db, now, limit = -1, session) {
  const guard = sessionGuard(session);
  // SQLite LIMIT -1 retains the full cleanup used by admission and untargeted claims.
  return db.prepare(`UPDATE ranked_finish_jobs SET status = 'rejected', reason = 'evidenceExpired'
    WHERE rowid IN (SELECT rowid FROM ranked_finish_jobs
      WHERE status = 'pending' AND received_at <= ?${guard.sql} ORDER BY received_at LIMIT ?)`).bind(now - maxEvidenceAge, ...guard.args, limit);
}

export async function expire(db, now = Date.now()) {
  await expiry(db, now).run();
}

const owned = `FROM ranked_attempts a JOIN rulesets r ON r.id = a.ruleset_id
  JOIN player_profiles p ON p.id = a.player_id
  LEFT JOIN ranked_finish_jobs j USING (run_id)
  WHERE p.id = ? AND p.deleted_at IS NULL AND a.run_id = ?`;

export async function enqueue(db, { trustedPlayerId }, runId, replay, invalid, now = Date.now(), session) {
  const guard = sessionGuard(session);
  const args = [trustedPlayerId, runId, ...guard.args];
  const bytes = new TextEncoder().encode(replay);
  if (bytes.length > 256 * 1024) throw new RangeError('Invalid replay size');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex();
  // Read back the winner in the same batch. A retained job takes precedence
  // over every first-submission check, including a now-closed window.
  const [, , result] = await db.batch([
    expiry(db, now, -1, session),
    db.prepare(`INSERT INTO ranked_finish_jobs (run_id, digest, received_at, status, replay)
      SELECT a.run_id, ?, ?, 'pending', ? ${owned}${guard.sql}
        AND j.run_id IS NULL AND a.status = 'open' AND a.created_at <= ? AND ? < r.finish_by
        AND ? IS NULL AND (SELECT count(*) FROM ranked_finish_jobs q
          JOIN ranked_attempts t USING (run_id)
          WHERE t.player_id = a.player_id AND q.status = 'pending') < ?`)
      .bind(digest, now, replay, ...args, now, now, invalid ?? null, maxPendingPerPlayer),
    db.prepare(`SELECT j.status, j.reason, j.digest, a.status AS attemptStatus,
        a.created_at AS createdAt, r.finish_by AS finishBy ${owned}${guard.sql}`).bind(...args),
  ]);
  const row = result.results[0];
  if (!row) return { error: 'notFound' };
  if (row.status) {
    if (row.digest !== digest) return { error: 'submissionConflict' };
    return row.status === 'rejected' ? { runId, status: row.status, reason: row.reason } : { runId, status: row.status };
  }
  if (row.createdAt === null || row.finishBy === null) return { error: 'notFound' };
  if (row.attemptStatus !== 'open') return { error: 'attemptClosed' };
  if (now < row.createdAt || now >= row.finishBy) return { error: 'finishWindowClosed' };
  return { error: invalid ?? 'queueFull' };
}
