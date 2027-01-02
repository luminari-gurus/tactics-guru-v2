import { onRequest } from '../../candidates/leaderboard-auth/pages.mjs';

// Both constants are compiled into this deployment, including its rollback copy.
export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (!/^\/(?:api\/auth|leaderboard)(?:\/|$)/.test(url.pathname)) return env.ASSETS.fetch(request);
    if (url.origin !== PRODUCTION_ORIGIN) return new Response(null, { status: 404 });
    // A configuration failure must never impersonate the inert Worker's 404.
    if (env.APP_ORIGIN !== PRODUCTION_ORIGIN || env.RELEASE_ENV !== 'production' ||
        env.STAGING_API || typeof env.PRODUCTION_API?.fetch !== 'function') {
      return new Response(null, { status: 503 });
    }
    if (HEALTH_ONLY && (url.pathname !== '/leaderboard/healthz' || url.search || request.method !== 'GET')) {
      return new Response(null, { status: 503 });
    }
    const forwarded = new Request(request, { redirect: 'manual' });
    for (const name of [...forwarded.headers.keys()]) {
      if (name.startsWith('cf-access-')) forwarded.headers.delete(name);
    }
    return onRequest({ request: forwarded, env, next: () => new Response(null, { status: 503 }) });
  },
};
