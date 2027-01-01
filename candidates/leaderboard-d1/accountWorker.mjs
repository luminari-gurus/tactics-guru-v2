// Opt-in local composition. The verifier comes from trusted construction only.
import { IdentityProviderUnavailable } from '../../src/server/leaderboard/session.ts';
import { resolveProfile, revoke, validSession } from './identity.mjs';
import { resolveStart } from './admission.mjs';
import { isRankedDungeonAdmission, matchesIssuedDungeon, rankedInputLimits } from '../../src/domain/rankedDungeonAdmission.ts';
import { prepareRankedDungeonReplay, rankedDungeonReplayLimits } from '../../src/domain/rankedDungeonReplay.ts';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions.ts';
import { submit } from './processing.mjs';
import { getAttempt, receipt, validStartKey } from './issuance.mjs';
import { deleteProfile, retireAttempt, revoked, setAlias } from './lifecycle.mjs';
import { inventory, isSpend } from './inventory.mjs';
import { ACCOUNT_INVENTORY_MAX_CODE_UNITS } from '../../src/domain/accountInventory.ts';
import { readRecords } from './personal.mjs';
import publicWorker from './worker.mjs';

const start = '/leaderboard/account/attempts';
const recover = start + '/recover';
const inventoryPath = '/leaderboard/account/inventory';
const routes = new Map([
  [inventoryPath, ['GET', 'POST']],
  [start, ['POST']],
  [recover, ['POST']],
  ['/leaderboard/account/session', ['POST', 'DELETE']],
  ['/leaderboard/account/profile', ['GET', 'PATCH', 'DELETE']],
  ['/leaderboard/account/records', ['GET']],
]);

async function textBody(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const bytes = new Uint8Array(limit);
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
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size));
  } catch { /* malformed UTF-8 */ }
}

async function stringBody(request, key) {
  const text = await textBody(request, 1024);
  if (text == null) return text;
  try {
    const body = JSON.parse(text);
    if (body && Object.hasOwn(body, key) && Object.keys(body).length === 1 && typeof body[key] === 'string') return body[key];
  } catch { /* malformed JSON */ }
}

function preparationError(replay, attempt, owner) {
  // The seven-board decoder runs in the queue, as in submitProductionFeatFinish.
  if (attempt.rulesetId === productionFeatBoard.id) {
    if (new TextEncoder().encode(replay).length > rankedInputLimits.bytes) return 'resourceLimit';
    return matchesIssuedDungeon(attempt, owner, productionFeatBoard) ? undefined : 'unsupportedVersion';
  }
  if (!isRankedDungeonAdmission(attempt, owner)) return 'unsupportedVersion';
  const prepared = prepareRankedDungeonReplay(replay, attempt, owner);
  return prepared.ok ? undefined : prepared.reason;
}

export function accountWorker(verifySession, admissions = 'closed', generate) {
  if (typeof verifySession !== 'function') return publicWorker;
  return accountRoutes(request => {
    const token = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
    return token ? verifySession(token) : undefined;
  }, 'Bearer', { admissions, generate });
}

// Trusted server composition only. Each transport verifies its own credentials.
export function accountRoutes(resolveSession, scheme, { admissions = 'closed', generate, logoutJob } = {}) {
  return { async fetch(request, env) {
    const url = new URL(request.url);
    const attempt = /^\/leaderboard\/account\/attempts\/([a-f0-9-]{36})(\/finish)?$/.exec(url.pathname);
    const runId = attempt?.[1], finish = attempt?.[2];
    const methods = finish ? ['GET', 'POST'] : runId ? ['GET', 'PATCH'] : routes.get(url.pathname);
    if (!methods || request.url.includes('?')) return publicWorker.fetch(request, env);
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
    const send = (status, body) => status === 204 ? new Response(null, { status, headers })
      : Response.json(body, { status, headers });
    const fail = (status, error) => send(status, { error });
    const unauthorized = () => {
      headers.set('WWW-Authenticate', scheme);
      return fail(401, 'authenticationRequired');
    };
    const origin = request.headers.get('Origin');
    if (origin !== null) {
      if (!Array.isArray(env.ORIGINS) || !env.ORIGINS.includes(origin)) return fail(403, 'originDenied');
      headers.set('Access-Control-Allow-Origin', origin);
    }
    const { method } = request;
    const starting = url.pathname === start || url.pathname === recover;
    if (method === 'OPTIONS') {
      const wanted = request.headers.get('Access-Control-Request-Method');
      const json = starting || (url.pathname === inventoryPath && wanted === 'POST') || (finish && wanted === 'POST') || wanted === 'PATCH';
      const allowed = scheme === 'Bearer' ? ['Authorization'] : [];
      if (json) allowed.push('Content-Type');
      const names = request.headers.get('Access-Control-Request-Headers')?.toLowerCase().split(',').map(s => s.trim());
      if (!origin || !methods.includes(wanted) ||
          names?.some(name => !allowed.some(header => header.toLowerCase() === name))) {
        return fail(403, 'preflightDenied');
      }
      headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
      headers.set('Access-Control-Allow-Methods', methods.join(', '));
      if (allowed.length) headers.set('Access-Control-Allow-Headers', allowed.join(', '));
      return send(204);
    }
    if (!methods.includes(method)) {
      headers.set('Allow', [...methods, 'OPTIONS'].join(', '));
      return fail(405, 'methodNotAllowed');
    }
    try {
      const session = await resolveSession(request);
      if (!validSession(session)) return unauthorized();
      const db = env.DB;
      const sessionPath = url.pathname.endsWith('/session');
      if (sessionPath && method === 'DELETE') {
        await revoke(db, session, logoutJob?.(db, session));
        return send(204);
      }
      const profile = await resolveProfile(db, session, sessionPath);
      if (profile === 'revoked') return unauthorized();
      if (profile === 'deleted') {
        if (method !== 'DELETE') return fail(410, 'accountDeleted');
        if (logoutJob) await logoutJob(db, session).run();
        return send(204);
      }
      if (profile === 'missing') return fail(404, 'notFound');
      const owner = { trustedPlayerId: profile.id };
      if (url.pathname === inventoryPath) {
        let command;
        if (method === 'POST') {
          if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
            return fail(415, 'jsonRequired');
          const text = await textBody(request, ACCOUNT_INVENTORY_MAX_CODE_UNITS * 3 + 1024);
          if (text === null) return fail(413, 'bodyTooLarge');
          try { command = JSON.parse(text); } catch { return fail(400, 'invalidBody'); }
          if (!validSession(session) || await db.prepare(revoked).bind(session.issuer, session.sessionId).first())
            return unauthorized();
          if (!isSpend(command, profile.id)) return fail(400, 'invalidInventoryCommand');
        }
        const result = await inventory(db, owner, session, command);
        if (result.ok) return send(200, { owner: profile.id, ...result });
        if (result.reason === 'denied') return unauthorized();
        return fail(result.reason === 'conflict' ? 409 : result.reason === 'invalid' ? 422 : 503,
          'inventory-' + result.reason);
      }
      if (url.pathname.endsWith('/records')) {
        const records = await readRecords(db, owner);
        return records ? send(200, records) : fail(410, 'accountDeleted');
      }
      if (method === 'DELETE') {
        const deletion = await deleteProfile(db, owner, Date.now(), session, logoutJob?.(db, session, profile.id));
        return deletion ? send(204) : unauthorized();
      }
      // Resolve ownership before reading retirement or finish bodies, even after finishBy.
      const owned = runId && await getAttempt(db, owner, runId);
      if (runId && !owned) return fail(404, 'notFound');
      if (owned && method === 'GET') {
        const result = finish ? await receipt(db, owner, runId) : owned;
        return result ? send(200, result) : fail(404, 'notFound');
      }
      if (starting || finish || method === 'PATCH') {
        if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return fail(415, 'jsonRequired');
        }
        if (finish) {
          const replay = await textBody(request, rankedDungeonReplayLimits.bytes);
          if (replay === null) return fail(413, 'bodyTooLarge');
          if (replay === undefined) return fail(400, 'invalidBody');
          if (!validSession(session)) return unauthorized();
          const invalid = preparationError(replay, owned, profile.id);
          const { receipt: result } = await submit(db, owner, runId, replay, invalid,
            body => env.FINISH_QUEUE.send(body, { contentType: 'text' }), Date.now(), session);
          if (result.error) {
            if (result.error === 'notFound' && await db.prepare(revoked).bind(session.issuer, session.sessionId).first()) {
              return unauthorized();
            }
            const status = { notFound: 404, queueFull: 429, attemptClosed: 409, submissionConflict: 409, finishWindowClosed: 409 };
            return fail(status[result.error] ?? 422, result.error);
          }
          headers.set('Location', url.pathname);
          return send(result.status === 'pending' ? 202 : 200, result);
        }
        const value = await stringBody(request, starting ? 'startKey' : owned ? 'status' : 'alias');
        if (value === null) return fail(413, 'bodyTooLarge');
        if (value === undefined) return fail(400, 'invalidBody');
        if (starting && !validStartKey(value)) return fail(400, 'invalidStartKey');
        if (owned && value !== 'abandoned' && value !== 'replaced') return fail(400, 'invalidStatus');
        if (!validSession(session)) return unauthorized();
        if (owned) {
          const retired = await retireAttempt(db, owner, runId, value, session);
          // Only status can change on the immutable issued attempt.
          if (retired) return send(200, { ...owned, status: retired.status });
          if (await db.prepare(revoked).bind(session.issuer, session.sessionId).first()) return unauthorized();
          return fail(409, 'attemptClosed');
        }
        if (starting) {
          const result = await resolveStart(db, owner, value, { admissions, generate, recover: url.pathname === recover, session });
          if (await db.prepare(revoked).bind(session.issuer, session.sessionId).first()) return unauthorized();
          if (!result.error) return send(200, result);
          const status = { accountDeleted: 410, notFound: 404, rankedStartNotFound: 404, invalidStartKey: 400 };
          return fail(status[result.error] ?? 409, result.error);
        }
        const updated = await setAlias(db, owner, value, Date.now(), session);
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
