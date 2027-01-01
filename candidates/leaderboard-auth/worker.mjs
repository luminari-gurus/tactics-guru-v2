import { betterAuth } from 'better-auth';
import { magicLink } from 'better-auth/plugins/magic-link';
import { accountRoutes } from '../leaderboard-d1/accountWorker.mjs';
import { revoke, validSession } from '../leaderboard-d1/identity.mjs';
import { finishLogout, logoutJob, recoverLogouts } from './logout.mjs';
import standings from '../leaderboard-d1/worker.mjs';
import jobs from '../leaderboard-d1/jobs.mjs';
import { confirm, confirmPath, deliver, issued } from './brevo.mjs';
import { reserveIssue } from './issuanceLimit.mjs';
import { health, release } from './release.mjs';
const base = '/api/auth';
const issue = base + '/sign-in/magic-link';
const verify = base + '/magic-link/verify';
const routes = new Map([[issue, 'POST'], [verify, 'GET'], [base + '/sign-out', 'POST'], [base + '/get-session', 'GET']]);
const deny = status => new Response(null, { status });

const accounts = '/leaderboard/account/';

// Installation namespace for the game identity digest. No provider lookup or email linking.
async function gameSession(auth, headers, origin) {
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
function enabled(env) {
  return env.LOCAL_ACCOUNTS === true && env.DB && env.AUTH_DB && env.MAIL_SINK && env.FIXTURE_SECRET;
}

// The default fixture stays closed. Only test construction supplies a recording seed.
export const cookieWorker = ({ admissions = 'closed', generate } = {}) => ({
  async queue(batch, env) {
    if (!release(env) && !(env.RELEASE_ENV === undefined && enabled(env) && /^[0-9a-f]{64}$/.test(env.CHECKPOINT_KEY)))
      throw Error('Finish consumer unavailable');
    await jobs.queue(batch, env);
  },
  async scheduled(event, env) {
    if (env.RELEASE_ENV === undefined) {
      if (enabled(env)) await recoverLogouts(env);
      return;
    }
    if (!release(env)) throw Error('Scheduled services unavailable');
    const results = await Promise.allSettled([recoverLogouts(env), jobs.scheduled(event, env)]);
    if (results.some(r => r.status === 'rejected')) throw Error('Scheduled recovery failed');
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const deployed = env.RELEASE_ENV !== undefined;
    const origin = deployed ? env.APP_ORIGIN : 'https://game.invalid';
    const callback = origin + '/?account=verify';
    if (deployed) {
      if (url.origin !== origin || (request.headers.has('Origin') && request.headers.get('Origin') !== origin))
        return deny(403);
      if (path === '/leaderboard/healthz' && !url.search) return health(request, env);
      if (!release(env)) return deny(503);
      env = { ...env, ORIGINS: [origin] };
    }
    const game = path.startsWith(accounts);
    if (!game && !path.startsWith(base + '/')) return standings.fetch(request, env);
    if (!deployed && !enabled(env)) return deny(404);
    const confirmation = deployed && path === confirmPath;
    if (deployed && path === verify) return deny(404);
    if (!game && !confirmation && !routes.has(path)) return deny(404);
    if (url.origin !== origin || (!game && !confirmation && request.method !== routes.get(path))) return deny(403);
    const from = request.headers.get('Origin');
    if (from !== origin && (from !== null || request.method !== 'GET')) return deny(403);
    if (path === verify) {
      if (url.searchParams.size !== 2 || !url.searchParams.get('token') ||
          url.searchParams.get('callbackURL') !== callback) return deny(400);
    } else if (!game && url.search) return deny(400);
    if (path === issue) {
      if (request.headers.get('Content-Type') !== 'application/json') return deny(415);
      const input = await request.clone().json().catch(() => null);
      if (typeof input?.email !== 'string' || (!deployed && !input.email.endsWith('@example.invalid')) ||
          input.callbackURL !== callback || Object.keys(input).length !== 2) return deny(400);
      if (deployed) {
        if (input.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return deny(400);
        try {
          if (!await reserveIssue(env, input.email, request.headers.get('CF-Connecting-IP')))
            return new Response(null, { status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
        } catch { return deny(503); }
      }
    }
    let sent;
    const auth = betterAuth({
      logger: { disabled: true }, onAPIError: { throw: deployed },
      baseURL: origin, secret: deployed ? env.AUTH_SECRET : env.FIXTURE_SECRET, database: env.AUTH_DB,
      trustedOrigins: [origin], telemetry: { enabled: false },
      advanced: { database: { generateId: 'uuid' }, ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
      session: { expiresIn: deployed ? 3600 : env.FIXTURE_TTL ?? 3600, disableSessionRefresh: true },
      plugins: [magicLink({
        storeToken: 'hashed', expiresIn: deployed ? 300 : env.FIXTURE_LINK_TTL ?? 300,
        async sendMagicLink({ email, url, token }) {
          if (deployed) {
            await deliver(env, email, token);
            sent = token;
            return;
          }
          const result = await env.MAIL_SINK.fetch('https://mail.invalid/', {
            method: 'POST', body: JSON.stringify({ email, url }),
          });
          if (!result.ok) throw new Error('Fixture sink unavailable');
        },
      })],
    });
    if (game || path === base + '/sign-out') {
      // Resolve once. The write and its cleanup must address the same session.
      let current;
      const resolve = () => current ??= gameSession(auth, request.headers, origin);
      const signOut = () => auth.api.signOut({ headers: request.headers, asResponse: true });
      if (game) {
        const handler = accountRoutes(resolve, 'Cookie', { logoutJob, generate,
          admissions: deployed ? (env.RANKED_ADMISSIONS === 'open' ? 'seven' : 'closed') : admissions });
        const response = await handler.fetch(request, { ...env, ORIGINS: [origin] });
        if (request.method !== 'DELETE' || response.status !== 204) return response;
        return finishLogout(env, await resolve(), signOut, response);
      }
      const session = await resolve();
      if (!session) return deny(401);
      try {
        await revoke(env.DB, session, logoutJob(env.DB, session));
      } catch {
        return deny(500);
      }
      return finishLogout(env, session, signOut);
    }
    if (path === base + '/get-session') {
      const value = await auth.api.getSession({ headers: request.headers });
      const pending = value && await env.DB.prepare('SELECT 1 FROM provider_logout_jobs WHERE session_id = ?')
        .bind(value.session.id).first();
      return Response.json(pending ? null : value && {
        user: { id: value.user.id, emailVerified: value.user.emailVerified },
        expiresAt: value.session.expiresAt,
      }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (confirmation) return confirm(request, env, auth).catch(() => deny(400));
    if (deployed && path === issue) {
      const response = await auth.handler(request).catch(() => null);
      if (!response?.ok || !sent) return deny(response?.status === 429 ? 429 : 503);
      return issued(env, sent);
    }
    return auth.handler(request);
  },
});

// d1-release: fetch queue scheduled health-v1
export default cookieWorker();
