import { onRequest } from '../../candidates/leaderboard-auth/pages.mjs';

// STAGING_ORIGIN is replaced at build time. Never select a service dynamically.
export default {
  fetch(request, env) {
    if (env.RELEASE_ENV !== 'staging' || env.APP_ORIGIN !== STAGING_ORIGIN ||
        new URL(request.url).origin !== STAGING_ORIGIN || env.PRODUCTION_API ||
        typeof env.STAGING_API?.fetch !== 'function') return new Response(null, { status: 404 });

    const forwarded = new Request(request, { redirect: 'manual' });
    for (const key of [...forwarded.headers.keys()]) {
      if (key.startsWith('cf-access-')) forwarded.headers.delete(key);
    }
    return onRequest({ request: forwarded, env, next: () => env.ASSETS.fetch(forwarded) });
  },
};
