import { exactOrigin } from './pages.mjs';

export function release(env) {
  return ['staging', 'production'].includes(env.RELEASE_ENV) && exactOrigin(env.APP_ORIGIN) &&
    /^[0-9a-f]{40}$/.test(env.RELEASE_SHA) && typeof env.VERSION_METADATA?.id === 'string' && !!env.VERSION_METADATA.id &&
    env.DB && env.AUTH_DB && env.FINISH_QUEUE?.send && /^[0-9a-f]{64}$/.test(env.CHECKPOINT_KEY) &&
    typeof env.AUTH_SECRET === 'string' && env.AUTH_SECRET.length >= 32 &&
    !env.LOCAL_ACCOUNTS && !env.MAIL_SINK && !env.FIXTURE_SECRET && mailReady(env);
}

function mailReady(env) {
  try {
    const url = new URL(env.MAIL_ENDPOINT);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
      url.origin !== env.APP_ORIGIN && typeof env.MAIL_TOKEN === 'string' && !!env.MAIL_TOKEN.trim() &&
      /^[^\s@]+@[^\s@]+$/.test(env.MAIL_FROM);
  } catch { return false; }
}

// Fixed relay contract. No endpoint, sender or template comes from the request.
export async function deliver(env, email, url) {
  const response = await fetch(env.MAIL_ENDPOINT, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000),
    headers: { Authorization: 'Bearer ' + env.MAIL_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: email, subject: 'Sign in to Tactics Guru',
      text: 'Use this link to sign in within five minutes:\n' + url }),
  });
  await response.body?.cancel();
  if (!response.ok) throw Error('Mail relay unavailable');
}

export async function health(request, env) {
  const headers = { 'Cache-Control': 'no-store' };
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET' } });
  try {
    if (!release(env)) throw Error();
    const [cursor] = await Promise.all([
      env.DB.prepare('SELECT after_row FROM finish_sweep WHERE id = 1').first(),
      env.DB.prepare(`SELECT p.identity_digest, l.attempts, j.checkpoint, j.lease_id, r.state_hash, a.start_key,
        b.content_version, s.session_id, d.digest, x.successor_id FROM player_profiles p, provider_logout_jobs l,
        ranked_finish_jobs j, ranked_results r, ranked_attempts a, rulesets b, revoked_provider_sessions s,
        deleted_player_identities d, ranked_admission_rollovers x LIMIT 0`).all(),
      env.AUTH_DB.prepare(`SELECT u.emailVerified, s.userId, s.expiresAt, a.providerId, v.identifier
        FROM user u, session s, account a, verification v LIMIT 0`).all(),
    ]);
    if (!cursor) throw Error();
    return Response.json({ ok: true, revision: env.RELEASE_SHA, environment: env.RELEASE_ENV,
      version: env.VERSION_METADATA.id }, { headers });
  } catch { return Response.json({ ok: false }, { status: 503, headers }); }
}
