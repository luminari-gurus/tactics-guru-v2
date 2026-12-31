-- Local Better Auth only. The ID is the provider row key, never its cookie token.
CREATE TABLE provider_logout_jobs (
  session_id TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX provider_logout_order ON provider_logout_jobs (attempts, session_id);
