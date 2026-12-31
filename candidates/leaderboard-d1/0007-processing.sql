ALTER TABLE ranked_finish_jobs ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0);
ALTER TABLE ranked_finish_jobs ADD COLUMN checkpoint TEXT CHECK (length(CAST(checkpoint AS BLOB)) <= 262144);
ALTER TABLE ranked_finish_jobs ADD COLUMN lease_id TEXT;
ALTER TABLE ranked_finish_jobs ADD COLUMN lease_until INTEGER CHECK ((lease_id IS NULL) = (lease_until IS NULL));
ALTER TABLE ranked_finish_jobs ADD COLUMN settlement_id TEXT;
CREATE UNIQUE INDEX finish_active_leases ON ranked_finish_jobs(lease_id) WHERE lease_id IS NOT NULL;
ALTER TABLE ranked_results ADD COLUMN state_hash TEXT;

-- Expiry, deletion and retirement also end any outstanding slice.
CREATE TRIGGER discard_finish_progress AFTER UPDATE OF status ON ranked_finish_jobs
  WHEN NEW.status <> 'pending' AND (NEW.checkpoint IS NOT NULL OR NEW.lease_id IS NOT NULL)
  BEGIN UPDATE ranked_finish_jobs SET checkpoint = NULL, lease_id = NULL, lease_until = NULL WHERE run_id = NEW.run_id; END;
