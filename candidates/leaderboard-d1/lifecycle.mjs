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

// As in Node, the caller checks profile state first. Keep both ownership
// checks in the update so no read/write gap can overwrite a competing claim.
export async function setAlias(db, { trustedPlayerId }, input, now = Date.now()) {
  const normalized = normalizeAlias(input);
  if (typeof normalized === 'string') return normalized;
  const { alias, key } = normalized;
  return db.prepare(`UPDATE player_profiles SET alias = ?
    WHERE id = ? AND deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM player_profiles WHERE alias = ? COLLATE NOCASE AND id <> ?)
      AND (alias = ? COLLATE NOCASE OR NOT EXISTS (${otherPublicAlias}))
    RETURNING id, alias`).bind(alias, trustedPlayerId, key, trustedPlayerId, key,
      now, rankedDungeonV1.scoringVersion, dungeonStandingsLimit, key, trustedPlayerId).first();
}
