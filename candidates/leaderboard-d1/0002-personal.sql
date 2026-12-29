ALTER TABLE player_profiles ADD COLUMN alias TEXT;

CREATE INDEX attempts_player ON ranked_attempts (player_id);

-- Read projection only. Job processing and replay storage are separate work.
CREATE TABLE ranked_finish_jobs (
  run_id TEXT PRIMARY KEY REFERENCES ranked_attempts(run_id),
  received_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'rejected')),
  reason TEXT,
  CHECK ((status = 'rejected') = (reason IS NOT NULL))
) STRICT;
