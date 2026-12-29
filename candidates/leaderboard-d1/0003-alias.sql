-- Normalized aliases are ASCII. Existing profiles keep their current claims.
CREATE UNIQUE INDEX profile_alias ON player_profiles(alias COLLATE NOCASE);
