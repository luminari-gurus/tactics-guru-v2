import type { DatabaseSync } from 'node:sqlite';

const latencyBounds = [1, 5, 10, 25, 50, 100, 250, 1000, 5000] as const;

class Latency {
  private count = 0;
  private maxMs = 0;
  private readonly buckets = Array<number>(latencyBounds.length + 1).fill(0);

  observe(ms: number): void {
    this.count++;
    this.maxMs = Math.max(this.maxMs, ms);
    const bound = latencyBounds.findIndex(limit => ms <= limit);
    this.buckets[bound < 0 ? latencyBounds.length : bound]++;
  }

  snapshot() {
    const buckets = this.buckets.map((count, index) => ({ upToMs: latencyBounds[index] ?? null, count }));
    return { count: this.count, maxMs: Math.ceil(this.maxMs), buckets };
  }
}

function increment(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

// Fixed labels from the API, process-local counters, and queue state from SQLite.
export class PilotMetrics {
  readonly boardRead = new Latency();
  readonly writeLock = new Latency();
  private readonly admissions = new Map<string, number>();
  private readonly submissionFailures = new Map<string, number>();
  private sqliteBusy = 0;
  private readonly startedAt = Date.now();

  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  admission(outcome: string): void {
    increment(this.admissions, outcome);
  }

  submissionFailure(outcome: string): void {
    increment(this.submissionFailures, outcome);
  }

  writeConflict(error: unknown): void {
    if (!error || typeof error !== 'object' || !('errcode' in error) || typeof error.errcode !== 'number') return;
    const primaryCode = error.errcode & 0xff;
    if (primaryCode === 5 || primaryCode === 6) this.sqliteBusy++;
  }

  snapshot(now = Date.now()) {
    const { pending, oldest } = this.db.prepare(`SELECT count(*) AS pending, min(received_at) AS oldest
      FROM ranked_finish_jobs WHERE status = 'pending'`).get()!;
    const rejected = this.db.prepare(`SELECT reason, count(*) AS count FROM ranked_finish_jobs
      WHERE status = 'rejected' GROUP BY reason ORDER BY reason`).all();
    const verification = this.db.prepare(`SELECT count(*) AS count, avg(result.accepted_at - job.received_at) AS avgMs,
      max(result.accepted_at - job.received_at) AS maxMs FROM ranked_results result JOIN ranked_finish_jobs job USING (run_id)
      WHERE result.accepted_at >= ?`).get(this.startedAt);

    return { startedAt: this.startedAt, observedAt: now, boardRead: this.boardRead.snapshot(), writeLock: this.writeLock.snapshot(),
      sqliteBusy: this.sqliteBusy, admissions: Object.fromEntries(this.admissions), submissionFailures: Object.fromEntries(this.submissionFailures),
      pending, oldestQueuedMs: typeof oldest === 'number' ? Math.max(0, now - oldest) : null, rejected, verification };
  }
}

export const pilotByDatabase = new WeakMap<DatabaseSync, PilotMetrics>();
