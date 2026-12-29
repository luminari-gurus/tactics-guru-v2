-- Older read projections do not establish attempt state. Leave it unknown
-- until reconciled with the source instead of treating old runs as open.
ALTER TABLE ranked_attempts ADD COLUMN status TEXT
  CHECK (status IN ('open', 'abandoned', 'replaced', 'finished'));
