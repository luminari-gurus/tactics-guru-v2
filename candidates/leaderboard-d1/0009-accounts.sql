-- Keep historical projection-only rows unreachable until identity reconciliation.
ALTER TABLE player_profiles ADD COLUMN identity_digest TEXT;
CREATE UNIQUE INDEX profile_identity ON player_profiles(identity_digest);

CREATE TABLE revoked_provider_sessions (
  issuer TEXT NOT NULL,
  session_id TEXT NOT NULL,
  PRIMARY KEY (issuer, session_id)
) STRICT;

CREATE TABLE deleted_player_identities (
  digest TEXT PRIMARY KEY,
  deleted_at INTEGER NOT NULL
) STRICT;

CREATE TRIGGER remember_identity_deletion AFTER UPDATE OF deleted_at ON player_profiles
  WHEN NEW.deleted_at IS NOT NULL AND NEW.identity_digest IS NOT NULL
  BEGIN INSERT INTO deleted_player_identities (digest, deleted_at)
    VALUES (NEW.identity_digest, NEW.deleted_at) ON CONFLICT (digest) DO NOTHING; END;
