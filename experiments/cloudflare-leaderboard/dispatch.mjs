// Local D1 experiment for already admitted fictional runs. A pending row is
// also its outbox entry. Sending never consumes it, so a lost send is retryable.
import { createHash, randomUUID } from 'node:crypto';

export const schema = `CREATE TABLE jobs (
  runId TEXT PRIMARY KEY, playerId TEXT NOT NULL, rulesetId TEXT NOT NULL, seed INTEGER NOT NULL,
  digest TEXT NOT NULL, replay TEXT, checkpoint TEXT,
  status TEXT NOT NULL DEFAULT 'pending', revision INTEGER NOT NULL DEFAULT 0,
  leaseId TEXT, leaseUntil INTEGER NOT NULL DEFAULT 0, result TEXT
)`;

function checkSize(text) {
  if (Buffer.byteLength(text, 'utf8') > 256 * 1024) throw RangeError('Evidence too large');
}

export async function enqueue(db, attempt, replay) {
  checkSize(replay);
  const { runId, playerId, rulesetId, seed } = attempt;
  if (!/^[A-Za-z0-9-]{1,64}$/.test(runId)) throw Error('Invalid job ID');
  const digest = createHash('sha256').update(replay).digest('hex');
  await db.prepare(`INSERT INTO jobs (runId, playerId, rulesetId, seed, digest, replay)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(runId) DO NOTHING`)
    .bind(runId, playerId, rulesetId, seed, digest, replay).run();
  const receipt = await db.prepare(`SELECT runId, status FROM jobs
    WHERE runId = ? AND playerId = ? AND rulesetId = ? AND seed = ? AND digest = ?`)
    .bind(runId, playerId, rulesetId, seed, digest).first();
  if (!receipt) throw Error('Submission conflict');
  return receipt;
}

export async function dispatch(db, now, send) {
  const { results } = await db.prepare(`SELECT runId FROM jobs
    WHERE status = 'pending' AND leaseUntil <= ? ORDER BY rowid`).bind(now).all();
  const failures = [];
  for (const { runId } of results) {
    try {
      await send(JSON.stringify({ runId }));
    } catch (cause) {
      failures.push(new Error(`Dispatch failed for ${runId}`, { cause }));
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Incomplete dispatch sweep');
}

// A reference selects only its run. A stale delivery cannot claim another
// pending job as a global oldest-first poller could.
export function claim(db, message, now) {
  const { runId } = JSON.parse(message);
  return db.prepare(`UPDATE jobs SET leaseId = ?, leaseUntil = ?
    WHERE runId = ? AND status = 'pending' AND leaseUntil <= ?
    RETURNING runId, playerId, rulesetId, seed, revision, leaseId, replay, checkpoint`)
    .bind(randomUUID(), now + 60_000, runId, now).first();
}

// Keep the terminal score and receipt in the same row and conditional write.
// Only the successful verifier path is in scope for this witness.
export async function commit(db, lease, output, now) {
  const pending = output.status === 'pending';
  if (pending) checkSize(output.checkpoint);
  else if (output.status !== 'complete' || !output.result.ok) throw Error('Verification failed');
  const result = pending ? null : JSON.stringify({ score: output.result.score, stateHash: output.result.stateHash });
  const write = await db.prepare(`UPDATE jobs SET revision = revision + 1, leaseId = NULL, leaseUntil = 0,
    status = ?, checkpoint = ?, result = ?, replay = CASE WHEN ? IS NULL THEN replay END
    WHERE runId = ? AND status = 'pending' AND revision = ? AND leaseId = ? AND leaseUntil > ?`)
    .bind(pending ? 'pending' : 'verified', pending ? output.checkpoint : null, result, result,
      lease.runId, lease.revision, lease.leaseId, now).run();
  return write.meta.changes === 1;
}
