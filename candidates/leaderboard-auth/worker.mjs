import { betterAuth } from 'better-auth';
import { magicLink } from 'better-auth/plugins/magic-link';
import standings from '../leaderboard-d1/worker.mjs';

const origin = 'https://game.invalid';
const callback = origin + '/?account=verify';
const base = '/api/auth';
const issue = base + '/sign-in/magic-link';
const verify = base + '/magic-link/verify';
const routes = new Map([[issue, 'POST'], [verify, 'GET'], [base + '/sign-out', 'POST'], [base + '/get-session', 'GET']]);
const deny = status => new Response(null, { status });

// Disposable fixture only. No hosted mail, player creation or identity mapping.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith(base + '/')) return standings.fetch(request, env);
    if (!env.AUTH_DB || !env.MAIL_SINK || !env.FIXTURE_SECRET || !routes.has(path)) return deny(404);
    if (url.origin !== origin || request.method !== routes.get(path)) return deny(403);
    const from = request.headers.get('Origin');
    if (from !== origin && (from !== null || request.method === 'POST')) return deny(403);
    if (path === verify) {
      if (url.searchParams.size !== 2 || !url.searchParams.get('token') ||
          url.searchParams.get('callbackURL') !== callback) return deny(400);
    } else if (url.search) return deny(400);
    if (path === issue) {
      if (request.headers.get('Content-Type') !== 'application/json') return deny(415);
      const input = await request.clone().json().catch(() => null);
      if (typeof input?.email !== 'string' || !input.email.endsWith('@example.invalid') ||
          input.callbackURL !== callback || Object.keys(input).length !== 2) return deny(400);
    }
    const auth = betterAuth({
      baseURL: origin, secret: env.FIXTURE_SECRET, database: env.AUTH_DB,
      trustedOrigins: [origin], telemetry: { enabled: false },
      advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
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
