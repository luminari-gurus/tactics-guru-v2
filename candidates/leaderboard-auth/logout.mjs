// Only the local Better Auth composition can register a job. Keep the game
// operation and its retry obligation in the same D1 transaction.
export function logoutJob(db, { sessionId }, playerId) {
  const insert = 'INSERT INTO provider_logout_jobs (session_id)';
  const deduplicate = ' ON CONFLICT (session_id) DO NOTHING';
  if (!playerId) return db.prepare(insert + ' VALUES (?)' + deduplicate).bind(sessionId);
  // A concurrent revocation can prevent the profile UPDATE.
  return db.prepare(insert + ' SELECT ? FROM player_profiles WHERE id = ? AND deleted_at IS NOT NULL' + deduplicate)
    .bind(sessionId, playerId);
}

async function acknowledge(db, id) {
  await db.prepare('DELETE FROM provider_logout_jobs WHERE session_id = ?').bind(id).run();
}

// Better Auth can return success and clear cookies even after a failed
// session DELETE. Acknowledge only an absent row, never the status alone.
export async function finishLogout(env, session, signOut, gameResponse) {
  const headers = new Headers(gameResponse?.headers);
  headers.set('Cache-Control', 'no-store');
  try {
    const logout = await signOut();
    for (const cookie of logout.headers.getSetCookie()) headers.append('Set-Cookie', cookie);
    const present = await env.AUTH_DB.prepare('SELECT 1 FROM session WHERE id = ?').bind(session.sessionId).first();
    if (!present && logout.ok) {
      await acknowledge(env.DB, session.sessionId);
      return gameResponse ? new Response(null, { status: 204, headers })
        : Response.json({ success: true }, { headers });
    }
  } catch {
    // Either database may have committed before losing the response.
  }
  return Response.json({ providerLogout: 'pending' }, { status: 202, headers });
}

// A scheduled retry needs neither the old token nor another client request.
// Limit the batch and rotate persistent failures behind newer work.
export async function recoverLogouts({ DB, AUTH_DB }) {
  const { results } = await DB.prepare(
    'SELECT session_id FROM provider_logout_jobs ORDER BY attempts, session_id LIMIT 16'
  ).all();
  let failed = 0;
  for (const { session_id: id } of results) {
    try {
      const [, check] = await AUTH_DB.batch([
        AUTH_DB.prepare('DELETE FROM session WHERE id = ?').bind(id),
        AUTH_DB.prepare('SELECT 1 FROM session WHERE id = ?').bind(id),
      ]);
      if (check.results.length) throw new Error('Session remains');
      await acknowledge(DB, id);
    } catch {
      await DB.prepare('UPDATE provider_logout_jobs SET attempts = attempts + 1 WHERE session_id = ?').bind(id).run();
      failed++;
    }
  }
  if (failed) throw new Error(`Provider logout retries pending: ${failed}`);
}
