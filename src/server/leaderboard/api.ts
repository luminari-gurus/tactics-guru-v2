import { ACCOUNT_INVENTORY_MAX_CODE_UNITS } from '../../domain/accountInventory';
import { isMaterialId } from '../../content/craftingMaterials';
import type { MaterialAmount } from '../../domain/accountInventory';
import { productionFeatBoard } from '../../domain/rankedDungeonVersions';
import { submitProductionFeatFinish } from './productionFeatFinish';
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isRankedDungeonAdmission, rankedIdPattern } from '../../domain/rankedDungeonAdmission';
import { rankedFinishRejections } from '../../domain/rankedDungeonFinish';
import { prepareRankedDungeonReplay, rankedDungeonReplayLimits } from '../../domain/rankedDungeonReplay';
import { hasShape, isDenseArray } from '../../domain/validation';
import { rankedDungeonCheckpointLimits } from '../rankedDungeonVerification';
import type { FinishOutput } from './finishJobs';
import { normalizeAlias } from './alias';
import { IdentityProviderUnavailable, type VerifySession } from './session';
import type { LeaderboardStore } from './store';

interface ApiOptions {
  readonly origins: ReadonlySet<string>;
  readonly stagingToken?: string;
  readonly workerToken?: string;
  readonly verifySession?: VerifySession;
  readonly publicReads?: boolean;
  readonly admissions?: 'closed' | 'open' | ReadonlySet<string>;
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

async function jsonText(request: IncomingMessage, response: ServerResponse, limit: number): Promise<string | undefined> {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    send(response, 415, { error: 'jsonRequired' });
    return undefined;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      send(response, 413, { error: 'bodyTooLarge' });
      return undefined;
    }
    chunks.push(chunk);
  }
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)); }
  catch { send(response, 400, { error: 'invalidBody' }); }
}

async function jsonObject(request: IncomingMessage, response: ServerResponse, limit: number): Promise<unknown> {
  const text = await jsonText(request, response, limit);
  if (text === undefined) return;
  try { return JSON.parse(text) as unknown; }
  catch {
    send(response, 400, { error: 'invalidBody' });
  }
}

async function jsonBody(request: IncomingMessage, response: ServerResponse, key: string): Promise<string | undefined> {
  const body = await jsonObject(request, response, 1024);
  if (body === undefined) return;
  if (!body || typeof body !== 'object' || !Object.hasOwn(body, key) || Object.keys(body).length !== 1
    || typeof (body as Record<string, unknown>)[key] !== 'string') {
    send(response, 400, { error: 'invalidBody' });
    return undefined;
  }
  return (body as Record<string, string>)[key];
}

async function accountRequest(request: IncomingMessage, response: ServerResponse, store: LeaderboardStore, options: ApiOptions) {
  const sessionPath = request.url === '/leaderboard/account/session';
  const profilePath = request.url === '/leaderboard/account/profile';
  const inventory = request.url === '/leaderboard/account/inventory';
  const recordsPath = request.url === '/leaderboard/account/records';
  const startPath = request.url === '/leaderboard/account/attempts';
  const recoverStart = request.url === '/leaderboard/account/attempts/recover';
  const shop = store.shops && /^\/leaderboard\/account\/attempts\/([a-f0-9-]{36})\/shop$/.exec(request.url ?? '');
  const finish = /^\/leaderboard\/account\/attempts\/([a-f0-9-]{36})\/finish$/.exec(request.url ?? '');
  const attempt = /^\/leaderboard\/account\/attempts\/([a-f0-9-]{36})$/.exec(request.url ?? '');
  if (!options.verifySession || (!sessionPath && !profilePath && !inventory && !recordsPath && !startPath && !recoverStart && !attempt && !finish && !shop)) {
    return send(response, 404, { error: 'notFound' });
  }
  if (!allowOrigin(request, response, options)) return;

  const methods = sessionPath ? ['POST', 'DELETE'] : (startPath || recoverStart) ? ['POST'] : (finish || shop || inventory) ? ['GET', 'POST']
    : recordsPath ? ['GET'] : profilePath ? ['GET', 'PATCH', 'DELETE'] : ['GET', 'PATCH'];
  const failAdmission = (status: number, error: string) => {
    if (startPath) store.pilot.admission(error);
    send(response, status, { error });
  };
  const authRequired = () => {
    if (startPath) store.pilot.admission('authenticationRequired');
    unauthorized(response);
  };
  if (request.method === 'OPTIONS') {
    const method = request.headers['access-control-request-method'];
    const headers = request.headers['access-control-request-headers']?.toLowerCase().split(',').map(name => name.trim());
    const json = startPath || recoverStart || ((finish || shop || inventory) && method === 'POST') || method === 'PATCH';
    if (!request.headers.origin || !method || !methods.includes(method)
      || headers?.some(name => name !== 'authorization' && !(json && name === 'content-type'))) {
      return send(response, 403, { error: 'preflightDenied' });
    }
    response.writeHead(204, { 'Access-Control-Allow-Methods': methods.join(', '),
      'Access-Control-Allow-Headers': json ? 'Authorization, Content-Type' : 'Authorization',
      'Cache-Control': 'no-store', Vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers' });
    return response.end();
  }
  if (!request.method || !methods.includes(request.method)) {
    response.setHeader('Allow', [...methods, 'OPTIONS'].join(', '));
    return send(response, 405, { error: 'methodNotAllowed' });
  }

  const token = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/i.exec(request.headers.authorization ?? '')?.[1];
  if (!token) return authRequired();
  const session = await options.verifySession(token);
  if (!session) return authRequired();
  if (sessionPath && request.method === 'DELETE') {
    if (store.revokeSession(session)) {
      const { issuer, sessionId } = session;
      console.info(JSON.stringify({ event: 'leaderboardSessionRevoked', issuer, sessionId }));
    }
    response.writeHead(204, { 'Cache-Control': 'no-store' });
    return response.end();
  }
  if (store.isSessionRevoked(session)) return authRequired();
  if (store.isPlayerDeleted(session.issuer, session.subject)) {
    if (startPath) store.pilot.admission('accountDeleted');
    if (profilePath && request.method === 'DELETE') {
      response.writeHead(204, { 'Cache-Control': 'no-store' });
      return response.end();
    }
    return send(response, 410, { error: 'accountDeleted' });
  }

  if (sessionPath) store.ensurePlayer(session.issuer, session.subject);
  const profile = store.getPlayer(session.issuer, session.subject);
  if (!profile) {
    if (startPath) store.pilot.admission('notFound');
    return send(response, 404, { error: 'notFound' });
  }
  if (inventory) {
    const reply = (result: ReturnType<typeof store.inventories.read>) => {
      if (result.ok) return send(response, 200, { owner: profile.id, ...result });
      if (result.reason === 'denied') return authRequired();
      return send(response, result.reason === 'conflict' ? 409 : result.reason === 'invalid' ? 422 : 503,
        { error: 'inventory-' + result.reason });
    };
    if (request.method === 'GET') return reply(store.inventories.read(profile.id, session));
    const input = await jsonObject(request, response, ACCOUNT_INVENTORY_MAX_CODE_UNITS * 3 + 1024);
    if (input === undefined) return;
    if (store.isSessionRevoked(session) || session.expiresAt <= Date.now()) return authRequired();
    // The owner field is only a precondition. The authenticated identity chooses the row.
    if (hasShape(input, ['type', 'owner', 'id', 'snapshot']) && input.type === 'merge' &&
        input.owner === profile.id && typeof input.id === 'string' && typeof input.snapshot === 'string')
      return reply(store.inventories.merge(profile.id, session, input.id, input.snapshot));
    if (hasShape(input, ['type', 'owner', 'transfers']) && input.type === 'resume' && input.owner === profile.id &&
        isDenseArray(input.transfers, 32) && input.transfers.every(t => hasShape(t, ['id','snapshot']) &&
          typeof t.id === 'string' && typeof t.snapshot === 'string'))
      return reply(store.inventories.importGuest(profile.id, session, input.transfers as { id: string; snapshot: string }[]));
    if (hasShape(input, ['type', 'owner', 'id', 'expected', 'costs']) && input.type === 'spend' &&
        input.owner === profile.id && typeof input.id === 'string' && typeof input.expected === 'string' &&
        /^sha256:[a-f0-9]{64}$/.test(input.expected) && isDenseArray(input.costs, 256) && input.costs.every(cost =>
          hasShape(cost, ['materialId','quantity']) && isMaterialId(cost.materialId) &&
          typeof cost.quantity === 'number' && Number.isSafeInteger(cost.quantity) && cost.quantity > 0 && cost.quantity <= 99))
      return reply(store.inventories.spend(profile.id, session, input.id, input.expected, input.costs as MaterialAmount[]));
    return send(response, 400, { error: 'invalidInventoryCommand' });
  }
  if (recordsPath) return send(response, 200, store.standings.personal(profile.id));
  if (profilePath && request.method === 'DELETE') {
    const deletion = store.deletePlayer(profile.id);
    if (deletion) console.info(JSON.stringify({ event: 'leaderboardProfileDeleted', playerId: profile.id, ...deletion }));
    response.writeHead(204, { 'Cache-Control': 'no-store' });
    return response.end();
  }
  if (startPath || recoverStart) {
    const startKey = await jsonBody(request, response, 'startKey');
    if (startKey === undefined) {
      if (startPath) store.pilot.admission('invalidBody');
      return;
    }
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(startKey)) return failAdmission(400, 'invalidStartKey');
    if (store.isSessionRevoked(session) || session.expiresAt <= Date.now()) return authRequired();
    if (recoverStart) {
      const issued = store.getAttemptByStartKey(profile.id, startKey);
      if (!issued) return send(response, 404, { error: 'rankedStartNotFound' });
      if (issued.status === 'open' && Date.now() >= issued.ruleset.finishBy) return send(response, 409, { error: 'attemptExpired' });
      return send(response, 200, issued);
    }
    if (!store.getPlayer(session.issuer, session.subject)?.alias) return failAdmission(409, 'aliasRequired');
    const admissions = options.admissions ?? 'closed';
    const admit = admissions === 'open' || (admissions !== 'closed' && admissions.has(profile.id));
    const issued = store.startAttempt(profile.id, startKey, Date.now, admit);
    if (!issued) return failAdmission(409, admit ? 'noOpenRuleset' : 'admissionsClosed');
    if (issued.status === 'open' && Date.now() >= issued.ruleset.finishBy) return failAdmission(409, 'attemptExpired');
    store.pilot.admission('issuedOrReplayed');
    return send(response, 200, issued);
  }
  if (shop && store.shops) {
    const ledger = store.shops.forSession(session, shop[1]);
    if (ledger.busy) return send(response, 503, { error: 'unavailable' });
    const history = ledger.recover();
    if (!history || history.admission.playerId !== profile.id) return send(response, 404, { error: 'notFound' });
    if (request.method === 'GET') return send(response, 200, history);
    const text = await jsonText(request, response, rankedDungeonReplayLimits.bytes);
    if (text === undefined || response.destroyed) return;
    if (store.isSessionRevoked(session) || session.expiresAt <= Date.now()) return unauthorized(response);
    const result = await ledger.exchange(text);
    return result.ok ? send(response, 200, result) : send(response, result.reason === 'changed' ? 409 : result.reason === 'unavailable' ? 503 : 422, { error: result.reason });
  }
  if (finish) {
    const runId = finish[1];
    const owned = store.getAttempt(profile.id, runId);
    if (!owned) return send(response, 404, { error: 'notFound' });
    if (request.method === 'GET') {
      const receipt = store.finishes.receipt(profile.id, runId);
      return receipt ? send(response, 200, receipt) : send(response, 404, { error: 'notFound' });
    }
    const replay = await jsonText(request, response, rankedDungeonReplayLimits.bytes);
    if (replay === undefined) return;
    if (store.isSessionRevoked(session) || session.expiresAt <= Date.now()) return unauthorized(response);
    const prepared = isRankedDungeonAdmission(owned, profile.id)
      ? prepareRankedDungeonReplay(replay, owned, profile.id) : { ok: false, reason: 'unsupportedVersion' } as const;
    const receipt = owned.rulesetId === productionFeatBoard.id
      ? submitProductionFeatFinish(store, profile.id, runId, replay, Date.now())
      : store.finishes.enqueue(profile.id, runId, replay, prepared.ok ? undefined : prepared.reason, Date.now(),
        () => store.shops?.forSession(session, runId).acceptsFinish(replay) ?? false);
    if ('error' in receipt) {
      const { error } = receipt;
      store.pilot.submissionFailure(error);
      const status = error === 'notFound' ? 404 : error === 'queueFull' ? 429
        : ['attemptClosed', 'submissionConflict', 'finishWindowClosed'].includes(error) ? 409 : 422;
      return send(response, status, receipt);
    }
    response.setHeader('Location', request.url!);
    return send(response, receipt.status === 'pending' ? 202 : 200, receipt);
  }
  if (attempt) {
    const owned = store.getAttempt(profile.id, attempt[1]);
    if (!owned) return send(response, 404, { error: 'notFound' });
    if (request.method === 'GET') return send(response, 200, owned);
    const status = await jsonBody(request, response, 'status');
    if (status === undefined) return;
    if (status !== 'abandoned' && status !== 'replaced') return send(response, 400, { error: 'invalidStatus' });
    if (store.isSessionRevoked(session)) return unauthorized(response);
    const retired = store.retireAttempt(profile.id, owned.runId, status);
    return retired ? send(response, 200, retired) : send(response, 409, { error: 'attemptClosed' });
  }
  if (request.method === 'PATCH') {
    const value = await jsonBody(request, response, 'alias');
    if (value === undefined) return;
    const alias = normalizeAlias(value);
    if (typeof alias === 'string') return send(response, 400, { error: alias });
    if (store.isSessionRevoked(session)) return unauthorized(response);
    const updated = store.setAlias(profile.id, alias.alias, alias.key);
    return updated ? send(response, 200, updated) : send(response, 409, { error: 'aliasTaken' });
  }
  return send(response, 200, profile);
}

function bearerMatches(request: IncomingMessage, token: string | undefined): boolean {
  if (!token) return false;
  const received = Buffer.from(request.headers.authorization ?? '');
  const expected = Buffer.from('Bearer ' + token);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function workerOutput(data: unknown): FinishOutput | undefined {
  if (hasShape(data, ['status', 'checkpoint']) && data.status === 'pending' && typeof data.checkpoint === 'string'
    && data.checkpoint.length <= rankedDungeonCheckpointLimits.bytes && /^[\w-]+\.[\w-]{43}$/.test(data.checkpoint)) {
    return { status: 'pending', checkpoint: data.checkpoint };
  }
  if (hasShape(data, ['status', 'reason']) && data.status === 'rejected') {
    const reason = rankedFinishRejections.find(reason => reason === data.reason);
    if (reason) return { status: 'rejected', reason };
  }
  if (hasShape(data, ['status', 'score', 'stateHash']) && data.status === 'verified'
    && typeof data.stateHash === 'string' && /^sha256:[a-f0-9]{64}$/.test(data.stateHash)
    && hasShape(data.score, ['floorsCleared', 'battlesWon'])) {
    const { floorsCleared, battlesWon } = data.score;
    const floors = rankedDungeonReplayLimits.floors;
    if (typeof floorsCleared === 'number' && Number.isSafeInteger(floorsCleared) && floorsCleared >= 0 && floorsCleared <= floors
      && typeof battlesWon === 'number' && Number.isSafeInteger(battlesWon) && battlesWon >= 0) {
      return { status: 'verified', score: { floorsCleared, battlesWon }, stateHash: data.stateHash };
    }
  }
}

async function workerRequest(request: IncomingMessage, response: ServerResponse, store: LeaderboardStore) {
  if (request.method === 'POST' && request.url === '/internal/replay/claim') {
    const lease = store.finishes.claimForWorker();
    if (lease) return send(response, 200, lease);
    response.writeHead(204, { 'Cache-Control': 'no-store' });
    return response.end();
  }
  if (request.method === 'POST' && request.url === '/internal/replay/complete') {
    const body = await jsonObject(request, response, rankedDungeonCheckpointLimits.bytes + 1024);
    if (body === undefined) return;
    if (hasShape(body, ['lease', 'output']) && hasShape(body.lease, ['runId', 'leaseId', 'revision'])) {
      const { runId, leaseId, revision } = body.lease;
      const output = workerOutput(body.output);
      if (output && typeof runId === 'string' && rankedIdPattern.test(runId) && typeof leaseId === 'string'
        && rankedIdPattern.test(leaseId) && typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0) {
        const result = store.finishes.complete({ runId, leaseId, revision }, output);
        if (result === 'invalidScore') return send(response, 400, { error: 'invalidBody' });
        return result ? send(response, 200, { status: 'committed' }) : send(response, 409, { error: 'staleLease' });
      }
    }
    return send(response, 400, { error: 'invalidBody' });
  }
  return send(response, 404, { error: 'notFound' });
}

function stageFixtures(store: LeaderboardStore) {
  const issuer = 'https://leaderboard-fixtures.invalid';
  const first = store.ensurePlayer(issuer, 'first');
  const second = store.ensurePlayer(issuer, 'second');
  if (!first || !second) return;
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
      if (url === '/leaderboard/standings' || url?.startsWith('/leaderboard/standings?')) {
        if (!allowOrigin(request, response, options)) return;
        if (method !== 'GET') {
          response.setHeader('Allow', 'GET');
          return send(response, 405, { error: 'methodNotAllowed' });
        }
        if (!options.publicReads) return send(response, 503, { error: 'publicLeaderboardClosed' });
        const start = performance.now();
        try {
          const requested = new URLSearchParams(url.slice('/leaderboard/standings'.length)).getAll('ruleset');
          if (requested.length > 1 || requested[0] === '') return send(response, 400, { error: 'invalidRuleset' });
          const board = store.standings.publicBoard(Date.now(), requested[0]);
          if (requested.length && !board.ruleset) return send(response, 404, { error: 'rulesetNotFound' });
          return send(response, 200, board);
        } finally { store.pilot.boardRead.observe(performance.now() - start); }
      }
      if (url?.startsWith('/leaderboard/account/')) {
        return await accountRequest(request, response, store, options);
      }
      if (url?.startsWith('/internal/replay/') && request.headers.origin === undefined && bearerMatches(request, options.workerToken)) {
        return await workerRequest(request, response, store);
      }
      if (url?.startsWith('/internal/staging/') && bearerMatches(request, options.stagingToken)
        && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '')) {
        if (method === 'POST' && url === '/internal/staging/fixtures') {
          const attempts = stageFixtures(store);
          return attempts ? send(response, 200, { attempts }) : send(response, 409, { error: 'noOpenRuleset' });
        }
        if (method === 'GET' && url === '/internal/staging/pilot') {
          return send(response, 200, store.pilot.snapshot());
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
      if (url === '/leaderboard/account/attempts' && method === 'POST') {
        store.pilot.admission(error instanceof IdentityProviderUnavailable ? 'identityProviderUnavailable' : 'internalError');
      }
      if (error instanceof IdentityProviderUnavailable) {
        return send(response, 503, { error: 'identityProviderUnavailable' });
      }
      console.error('Leaderboard request failed', error);
      send(response, 500, { error: 'internalError' });
    }
  });
}
