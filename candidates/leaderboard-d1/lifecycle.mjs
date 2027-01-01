import { dungeonStandingsLimit } from '../../src/domain/rankedDungeonStandings.ts';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions.ts';
import { normalizeAlias } from '../../src/server/leaderboard/alias.ts';
import { otherPublicAlias } from './ranking.mjs';

// Internal only. The caller supplies an already resolved, stable player ID.
const lookup = (db, id) => db.prepare(
  'SELECT id, alias, deleted_at FROM player_profiles WHERE id = ?'
).bind(id);

function state(row) {
  if (!row) return 'missing';
  if (row.deleted_at !== null) return 'deleted';
  return { id: row.id, alias: row.alias };
}

export async function profileState(db, { trustedPlayerId }) {
  return state(await lookup(db, trustedPlayerId).first());
}

export async function ensureProfile(db, { trustedPlayerId }) {
  const [, profile] = await db.batch([
    db.prepare('INSERT INTO player_profiles (id) VALUES (?) ON CONFLICT (id) DO NOTHING').bind(trustedPlayerId),
    lookup(db, trustedPlayerId),
  ]);
  return state(profile.results[0]);
}

export const revoked = 'SELECT 1 FROM revoked_provider_sessions WHERE issuer = ? AND session_id = ?';

// HTTP writes recheck revocation in the same statement or deletion batch.
// Existing internal callers have no provider session or account migration.
export function sessionGuard(session) {
  return session ? { sql: ` AND NOT EXISTS (${revoked})`, args: [session.issuer, session.sessionId] }
    : { sql: '', args: [] };
}

// As in Node, the caller checks profile state first. Keep both ownership
// checks in the update so no read/write gap can overwrite a competing claim.
export async function setAlias(db, { trustedPlayerId }, input, now = Date.now(), session) {
  const normalized = normalizeAlias(input);
  if (typeof normalized === 'string') return normalized;
  const { alias, key } = normalized;
  const check = sessionGuard(session);
  return db.prepare(`UPDATE player_profiles SET alias = ?
    WHERE id = ? AND deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM player_profiles WHERE alias = ? COLLATE NOCASE AND id <> ?)
      AND (alias = ? COLLATE NOCASE OR NOT EXISTS (${otherPublicAlias}))${check.sql}
    RETURNING id, alias`).bind(alias, trustedPlayerId, key, trustedPlayerId, key,
      now, rankedDungeonV1.scoringVersion, dungeonStandingsLimit, key, trustedPlayerId, ...check.args).first();
}

// Internal projection of LeaderboardStore.retireAttempt. The last read also
// handles retries where the attempt was already retired with the same status.
export async function retireAttempt(db, { trustedPlayerId }, runId, status, session) {
  if (status !== 'abandoned' && status !== 'replaced') throw new TypeError('Invalid retirement status');
  const check = sessionGuard(session);
  const args = [trustedPlayerId, runId, ...check.args];
  const owned = `player_id = ? AND run_id = ?
    AND EXISTS (SELECT 1 FROM player_profiles WHERE id = player_id AND deleted_at IS NULL)${check.sql}`;
  const retired = `SELECT run_id AS runId, player_id AS playerId, ruleset_id AS rulesetId, status
    FROM ranked_attempts WHERE ${owned} AND status = ?`;
  const [, , attempt] = await db.batch([
    db.prepare(`UPDATE ranked_attempts SET status = ? WHERE ${owned} AND status = 'open'`)
      .bind(status, ...args),
    db.prepare(`UPDATE ranked_finish_jobs SET status = 'rejected', reason = 'attemptClosed'
      WHERE status = 'pending' AND run_id IN (
        SELECT run_id FROM ranked_attempts WHERE ${owned} AND status = ?
      )`).bind(...args, status),
    db.prepare(retired).bind(...args, status),
  ]);
  return attempt.results[0];
}

// Project only the deletion effects represented in the local read tables.
// Guard dependent writes before marking the profile so repeats are read-only.
export async function deleteProfile(db, { trustedPlayerId }, now = Date.now(), session, logout) {
  const check = sessionGuard(session);
  const active = 'SELECT id FROM player_profiles WHERE id = ? AND deleted_at IS NULL' + check.sql;
  const results = await db.batch([
    db.prepare(`UPDATE ranked_attempts SET run_alias = NULL,
        status = CASE WHEN status = 'open' THEN 'abandoned' ELSE status END
      WHERE player_id IN (${active})`).bind(trustedPlayerId, ...check.args),
    db.prepare(`UPDATE ranked_finish_jobs SET status = 'rejected', reason = 'attemptClosed'
      WHERE status = 'pending' AND run_id IN (
        SELECT run_id FROM ranked_attempts WHERE player_id IN (${active})
      )`).bind(trustedPlayerId, ...check.args),
    db.prepare(`UPDATE player_profiles SET alias = NULL, deleted_at = ?
      WHERE id = ? AND deleted_at IS NULL${check.sql}`).bind(now, trustedPlayerId, ...check.args),
    ...(logout ? [logout] : []),
    lookup(db, trustedPlayerId),
  ]);
  const row = results.at(-1).results[0];
  return row && row.deleted_at !== null ? { deletedAt: row.deleted_at } : undefined;
}
