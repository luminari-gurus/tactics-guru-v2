// Opt-in local composition. The verifier comes from trusted construction only.
import { IdentityProviderUnavailable } from '../../src/server/leaderboard/session.ts';
import { resolveProfile, revoke, validSession } from './identity.mjs';
import { deleteProfile, setAlias } from './lifecycle.mjs';
import { readRecords } from './personal.mjs';
import publicWorker from './worker.mjs';

const routes = new Map([
  ['/leaderboard/account/session', ['POST', 'DELETE']],
  ['/leaderboard/account/profile', ['GET', 'PATCH', 'DELETE']],
  ['/leaderboard/account/records', ['GET']],
]);

async function aliasBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return;
  const bytes = new Uint8Array(1024);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.length > bytes.length) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, size);
    size += value.length;
  }
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size)));
    if (body && Object.hasOwn(body, 'alias') && Object.keys(body).length === 1 && typeof body.alias === 'string') return body.alias;
  } catch { /* malformed UTF-8 or JSON */ }
}

export function accountWorker(verifySession) {
  if (typeof verifySession !== 'function') return publicWorker;
  return { async fetch(request, env) {
    const url = new URL(request.url);
    const methods = routes.get(url.pathname);
    if (!methods || request.url.includes('?')) return publicWorker.fetch(request, env);
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
    const send = (status, body) => status === 204 ? new Response(null, { status, headers })
      : Response.json(body, { status, headers });
    const fail = (status, error) => send(status, { error });
    const unauthorized = () => {
      headers.set('WWW-Authenticate', 'Bearer');
      return fail(401, 'authenticationRequired');
    };
    const origin = request.headers.get('Origin');
    if (origin !== null) {
      if (!Array.isArray(env.ORIGINS) || !env.ORIGINS.includes(origin)) return fail(403, 'originDenied');
      headers.set('Access-Control-Allow-Origin', origin);
    }
    const { method } = request;
    if (method === 'OPTIONS') {
      const wanted = request.headers.get('Access-Control-Request-Method');
      const names = request.headers.get('Access-Control-Request-Headers')?.toLowerCase().split(',').map(s => s.trim());
      if (!origin || !methods.includes(wanted) ||
          names?.some(name => name !== 'authorization' && !(wanted === 'PATCH' && name === 'content-type'))) {
        return fail(403, 'preflightDenied');
      }
      headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
      headers.set('Access-Control-Allow-Methods', methods.join(', '));
      headers.set('Access-Control-Allow-Headers', wanted === 'PATCH' ? 'Authorization, Content-Type' : 'Authorization');
      return send(204);
    }
    if (!methods.includes(method)) {
      headers.set('Allow', [...methods, 'OPTIONS'].join(', '));
      return fail(405, 'methodNotAllowed');
    }
    try {
      const token = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
      if (!token) return unauthorized();
      const session = await verifySession(token);
      if (!validSession(session)) return unauthorized();
      const db = env.DB;
      const sessionPath = url.pathname.endsWith('/session');
      if (sessionPath && method === 'DELETE') {
        await revoke(db, session);
        return send(204);
      }
      const profile = await resolveProfile(db, session, sessionPath);
      if (profile === 'revoked') return unauthorized();
      if (profile === 'deleted') return method === 'DELETE' ? send(204) : fail(410, 'accountDeleted');
      if (profile === 'missing') return fail(404, 'notFound');
      const owner = { trustedPlayerId: profile.id };
      if (url.pathname.endsWith('/records')) {
        const records = await readRecords(db, owner);
        return records ? send(200, records) : fail(410, 'accountDeleted');
      }
      if (method === 'DELETE') {
        const deletion = await deleteProfile(db, owner, Date.now(), session);
        return deletion ? send(204) : unauthorized();
      }
      if (method === 'PATCH') {
        if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return fail(415, 'jsonRequired');
        }
        const alias = await aliasBody(request);
        if (alias === null) return fail(413, 'bodyTooLarge');
        if (alias === undefined) return fail(400, 'invalidBody');
        if (!validSession(session)) return unauthorized();
        const updated = await setAlias(db, owner, alias, Date.now(), session);
        if (typeof updated === 'string') return fail(400, updated);
        if (updated) return send(200, updated);
        const current = await resolveProfile(db, session, false);
        return current === 'revoked' ? unauthorized() : fail(409, 'aliasTaken');
      }
      return send(200, profile);
    } catch (error) {
      return error instanceof IdentityProviderUnavailable ? fail(503, 'identityProviderUnavailable')
        : fail(500, 'internalError');
    }
  } };
}
