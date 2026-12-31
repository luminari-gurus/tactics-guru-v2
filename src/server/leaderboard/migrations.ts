import type { DatabaseSync } from 'node:sqlite';
import { pilotByDatabase } from './pilotMetrics.ts';

export const leaderboardMigrations = [
  `CREATE TABLE player_profiles (
    id TEXT PRIMARY KEY,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    alias TEXT,
    alias_key TEXT UNIQUE,
    created_at INTEGER NOT NULL,
    UNIQUE (issuer, subject),
    CHECK ((alias IS NULL) = (alias_key IS NULL))
  ) STRICT;`,
  `CREATE TABLE rulesets (
    id TEXT PRIMARY KEY,
    encounter_policy TEXT NOT NULL,
    replay_version INTEGER NOT NULL CHECK (replay_version > 0),
    rules_version INTEGER NOT NULL CHECK (rules_version > 0),
    rng_version INTEGER NOT NULL CHECK (rng_version > 0),
    content_version TEXT NOT NULL,
    scoring_version TEXT NOT NULL,
    opens_at INTEGER NOT NULL,
    closes_at INTEGER NOT NULL,
    finish_by INTEGER NOT NULL,
    CHECK (opens_at < closes_at AND closes_at <= finish_by)
  ) STRICT;
  CREATE TRIGGER rulesets_no_update BEFORE UPDATE ON rulesets
    BEGIN SELECT RAISE(ABORT, 'Published ruleset is immutable'); END;
  CREATE TRIGGER rulesets_no_delete BEFORE DELETE ON rulesets
    BEGIN SELECT RAISE(ABORT, 'Published ruleset is immutable'); END;`,
  `CREATE TABLE ranked_attempts (
    run_id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL REFERENCES player_profiles(id),
    start_key TEXT NOT NULL,
    ruleset_id TEXT NOT NULL REFERENCES rulesets(id),
    seed INTEGER NOT NULL CHECK (seed >= 0 AND seed <= 4294967295),
    status TEXT NOT NULL CHECK (status IN ('open', 'abandoned', 'replaced', 'finished')),
    created_at INTEGER NOT NULL,
    UNIQUE (player_id, start_key)
  ) STRICT;
  CREATE TRIGGER attempts_identity_no_update
    BEFORE UPDATE OF run_id, player_id, start_key, ruleset_id, seed, created_at ON ranked_attempts
    BEGIN SELECT RAISE(ABORT, 'Issued attempt identity is immutable'); END;`,
  `CREATE TABLE revoked_provider_sessions (
    issuer TEXT NOT NULL,
    session_id TEXT NOT NULL,
    PRIMARY KEY (issuer, session_id)
  ) STRICT;`,
  `CREATE TABLE ranked_finish_jobs (
    run_id TEXT PRIMARY KEY REFERENCES ranked_attempts(run_id),
    digest TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'rejected')),
    reason TEXT,
    replay TEXT,
    checkpoint TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    lease_id TEXT,
    lease_until INTEGER,
    CHECK ((status = 'pending') = (replay IS NOT NULL)),
    CHECK ((status = 'rejected') = (reason IS NOT NULL)),
    CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
    CHECK (status = 'pending' OR (checkpoint IS NULL AND lease_id IS NULL))
  ) STRICT;
  CREATE INDEX ranked_finish_pending ON ranked_finish_jobs (received_at, run_id) WHERE status = 'pending';
  CREATE TABLE ranked_results (
    run_id TEXT PRIMARY KEY REFERENCES ranked_attempts(run_id),
    player_id TEXT NOT NULL REFERENCES player_profiles(id),
    ruleset_id TEXT NOT NULL REFERENCES rulesets(id),
    floors_cleared INTEGER NOT NULL CHECK (floors_cleared >= 0),
    battles_won INTEGER NOT NULL CHECK (battles_won >= 0),
    accepted_at INTEGER NOT NULL,
    state_hash TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER ranked_results_no_update BEFORE UPDATE ON ranked_results
    BEGIN SELECT RAISE(ABORT, 'Verified result is immutable'); END;
  CREATE TRIGGER ranked_results_no_delete BEFORE DELETE ON ranked_results
    BEGIN SELECT RAISE(ABORT, 'Verified result is immutable'); END;`,
  `ALTER TABLE player_profiles ADD COLUMN deleted_at INTEGER;
  CREATE TABLE ranked_disqualifications (
    run_id TEXT PRIMARY KEY REFERENCES ranked_results(run_id),
    disqualified_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX ranked_results_board ON ranked_results
    (ruleset_id, player_id, floors_cleared DESC, battles_won DESC, accepted_at, run_id);`,
  `CREATE TABLE deleted_player_identities (
    digest TEXT PRIMARY KEY,
    deleted_at INTEGER NOT NULL
  ) STRICT;
  INSERT INTO deleted_player_identities (digest, deleted_at)
    SELECT subject, deleted_at FROM player_profiles WHERE issuer = 'deleted' AND deleted_at IS NOT NULL;`,
  `ALTER TABLE ranked_attempts ADD COLUMN run_alias TEXT;
  UPDATE ranked_attempts SET run_alias = (SELECT alias FROM player_profiles
    WHERE id = ranked_attempts.player_id AND deleted_at IS NULL);`,
  `CREATE TABLE ranked_admission_rollovers (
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
    BEGIN SELECT RAISE(ABORT, 'Published admission rollover is immutable'); END;`,
  // Crafting pins (ranked-dungeon-v3, #890). Earlier rulesets keep NULL: no material drops or gathering.
  `ALTER TABLE rulesets ADD COLUMN material_loot TEXT;
  ALTER TABLE rulesets ADD COLUMN gathering TEXT CHECK (gathering IS NULL OR material_loot IS NOT NULL);`,
  // #899 adopts the private shop inventory in place. Imports, trusted effects and
  // user debits leave durable operation receipts, never a second inventory.
  `CREATE TABLE IF NOT EXISTS profile_inventories (
    player_id TEXT PRIMARY KEY REFERENCES player_profiles(id),
    envelope TEXT NOT NULL
  ) STRICT;
  CREATE TABLE profile_inventory_receipts (
    operation TEXT PRIMARY KEY,
    player_id TEXT NOT NULL REFERENCES player_profiles(id),
    fingerprint TEXT NOT NULL,
    login TEXT UNIQUE
  ) STRICT;
  CREATE INDEX profile_receipts_owner ON profile_inventory_receipts(player_id);
  CREATE TRIGGER scrub_profile_inventory AFTER UPDATE OF deleted_at ON player_profiles
    WHEN NEW.deleted_at IS NOT NULL BEGIN
      DELETE FROM profile_inventories WHERE player_id = NEW.id;
      DELETE FROM profile_inventory_receipts WHERE player_id = NEW.id;
    END;
  DELETE FROM profile_inventories WHERE player_id IN (SELECT id FROM player_profiles WHERE deleted_at IS NOT NULL);`,
] as const;

export function transaction<T>(db: DatabaseSync, callback: () => T): T {
  const metrics = pilotByDatabase.get(db);
  const start = performance.now();
  try { db.exec('BEGIN IMMEDIATE'); }
  catch (error) {
    metrics?.writeConflict(error);
    throw error;
  } finally {
    metrics?.writeLock.observe(performance.now() - start);
  }
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    metrics?.writeConflict(error);
    db.exec('ROLLBACK');
    throw error;
  }
}

export function migrate(db: DatabaseSync): void {
  transaction(db, () => {
    const current = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (!Number.isInteger(current) || current < 0 || current > leaderboardMigrations.length) {
      throw new Error('Leaderboard database schema is unsupported by this image');
    }
    for (let index = current; index < leaderboardMigrations.length; index++) {
      db.exec(leaderboardMigrations[index]);
      db.exec(`PRAGMA user_version = ${index + 1}`);
    }
  });
}
