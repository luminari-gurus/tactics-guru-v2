CREATE TABLE profile_inventories (
  player_id TEXT PRIMARY KEY REFERENCES player_profiles(id),
  envelope TEXT NOT NULL,
  last_write TEXT
) STRICT;
CREATE TABLE profile_inventory_receipts (
  operation TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES player_profiles(id),
  fingerprint TEXT NOT NULL
) STRICT;
CREATE INDEX profile_receipts_owner ON profile_inventory_receipts(player_id);

CREATE TRIGGER scrub_profile_inventory AFTER UPDATE OF deleted_at ON player_profiles
  WHEN NEW.deleted_at IS NOT NULL
  BEGIN DELETE FROM profile_inventories WHERE player_id = NEW.id; END;
CREATE TRIGGER scrub_profile_receipts AFTER UPDATE OF deleted_at ON player_profiles
  WHEN NEW.deleted_at IS NOT NULL
  BEGIN DELETE FROM profile_inventory_receipts WHERE player_id = NEW.id; END;
