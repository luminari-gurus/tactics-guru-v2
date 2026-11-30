import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { normalizeAlias } from './alias';
import { IdentityProviderUnavailable, type VerifySession } from './session';
import type { LeaderboardStore } from './store';

interface ApiOptions {
  readonly origins: ReadonlySet<string>;
  readonly stagingToken?: string;
  readonly verifySession?: VerifySession;
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function allowOrigin(request: IncomingMessage, response: ServerResponse, options: ApiOptions): boolean {
  response.setHeader('Vary', 'Origin');
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (!options.origins.has(origin)) {
    send(response, 403, { error: 'originDenied' });
    return false;
  }
  response.setHeader('Access-Control-Allow-Origin', origin);
  return true;
}

function unauthorized(response: ServerResponse): void {
  response.setHeader('WWW-Authenticate', 'Bearer');
  send(response, 401, { error: 'authenticationRequired' });
}

async function aliasBody(request: IncomingMessage, response: ServerResponse) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    send(response, 415, { error: 'jsonRequired' });
    return undefined;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 1024) {
      request.resume();
      send(response, 413, { error: 'bodyTooLarge' });
      return undefined;
    }
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    send(response, 400, { error: 'invalidBody' });
    return undefined;
  }
  if (!body || typeof body !== 'object' || !('alias' in body) || Object.keys(body).length !== 1) {
    send(response, 400, { error: 'invalidBody' });
    return undefined;
  }
  const alias = normalizeAlias(body.alias);
  if (typeof alias !== 'string') return alias;
  send(response, 400, { error: alias });
}

async function accountRequest(request: IncomingMessage, response: ServerResponse, store: LeaderboardStore, options: ApiOptions) {
  const sessionPath = request.url === '/leaderboard/account/session';
  const profilePath = request.url === '/leaderboard/account/profile';
  const attempt = /^\/leaderboard\/account\/attempts\/([a-f0-9-]{36})$/.exec(request.url ?? '');
  if (!options.verifySession || (!sessionPath && !profilePath && !attempt)) {
    return send(response, 404, { error: 'notFound' });
  }
  if (!allowOrigin(request, response, options)) return;

  const methods = sessionPath ? ['POST', 'DELETE'] : profilePath ? ['GET', 'PATCH'] : ['GET'];
  if (request.method === 'OPTIONS') {
    const method = request.headers['access-control-request-method'];
    const headers = request.headers['access-control-request-headers']?.toLowerCase().split(',').map(name => name.trim());
    if (!request.headers.origin || !method || !methods.includes(method)
      || headers?.some(name => name !== 'authorization' && !(method === 'PATCH' && name === 'content-type'))) {
      return send(response, 403, { error: 'preflightDenied' });
    }
    response.writeHead(204, { 'Access-Control-Allow-Methods': methods.join(', '),
      'Access-Control-Allow-Headers': method === 'PATCH' ? 'Authorization, Content-Type' : 'Authorization',
      'Cache-Control': 'no-store', Vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers' });
    return response.end();
  }
  if (!request.method || !methods.includes(request.method)) {
    response.setHeader('Allow', [...methods, 'OPTIONS'].join(', '));
    return send(response, 405, { error: 'methodNotAllowed' });
  }

  const token = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/i.exec(request.headers.authorization ?? '')?.[1];
  if (!token) return unauthorized(response);
  const alias = request.method === 'PATCH' ? await aliasBody(request, response) : undefined;
  if (request.method === 'PATCH' && !alias) return;
  const session = await options.verifySession(token);
  if (!session) return unauthorized(response);
  if (sessionPath && request.method === 'DELETE') {
    store.revokeSession(session);
    response.writeHead(204, { 'Cache-Control': 'no-store' });
    return response.end();
  }
  if (store.isSessionRevoked(session)) return unauthorized(response);

  if (sessionPath) store.ensurePlayer(session.issuer, session.subject);
  const profile = store.getPlayer(session.issuer, session.subject);
  if (!profile) return send(response, 404, { error: 'notFound' });
  if (attempt) {
    const owned = store.getAttempt(profile.id, attempt[1]);
    return owned ? send(response, 200, owned) : send(response, 404, { error: 'notFound' });
  }
  if (alias) {
    const updated = store.setAlias(profile.id, alias.alias, alias.key);
    return updated ? send(response, 200, updated) : send(response, 409, { error: 'aliasTaken' });
  }
  return send(response, 200, profile);
}

function stagingAccess(request: IncomingMessage, token: string | undefined): boolean {
  if (!token || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '')) return false;
  const received = Buffer.from(request.headers.authorization ?? '');
  const expected = Buffer.from('Bearer ' + token);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function stageFixtures(store: LeaderboardStore) {
  const issuer = 'https://leaderboard-fixtures.invalid';
  const first = store.ensurePlayer(issuer, 'first');
  const second = store.ensurePlayer(issuer, 'second');
  const attempts = [
    store.startAttempt(first, 'staging-one'),
    store.startAttempt(first, 'staging-two'),
    store.startAttempt(second, 'staging-one'),
  ];
  return attempts.every(attempt => attempt !== undefined) ? attempts : undefined;
}

export function createLeaderboardApi(store: LeaderboardStore, options: ApiOptions) {
  return createServer(async (request, response) => {
    const { method, url } = request;
    try {
      if (url === '/leaderboard/healthz') {
        if (!allowOrigin(request, response, options)) return;
        const origin = request.headers.origin;
        if (method === 'OPTIONS') {
          const headers = request.headers['access-control-request-headers'];
          if (!origin || request.headers['access-control-request-method'] !== 'GET' || headers) {
            return send(response, 403, { error: 'preflightDenied' });
          }
          response.writeHead(204, { 'Access-Control-Allow-Methods': 'GET', 'Cache-Control': 'no-store' });
          return response.end();
        }
        if (method !== 'GET') {
          response.setHeader('Allow', 'GET, OPTIONS');
          return send(response, 405, { error: 'methodNotAllowed' });
        }
        return send(response, 200, { status: 'ok' });
      }
      if (url?.startsWith('/leaderboard/account/')) {
        return await accountRequest(request, response, store, options);
      }
      if (url?.startsWith('/internal/staging/') && stagingAccess(request, options.stagingToken)) {
        if (method === 'POST' && url === '/internal/staging/fixtures') {
          const attempts = stageFixtures(store);
          return attempts ? send(response, 200, { attempts }) : send(response, 409, { error: 'noOpenRuleset' });
        }
        if (method === 'GET' && url === '/internal/staging/counts') {
          return send(response, 200, store.counts());
        }
        const match = /^\/internal\/staging\/players\/([a-f0-9-]{36})\/attempts\/([a-f0-9-]{36})$/.exec(url);
        if (method === 'GET' && match) {
          const attempt = store.getAttempt(match[1], match[2]);
          if (attempt) return send(response, 200, attempt);
        }
      }
      return send(response, 404, { error: 'notFound' });
    } catch (error) {
      if (error instanceof IdentityProviderUnavailable) {
        return send(response, 503, { error: 'identityProviderUnavailable' });
      }
      console.error('Leaderboard request failed', error);
      send(response, 500, { error: 'internalError' });
    }
  });
}
