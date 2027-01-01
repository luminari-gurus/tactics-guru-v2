import { revoked } from './lifecycle.mjs';
import { isProviderSession } from '../../src/server/leaderboard/session.ts';

export function validSession(session) {
  return isProviderSession(session) && typeof session.subject === 'string' &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(session.subject) &&
    Number.isSafeInteger(session.expiresAt) && session.expiresAt > Date.now();
}

export function revoke(db, { issuer, sessionId }, logout) {
  const entry = db.prepare(`INSERT INTO revoked_provider_sessions (issuer, session_id)
    VALUES (?, ?) ON CONFLICT DO NOTHING`).bind(issuer, sessionId);
  return logout ? db.batch([entry, logout]) : entry.run();
}

// Match Node's deletion digest. Neither the bearer nor raw subject is stored.
export async function identityDigest({ issuer, subject }) {
  const bytes = new TextEncoder().encode(JSON.stringify([issuer, subject]));
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex();
}

export async function resolveProfile(db, session, create) {
  const { issuer, sessionId } = session;
  const digest = await identityDigest(session);
  const deleted = 'SELECT 1 FROM deleted_player_identities WHERE digest = ?';
  const statements = [];
  if (create) {
    statements.push(db.prepare(`INSERT INTO player_profiles (id, identity_digest)
      SELECT ?, ? WHERE NOT EXISTS (${revoked}) AND NOT EXISTS (${deleted})
      ON CONFLICT (identity_digest) DO NOTHING`).bind(crypto.randomUUID(), digest, issuer, sessionId, digest));
  }
  statements.push(db.prepare(`SELECT EXISTS (${revoked}) AS revoked, EXISTS (${deleted}) AS deleted,
    p.id, p.alias, p.deleted_at FROM (SELECT 1) LEFT JOIN player_profiles p ON p.identity_digest = ?`)
    .bind(issuer, sessionId, digest, digest));
  const row = (await db.batch(statements)).at(-1).results[0];
  if (row.revoked) return 'revoked';
  if (row.deleted || row.deleted_at !== null) return 'deleted';
  return row.id === null ? 'missing' : { id: row.id, alias: row.alias };
}
