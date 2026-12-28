-- Only columns needed for public reads. The attempt owns the player and board.
CREATE TABLE player_profiles (
  id TEXT PRIMARY KEY,
  deleted_at INTEGER
) STRICT;

CREATE TABLE rulesets (
  id TEXT PRIMARY KEY,
  opens_at INTEGER NOT NULL,
  scoring_version TEXT NOT NULL
) STRICT;

CREATE TABLE ranked_attempts (
  run_id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES player_profiles(id),
  ruleset_id TEXT NOT NULL REFERENCES rulesets(id),
  run_alias TEXT
) STRICT;

CREATE INDEX attempts_board ON ranked_attempts (ruleset_id, player_id);

CREATE TABLE ranked_results (
  run_id TEXT PRIMARY KEY REFERENCES ranked_attempts(run_id),
  floors_cleared INTEGER NOT NULL CHECK (floors_cleared >= 0),
  battles_won INTEGER NOT NULL CHECK (battles_won >= 0),
  accepted_at INTEGER NOT NULL
) STRICT;

CREATE TABLE ranked_disqualifications (
  run_id TEXT PRIMARY KEY REFERENCES ranked_results(run_id),
  disqualified_at INTEGER NOT NULL
) STRICT;
