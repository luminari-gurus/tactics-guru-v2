// Candidate Pages middleware. Never fall back to the other environment.
export function exactOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch { return false; }
}

export function onRequest({ request, env, next }) {
  const url = new URL(request.url);
  if (!/^\/(?:api\/auth|leaderboard)(?:\/|$)/.test(url.pathname)) return next();
  const staging = env.RELEASE_ENV === 'staging';
  const service = staging ? env.STAGING_API : env.PRODUCTION_API;
  if ((!staging && env.RELEASE_ENV !== 'production') || !exactOrigin(env.APP_ORIGIN) ||
      url.origin !== env.APP_ORIGIN || !service || (staging ? env.PRODUCTION_API : env.STAGING_API))
    return new Response(null, { status: 404 });
  return service.fetch(request);
}
