-- Historical projections have neither complete pins nor issuance metadata.
ALTER TABLE rulesets ADD COLUMN encounter_policy TEXT;
ALTER TABLE rulesets ADD COLUMN replay_version INTEGER CHECK (replay_version > 0);
ALTER TABLE rulesets ADD COLUMN rules_version INTEGER CHECK (rules_version > 0);
ALTER TABLE rulesets ADD COLUMN rng_version INTEGER CHECK (rng_version > 0);
ALTER TABLE rulesets ADD COLUMN content_version TEXT;
ALTER TABLE rulesets ADD COLUMN material_loot TEXT;
ALTER TABLE rulesets ADD COLUMN gathering TEXT CHECK (gathering IS NULL OR material_loot IS NOT NULL);
ALTER TABLE rulesets ADD COLUMN closes_at INTEGER;
ALTER TABLE rulesets ADD COLUMN finish_by INTEGER CHECK (
  (finish_by IS NULL AND closes_at IS NULL) OR
  (finish_by IS NOT NULL AND closes_at IS NOT NULL AND opens_at < closes_at AND closes_at <= finish_by
    AND encounter_policy IS NOT NULL AND replay_version IS NOT NULL AND rules_version IS NOT NULL
    AND rng_version IS NOT NULL AND content_version IS NOT NULL)
);

CREATE TRIGGER rulesets_no_update BEFORE UPDATE ON rulesets
  BEGIN SELECT RAISE(ABORT, 'Published ruleset is immutable'); END;
CREATE TRIGGER rulesets_no_delete BEFORE DELETE ON rulesets
  BEGIN SELECT RAISE(ABORT, 'Published ruleset is immutable'); END;

CREATE TABLE ranked_admission_rollovers (
  predecessor_id TEXT PRIMARY KEY REFERENCES rulesets(id),
  successor_id TEXT NOT NULL UNIQUE REFERENCES rulesets(id),
  CHECK (predecessor_id <> successor_id)
) STRICT;

CREATE TRIGGER ranked_admission_rollovers_no_conflicting_insert BEFORE INSERT ON ranked_admission_rollovers
  WHEN EXISTS (SELECT 1 FROM ranked_admission_rollovers
    WHERE predecessor_id = NEW.predecessor_id OR successor_id = NEW.successor_id)
  BEGIN SELECT RAISE(ABORT, 'Published admission rollover is immutable'); END;
CREATE TRIGGER ranked_admission_rollovers_no_update BEFORE UPDATE ON ranked_admission_rollovers
  BEGIN SELECT RAISE(ABORT, 'Published admission rollover is immutable'); END;
CREATE TRIGGER ranked_admission_rollovers_no_delete BEFORE DELETE ON ranked_admission_rollovers
  BEGIN SELECT RAISE(ABORT, 'Published admission rollover is immutable'); END;

ALTER TABLE ranked_attempts ADD COLUMN start_key TEXT;
ALTER TABLE ranked_attempts ADD COLUMN seed INTEGER CHECK (seed BETWEEN 0 AND 4294967295);
ALTER TABLE ranked_attempts ADD COLUMN created_at INTEGER CHECK (
  (start_key IS NULL AND seed IS NULL AND created_at IS NULL) OR
  (start_key IS NOT NULL AND seed IS NOT NULL AND created_at IS NOT NULL AND status IS NOT NULL)
);
CREATE UNIQUE INDEX attempts_start ON ranked_attempts(player_id, start_key);
CREATE TRIGGER attempts_identity_no_update
  BEFORE UPDATE OF run_id, player_id, start_key, ruleset_id, seed, created_at ON ranked_attempts
  BEGIN SELECT RAISE(ABORT, 'Issued attempt identity is immutable'); END;
