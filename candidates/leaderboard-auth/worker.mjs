import { betterAuth } from 'better-auth';
import { magicLink } from 'better-auth/plugins/magic-link';
import { accountRoutes } from '../leaderboard-d1/accountWorker.mjs';
import { revoke, validSession } from '../leaderboard-d1/identity.mjs';
import standings from '../leaderboard-d1/worker.mjs';

const origin = 'https://game.invalid';
const callback = origin + '/?account=verify';
const base = '/api/auth';
const issue = base + '/sign-in/magic-link';
const verify = base + '/magic-link/verify';
const routes = new Map([[issue, 'POST'], [verify, 'GET'], [base + '/sign-out', 'POST'], [base + '/get-session', 'GET']]);
const deny = status => new Response(null, { status });

const accounts = '/leaderboard/account/';

// Installation namespace for the game identity digest. No provider lookup or email linking.
async function gameSession(auth, headers) {
  const value = await auth.api.getSession({ headers });
  if (!value?.user.emailVerified || value.session.userId !== value.user.id) return;
  // A stale form may outlive a cookie change in another tab. This can only deny access.
  const expected = headers.get('X-Expected-Auth-User');
  if (expected !== null && expected !== value.user.id) return;
  const session = { issuer: origin + '/auth/v1', subject: value.user.id,
    sessionId: value.session.id, expiresAt: value.session.expiresAt.getTime() };
  return validSession(session) ? session : undefined;
}

// Local candidate only. Enrollment stays closed.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const game = path.startsWith(accounts);
    if (!game && !path.startsWith(base + '/')) return standings.fetch(request, env);
    if (env.LOCAL_ACCOUNTS !== true || !env.DB || !env.AUTH_DB || !env.MAIL_SINK || !env.FIXTURE_SECRET) return deny(404);
    if (!game && !routes.has(path)) return deny(404);
    if (url.origin !== origin || (!game && request.method !== routes.get(path))) return deny(403);
    const from = request.headers.get('Origin');
    if (from !== origin && (from !== null || request.method !== 'GET')) return deny(403);
    if (path === verify) {
      if (url.searchParams.size !== 2 || !url.searchParams.get('token') ||
          url.searchParams.get('callbackURL') !== callback) return deny(400);
    } else if (!game && url.search) return deny(400);
    if (path === issue) {
      if (request.headers.get('Content-Type') !== 'application/json') return deny(415);
      const input = await request.clone().json().catch(() => null);
      if (typeof input?.email !== 'string' || !input.email.endsWith('@example.invalid') ||
          input.callbackURL !== callback || Object.keys(input).length !== 2) return deny(400);
    }
    const auth = betterAuth({
      baseURL: origin, secret: env.FIXTURE_SECRET, database: env.AUTH_DB,
      trustedOrigins: [origin], telemetry: { enabled: false },
      advanced: { database: { generateId: 'uuid' }, ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
      session: { expiresIn: env.FIXTURE_TTL ?? 3600, disableSessionRefresh: true },
      plugins: [magicLink({
        storeToken: 'hashed', expiresIn: env.FIXTURE_LINK_TTL ?? 300,
        async sendMagicLink({ email, url }) {
          const result = await env.MAIL_SINK.fetch('https://mail.invalid/', {
            method: 'POST', body: JSON.stringify({ email, url }),
          });
          if (!result.ok) throw new Error('Fixture sink unavailable');
        },
      })],
    });
    if (game) {
      const handler = accountRoutes(req => gameSession(auth, req.headers), 'Cookie');
      const response = await handler.fetch(request, { ...env, ORIGINS: [origin] });
      if (request.method !== 'DELETE' || response.status !== 204) return response;
      // Commit game revocation or deletion first. A lost auth response cannot restore access.
      const logout = await auth.api.signOut({ headers: request.headers, asResponse: true });
      const headers = new Headers(response.headers);
      for (const cookie of logout.headers.getSetCookie()) headers.append('Set-Cookie', cookie);
      return new Response(null, { status: 204, headers });
    }
    if (path === base + '/sign-out') {
      const session = await gameSession(auth, request.headers);
      if (session) await revoke(env.DB, session);
    }
    if (path === base + '/get-session') {
      const value = await auth.api.getSession({ headers: request.headers });
      return Response.json(value && {
        user: { id: value.user.id, emailVerified: value.user.emailVerified },
        expiresAt: value.session.expiresAt,
      }, { headers: { 'Cache-Control': 'no-store' } });
    }
    return auth.handler(request);
  },
};
