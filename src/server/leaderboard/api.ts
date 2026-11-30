import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { LeaderboardStore } from './store';

interface ApiOptions {
  readonly origins: ReadonlySet<string>;
  readonly stagingToken?: string;
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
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
  return createServer((request, response) => {
    const { method, url } = request;
    try {
      if (url === '/leaderboard/healthz') {
        response.setHeader('Vary', 'Origin');
        const origin = request.headers.origin;
        if (origin !== undefined && !options.origins.has(origin)) {
          return send(response, 403, { error: 'originDenied' });
        }
        if (origin) response.setHeader('Access-Control-Allow-Origin', origin);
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
      console.error('Leaderboard request failed', error);
      send(response, 500, { error: 'internalError' });
    }
  });
}
