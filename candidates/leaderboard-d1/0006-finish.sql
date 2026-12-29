-- Historical receipt projections have no proof of the submitted bytes.
ALTER TABLE ranked_finish_jobs ADD COLUMN digest TEXT;
ALTER TABLE ranked_finish_jobs ADD COLUMN replay TEXT;
CREATE INDEX pending_expiry ON ranked_finish_jobs(received_at) WHERE status = 'pending';

-- Existing retirement and deletion batches also reject pending jobs.
CREATE TRIGGER discard_finish_evidence AFTER UPDATE OF status ON ranked_finish_jobs
  WHEN NEW.status <> 'pending' AND NEW.replay IS NOT NULL
  BEGIN UPDATE ranked_finish_jobs SET replay = NULL WHERE run_id = NEW.run_id; END;
