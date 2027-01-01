import { encodeAccountInventory } from '../../src/domain/accountInventory.ts';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { chromium, devices, expect, webkit } from '@playwright/test';
import { createServer as createVite, preview } from 'vite';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions.ts';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';

const exec = promisify(execFile);
const base = '/account-fixture/';
const webOrigin = 'http://127.0.0.1:4175';
const home = webOrigin + base;
const key = 'sb_publishable_records_fixture';
const telemetryOrigin = 'https://us.i.posthog.com';
const captureEndpoint = telemetryOrigin + '/i/v0/e/';
// Production builds may report anonymous events. No account access request
// should reach the analytics host, even when analytics is enabled.
async function observeAnalytics(context, sub) {
  const unexpected = [];
  await context.route(telemetryOrigin + '/**', route => {
    if (!route.request().url().startsWith(captureEndpoint)) unexpected.push(route.request().url());
    return route.fulfill({ json: { status: 1 } });
  });
  sub.after(() => assert.deepEqual(unexpected, []));
}
const firstEmail = 'first@example.invalid';
const secondEmail = 'second@example.invalid';

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

async function provider(defer, directory) {
  const certFile = join(directory, 'provider.pem');
  const keyFile = join(directory, 'provider.key');
  await exec('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyFile, '-out', certFile]);
  const secret = randomBytes(32);
  const messages = new Map();
  const codes = new Map();
  const users = new Map();
  const sessions = new Map();
  const refreshTokens = new Map();
  const refreshParents = new Map();
  const refreshes = [];
  const flags = { rateLimited: false, userOffline: false, logoutOffline: false };

  function issue(response, email, sessionId = randomUUID(), parent) {
    if (!users.has(email)) users.set(email, randomUUID());
    const subject = users.get(email);
    const expiresIn = 3600;
    const claims = { iss: origin + '/auth/v1', sub: subject, exp: Math.floor(Date.now() / 1000) + expiresIn,
      aud: 'authenticated', role: 'authenticated', session_id: sessionId, jti: randomUUID() };
    const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
    const unsigned = `${encode({ alg: 'HS256' })}.${encode(claims)}`;
    const token = `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
    const refreshToken = randomUUID();
    sessions.set(token, { id: subject, email, email_confirmed_at: new Date().toISOString(), sessionId });
    const payload = { access_token: token, expires_in: expiresIn, refresh_token: refreshToken };
    refreshTokens.set(refreshToken, { email, sessionId, payload, parent });
    if (parent) refreshParents.set(parent, refreshToken);
    return json(response, 200, payload);
  }

  const server = createServer({ cert: await readFile(certFile), key: await readFile(keyFile) }, async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', webOrigin);
    response.setHeader('Access-Control-Allow-Headers', 'apikey, authorization, content-type');
    response.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    if (request.method === 'OPTIONS') return response.writeHead(204).end();
    const url = new URL(request.url, origin);
    // The fixture records outgoing mail in memory. Visiting its link models the
    // provider confirming email and issuing a single-use authorization code.
    if (request.method === 'GET' && url.pathname === '/mail') {
      const mail = [...messages.values()].find(message => message.id === url.searchParams.get('id'));
      if (!mail) return json(response, 404, {});
      const callback = new URL(mail.redirect);
      if (mail.used || mail.expired) callback.hash = 'error=access_denied&error_code=otp_expired';
      else {
        mail.used = true;
        const code = randomUUID();
        codes.set(code, mail);
        callback.searchParams.set('code', code);
      }
      return response.writeHead(303, { Location: callback.href }).end();
    }
    if (request.headers.apikey !== key) return json(response, 401, {});
    if (request.method === 'POST' && url.pathname === '/auth/v1/otp') {
      if (flags.rateLimited) return json(response, 429, {});
      const body = JSON.parse(await fromStream(request));
      const redirect = url.searchParams.get('redirect_to');
      if (redirect !== home + '?account=verify' || body.create_user !== true || body.code_challenge_method !== 's256'
        || !/^[\w-]{43}$/.test(body.code_challenge)) return json(response, 400, {});
      messages.set(body.email, { id: randomUUID(), redirect, challenge: body.code_challenge, email: body.email });
      return json(response, 200, {});
    }
    if (request.method === 'POST' && url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'pkce') {
      const body = JSON.parse(await fromStream(request));
      const mail = codes.get(body.auth_code);
      const challenge = createHash('sha256').update(body.code_verifier).digest('base64url');
      if (!mail || challenge !== mail.challenge) return json(response, 400, {});
      codes.delete(body.auth_code);
      return issue(response, mail.email);
    }
    if (request.method === 'POST' && url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
      const { refresh_token: token } = JSON.parse(await fromStream(request));
      refreshes.push(token);
      await flags.refreshGate;
      const existing = refreshTokens.get(token);
      if (!existing) {
        // Supabase returns the active token if a navigation interrupted its previous delivery.
        const active = refreshTokens.get(refreshParents.get(token));
        return active ? json(response, 200, active.payload) : json(response, 400, { error_code: 'refresh_token_not_found' });
      }
      refreshTokens.delete(token);
      if (existing.parent) refreshParents.delete(existing.parent);
      return issue(response, existing.email, existing.sessionId, token);
    }
    const token = request.headers.authorization?.replace(/^Bearer /, '');
    if (request.method === 'GET' && url.pathname === '/auth/v1/user') {
      if (flags.userOffline) return json(response, 503, {});
      const user = sessions.get(token);
      return json(response, user ? 200 : 401, user ?? {});
    }
    if (request.method === 'POST' && url.pathname === '/auth/v1/logout' && url.searchParams.get('scope') === 'local') {
      if (flags.logoutOffline) return json(response, 503, {});
      const session = sessions.get(token);
      if (!session) return response.writeHead(401).end();
      for (const [access, user] of sessions) if (user.sessionId === session.sessionId) sessions.delete(access);
      for (const [refresh, user] of refreshTokens) if (user.sessionId === session.sessionId) {
        refreshTokens.delete(refresh);
        refreshParents.delete(user.parent);
      }
      return response.writeHead(204).end();
    }
    json(response, 404, {});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `https://127.0.0.1:${server.address().port}`;
  defer(() => new Promise(resolve => server.close(resolve)));
  return { origin, certFile, flags, messages, users, sessions, refreshTokens, refreshes,
    mailUrl: email => `${origin}/mail?id=${messages.get(email).id}` };
}

async function fromStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function startApi(defer, db, auth, tokenFile) {
  const child = spawn(process.execPath, ['dist-leaderboard/leaderboard.mjs', 'api'], {
    env: { ...process.env, LEADERBOARD_MODE: 'production', LEADERBOARD_DB_PATH: db, LEADERBOARD_PORT: '0',
      LEADERBOARD_HOST: '127.0.0.1', LEADERBOARD_ALLOWED_ORIGINS: webOrigin, LEADERBOARD_SUPABASE_URL: auth.origin,
      LEADERBOARD_WORKER_TOKEN_FILE: tokenFile, LEADERBOARD_PUBLIC_READS: 'on', LEADERBOARD_ADMISSIONS: 'open',
      LEADERBOARD_SUPABASE_PUBLISHABLE_KEY: key, NODE_EXTRA_CA_CERTS: auth.certFile },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  defer(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    assert.deepEqual(await exited, process.platform === 'win32' ? [null, 'SIGTERM'] : [0, null]);
  });
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    const port = /listening on port (\d+)/.exec(chunk.toString())?.[1];
    if (port) {
      child.stdout.resume();
      return `http://127.0.0.1:${port}`;
    }
  }
  throw new Error('Leaderboard API exited during startup');
}

const account = page => page.getByRole('region', { name: 'Leaderboard account' });
const recordsPanel = page => page.getByRole('tabpanel', { name: 'Global' });
const activateButton = (button, touch, options) => touch ? button.tap(options) : button.click(options);

async function openGlobal(page, touch) {
  await activateButton(page.getByRole('tab', { name: 'Global', exact: true }), touch);
  await expect(recordsPanel(page)).toBeVisible();
}

async function openRecords(page, touch) {
  const button = page.getByRole('button', { name: 'Hall of Records', exact: true });
  if (touch) await button.tap(); else await button.click();
}

async function showSettings(page, touch) {
  await activateButton(page.getByRole('button', { name: 'Close', exact: true }), touch);
  await activateButton(page.getByRole('button', { name: 'Settings', exact: true }), touch);
}
async function showRecordsFromSettings(page, touch) {
  await activateButton(page.getByRole('button', { name: 'Close', exact: true }), touch);
  await openRecords(page, touch);
  await openGlobal(page, touch);
}

async function startNewDungeon(page, touch = false) {
  const hasSave = await page.getByRole('button', { name: 'Continue', exact: true }).isEnabled();
  await activateButton(page.getByRole('button', { name: 'New Game', exact: true }), touch);
  if (hasSave) await activateButton(page.getByRole('button', { name: 'Start new dungeon', exact: true }), touch);
}

async function cancelPendingAliasStart(page, api, alias) {
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.locator('#dungeon-map')).toBeVisible();
  const snapshot = page.locator('#game');
  const previousId = JSON.parse(await snapshot.getAttribute('data-dungeon-snapshot')).id;
  await page.getByRole('button', { name: 'Start new dungeon', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start new dungeon', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose a public alias' });
  const profileUrl = api + '/leaderboard/account/profile';

  // Wait until the browser has processed the response before checking for a resumed start.
  await page.evaluate(({ profileUrl, alias }) => {
    const readJson = Response.prototype.json;
    Response.prototype.json = async function () {
      const body = await readJson.call(this);
      if (this.url === profileUrl && body.alias === alias) {
        setTimeout(() => { document.documentElement.dataset.aliasResponseHandled = ''; }, 0);
      }
      return body;
    };
  }, { profileUrl, alias });

  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  await page.route(profileUrl, async route => {
    await delayed;
    await route.continue();
  }, { times: 1 });
  const pendingAlias = page.waitForRequest(request => request.url() === profileUrl && request.method() === 'PATCH');
  const attempts = [];
  const recordAttempt = request => {
    if (request.url() === api + '/leaderboard/account/attempts' && request.method() === 'POST') attempts.push(request);
  };
  page.on('request', recordAttempt);
  try {
    await dialog.getByLabel('Public alias').fill(alias);
    await dialog.getByRole('button', { name: 'Save alias and start' }).click();
    await pendingAlias;
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    release();
    await expect(page.locator('html[data-alias-response-handled]')).toHaveCount(1);
    await expect(page.locator('#battle-dialog')).toBeHidden();
    await expect(page.locator('#dungeon-map')).toBeVisible();
    assert.equal(JSON.parse(await snapshot.getAttribute('data-dungeon-snapshot')).id, previousId);
    assert.equal(attempts.length, 0);
  } finally {
    release();
    page.off('request', recordAttempt);
  }
}

async function send(page, email, touch) {
  const panel = account(page);
  await panel.getByLabel('Email address').fill(email);
  const button = panel.getByRole('button', { name: /^(?:Send sign-in link|Resend sign-in link|Send a new link)$/ });
  if (touch) await button.tap(); else await panel.getByLabel('Email address').press('Enter');
}

function profileRequest(page) {
  return page.waitForResponse(response => response.url().endsWith('/leaderboard/account/session')
    && response.request().method() === 'POST');
}

async function verifyRankedJourney(page, api, owner, authorization) {
  const scripts = await createVite({ configFile: false, publicDir: false, server: { middlewareMode: true, ws: false } });
  const { dungeonSnapshot, walkDungeon, settledDungeonSnapshot } = await scripts.ssrLoadModule('/tests/helpers/dungeonTraversal.ts');
  const { playUndo, endTurn } = await scripts.ssrLoadModule('/tests/helpers/battlePolicy.ts');
  const { dungeonBattle, DUNGEON_VICTORY_RECOVERY } = await scripts.ssrLoadModule('/src/domain/dungeon.ts');
  const { verifyRankedDungeonReplay } = await scripts.ssrLoadModule('/src/domain/rankedDungeonReplay.ts');
  const { DUNGEON_KEYS } = await scripts.ssrLoadModule('/src/persistence/dungeonStorage.ts');
  const collection = `${api}/leaderboard/account/attempts`;
  const journal = id => page.evaluate(({ owner, id }) => {
    const key = Object.keys(localStorage).find(key => key.endsWith(`:ranked:v1:${owner}:${id}`));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  }, { owner, id });
  const getAttempt = id => fetch(`${collection}/${id}`, { headers: { authorization } }).then(response => response.json());
  const endInDefeat = async () => {
    const defeat = page.getByRole('heading', { name: 'Dungeon defeat' });
    const game = page.locator('#game');
    for (let turns = 0; turns < 65; turns++) {
      await expect.poll(async () => await defeat.isVisible() ? 'defeat' : game.getAttribute('data-phase'),
        { timeout: 15_000 }).toMatch(/^(player|defeat)$/);
      if (await defeat.isVisible()) break;
      await endTurn(page);
    }
    await expect(defeat).toBeVisible({ timeout: 20_000 });
  };

  try {
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.evaluate(() => {
      sessionStorage.setItem('tactics-guru:routine-cutscenes', 'off');
      localStorage.setItem('tactics-guru:combat-controls', 'rail');
      localStorage.setItem('tactics-guru:combat-pace', JSON.stringify({ version: 1, pace: 'fast' }));
    });
    const savedBeforeStart = await page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary);
    assert.ok(savedBeforeStart);
    let lost;
    let startKey;
    const loseResponse = async route => {
      startKey = route.request().postDataJSON().startKey;
      const issued = await route.fetch();
      assert.equal(issued.status(), 200);
      lost = await issued.json();
      await route.abort();
    };
    await page.route(collection, loseResponse, { times: 1 });
    await startNewDungeon(page);
    await expect(page.getByRole('heading', { name: 'Ranked dungeon unavailable' })).toBeVisible();
    assert.equal(await page.evaluate(key => localStorage.getItem(key), DUNGEON_KEYS.primary), savedBeforeStart);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await openRecords(page, false);
    await expect(page.getByRole('button', { name: 'Ranked dungeon', exact: true })).toHaveCount(0);
    const unrelatedTab = await page.context().newPage();
    await unrelatedTab.goto(home);
    await openRecords(unrelatedTab, false);
    await openGlobal(unrelatedTab, false);
    await expect(recordsPanel(unrelatedTab)).toContainText('Your rank on the current board');
    await unrelatedTab.getByRole('tab', { name: 'Local' }).click();
    await expect(unrelatedTab.getByRole('button', { name: 'Recover ranked start', exact: true })).toHaveCount(0);
    await unrelatedTab.close();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.evaluate(() => localStorage.setItem('tactics-guru:telemetry-opt-out', 'true'));
    await page.reload();
    await openRecords(page, false);
    await openGlobal(page, false);
    await expect(recordsPanel(page)).toContainText('Your rank on the current board');
    await page.getByRole('tab', { name: 'Local' }).click();
    await page.getByRole('button', { name: 'Recover ranked start', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Recover ranked start?' })).toBeVisible();
    const recovered = page.waitForResponse(response => response.url() === collection + '/recover' && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Recover issued attempt' }).click();
    const receipt = await recovered;
    assert.equal(receipt.request().postDataJSON().startKey, startKey);
    assert.deepEqual(await receipt.json(), lost);
    await expect(page.locator('#dungeon-map')).toBeVisible();
    await page.evaluate(() => localStorage.removeItem('tactics-guru:telemetry-opt-out'));
    const started = await dungeonSnapshot(page);
    assert.equal(started.victoryRecovery, undefined);
    assert.equal(started.id, lost.runId);
    assert.equal(started.seed, lost.seed);
    assert.equal(started.encounterPolicy, lost.ruleset.encounterPolicy);
    assert.deepEqual((await journal(started.id)).admission, lost);
    assert.deepEqual(await getAttempt(started.id), lost);

    const walked = await walkDungeon(page);
    const game = page.locator('#game');
    await expect(game).toHaveAttribute('data-phase', 'player', { timeout: 20_000 });
    const combat = dungeonBattle(await dungeonSnapshot(page));
    await playUndo(page, combat.catalog, false);
    await settledDungeonSnapshot(page);
    const original = await journal(started.id);
    assert.deepEqual(original.chunks.flatMap(chunk => chunk.inputs).slice(0, walked.length),
      walked.map(destination => ({ type: 'walk', destination })));
    assert.equal(original.chunks.at(-1).inputs.at(-1).decision.type, 'undoMove');

    const apiRequests = [];
    const disconnect = route => { apiRequests.push(route.request().url()); return route.abort('internetdisconnected'); };
    await page.context().route(`${api}/**`, disconnect);
    await page.reload();
    await expect(game).toHaveAttribute('data-phase', 'player', { timeout: 20_000 });
    await settledDungeonSnapshot(page);
    const resumed = await journal(started.id);
    assert.equal((await dungeonSnapshot(page)).id, started.id);
    assert.deepEqual(resumed.chunks.flatMap(chunk => chunk.inputs).slice(0, original.head.through),
      original.chunks.flatMap(chunk => chunk.inputs));
    assert.deepEqual(resumed.chunks.at(-1).inputs.at(-1), { type: 'reload', atCommand: (await dungeonSnapshot(page)).activeBattle.commandCount });

    // Deny terminal writer admission in this document. Reload restores real lock access.
    await page.evaluate(writer => {
      const prototype = Object.getPrototypeOf(navigator.locks);
      prototype.request = new Proxy(prototype.request, { apply(target, locks, args) {
        if (args[0] === writer && args[1]?.ifAvailable && sessionStorage.getItem('tactics-guru:pending-dungeon-defeat')) {
          return Promise.resolve(args[2](null));
        }
        return Reflect.apply(target, locks, args);
      } });
    }, DUNGEON_KEYS.primary + ':writer');
    const defeat = page.getByRole('heading', { name: 'Dungeon defeat' });
    await endInDefeat();
    await expect(page.getByText('Ranked finish could not be saved. Open Save recovery to retry.', { exact: true })).toBeVisible();
    assert.equal((await journal(started.id)).finish, undefined);
    await page.reload();
    await expect(defeat).toBeVisible();
    await settledDungeonSnapshot(page);
    const terminal = await journal(started.id);
    assert.equal(terminal.finish.status, 'pending');
    const replay = terminal.finish.replay;
    const decisions = JSON.parse(replay).inputs.at(-1).decisions;
    const verification = verifyRankedDungeonReplay(replay, lost, owner);
    assert.equal(verification.ok, true, JSON.stringify(verification));
    assert.equal(verification.reloads.length, 1);
    const finishes = page.getByRole('status', { name: 'Ranked dungeon finishes' });
    await expect(page.locator('#dungeon-screen').getByRole('status').filter({ hasText: 'Ranked finish pending upload' })).toBeVisible();
    assert.equal((await getAttempt(started.id)).status, 'open');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(home);
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Dungeon defeat' })).toBeVisible();
    await page.reload();
    await openRecords(page, false);
    await expect(finishes).toContainText('Ranked finish pending upload');
    await expect(page.getByRole('region', { name: 'Device records' }).getByRole('article')
      .filter({ hasText: 'Journey ' + started.id })).toHaveCount(1);
    assert.deepEqual(await journal(started.id), terminal);

    // The backend commits the first POST even though the browser loses its response.
    const finishPath = `${collection}/${started.id}/finish`;
    let acknowledged;
    await page.route(finishPath, async route => {
      const response = await route.fetch();
      assert.equal(route.request().postData(), replay);
      assert.ok([200, 202].includes(response.status()));
      acknowledged = await response.json();
      await route.abort('connectionreset');
    }, { times: 1 });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => acknowledged?.runId, { timeout: 20_000 }).toBe(started.id);
    assert.equal((await journal(started.id)).finish.replay, replay);
    await page.context().unroute(`${api}/**`, disconnect);
    // An independently opened tab reads the same session and owner-scoped outbox.
    const tab = await page.context().newPage();
    await tab.goto(home);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await openRecords(tab, false);
    await expect(tab.getByRole('status', { name: 'Ranked dungeon finishes' })).toContainText('Ranked finish verified', { timeout: 20_000 });
    await expect(finishes).toContainText('Ranked finish verified', { timeout: 20_000 });
    await tab.close();
    const verifiedJournal = await journal(started.id);
    assert.equal(verifiedJournal.finish.replay, undefined);
    assert.equal((await getAttempt(started.id)).status, 'finished');
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Finish a second ranked run started from inside the dungeon.
    await startNewDungeon(page);
    await expect(page.locator('#dungeon-map')).toBeVisible();
    const unfinished = await dungeonSnapshot(page);
    let releaseRetirement;
    const retirementGate = new Promise(resolve => { releaseRetirement = resolve; });
    let retirementRequests = 0;
    const retirementUrl = `${collection}/${unfinished.id}`;
    const stallRetirement = async route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      retirementRequests++;
      await retirementGate;
      await route.continue().catch(() => {});
    };
    await page.route(retirementUrl, stallRetirement);
    await page.getByRole('button', { name: 'Start new dungeon', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Start new dungeon', exact: true }).click();
    await expect(page.locator('#dungeon-map')).toBeVisible();
    const secondFinish = await dungeonSnapshot(page);
    assert.notEqual(secondFinish.id, unfinished.id);
    assert.ok((await journal(secondFinish.id))?.admission);
    try {
      await expect.poll(() => retirementRequests).toBeGreaterThan(0);
      await walkDungeon(page);
      await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player', { timeout: 20_000 });
      assert.equal((await dungeonSnapshot(page)).id, secondFinish.id);
      assert.equal((await getAttempt(unfinished.id)).status, 'open');
    } finally {
      releaseRetirement();
      await page.unroute(retirementUrl, stallRetirement);
    }
    await expect.poll(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      return (await getAttempt(unfinished.id)).status;
    }, { timeout: 20_000 }).toBe('replaced');
    await endInDefeat();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(home);
    await page.getByRole('dialog', { name: 'Dungeon defeat' })
      .getByRole('button', { name: 'Hall of Records', exact: true }).click();
    const localPanel = page.getByRole('tabpanel', { name: 'Local' });
    for (const id of [started.id, secondFinish.id]) {
      const record = localPanel.getByRole('article').filter({ hasText: 'Journey ' + id });
      await expect(record).toHaveCount(1);
      await expect(record).toContainText('Defeat');
    }
    await expect.poll(async () => (await getAttempt(secondFinish.id)).status, { timeout: 20_000 }).toBe('finished');
    const globalOpened = performance.now();
    await openGlobal(page, false);
    await expect(account(page).getByRole('button', { name: 'Retry account connection' })).toHaveCount(0);
    await expect(recordsPanel(page).locator('tbody tr')).toHaveCount(1, { timeout: 10_000 });
    assert.ok(performance.now() - globalOpened < 10_000, 'Fixture standings should load well below the reported 15–20s delay');
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Explicitly abandon while offline. Only the original owner can deliver the retirement on reconnect.
    await startNewDungeon(page);
    await expect(page.locator('#dungeon-map')).toBeVisible();
    const abandoned = await dungeonSnapshot(page);
    await page.context().route(`${api}/**`, disconnect);
    await page.getByRole('button', { name: 'Save recovery', exact: true }).click();
    await page.getByRole('button', { name: 'Abandon ranked attempt', exact: true }).click();
    await page.getByRole('button', { name: 'Abandon and play locally' }).click();
    await expect.poll(() => journal(abandoned.id)).toMatchObject({ retired: 'abandoned' });
    assert.equal((await getAttempt(abandoned.id)).status, 'open');
    await page.context().unroute(`${api}/**`, disconnect);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(async () => (await getAttempt(abandoned.id)).status).toBe('abandoned');

    // End Run closes the whole journey on both live screens, even offline.
    for (const battle of [false, true]) {
      await page.goto(home);
      await startNewDungeon(page);
      await expect(page.locator('#dungeon-map')).toBeVisible();
      const ending = await dungeonSnapshot(page);
      assert.ok((await journal(ending.id))?.admission);
      if (battle) {
        await walkDungeon(page);
        await expect(game).toHaveAttribute('data-phase', 'player', { timeout: 20_000 });
      }
      const before = await settledDungeonSnapshot(page);
      const requests = [];
      const observe = request => {
        if (request.url().startsWith(collection + '/' + ending.id)) requests.push({ url: request.url(), method: request.method() });
      };
      page.context().on('request', observe);
      await page.context().route(`${api}/**`, disconnect);
      try {
        const end = page.getByRole('button', { name: 'End Run', exact: true });
        await end.click();
        const dialog = page.getByRole('dialog', { name: 'End Run?' });
        await expect(dialog).toHaveAccessibleDescription(/no longer be resumable/);
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        const canceled = await settledDungeonSnapshot(page);
        assert.equal(canceled.id, before.id);
        assert.equal(canceled.revision, before.revision);
        await expect(end).toBeFocused();
        await end.click();
        await dialog.getByRole('button', { name: 'End Run', exact: true }).click();
        await expect(page).toHaveURL(home);
        await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
        await expect.poll(() => journal(ending.id)).toMatchObject({ retired: 'abandoned', chunks: [] });
        assert.equal((await getAttempt(ending.id)).status, 'open');
        await page.reload();
        await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
      } finally {
        await page.context().unroute(`${api}/**`, disconnect);
      }
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect.poll(async () => (await getAttempt(ending.id)).status).toBe('abandoned');
      await expect.poll(() => journal(ending.id)).toMatchObject({ retirementAcknowledged: true });
      assert.ok(requests.some(request => request.method === 'PATCH'));
      assert.ok(requests.every(request => !request.url.endsWith('/finish')), 'End Run must not request a ranked finish');
      page.context().off('request', observe);
    }

    await page.goto(home);
    await startNewDungeon(page);
    await expect(page.locator('#dungeon-map')).toBeVisible();
    const replaced = await dungeonSnapshot(page);
    await page.goto(home);
    // A fresh document has no evaluated battle engine. Gate the actual production
    // entry modules before ranked admission can warm them.
    const engineModule = /\/(?:start|BattleScene)-[^/]+\.js(?:\?.*)?$/;
    const stalledEngineRequests = new Set();
    let releaseEngine;
    const engineGate = new Promise(resolve => { releaseEngine = resolve; });
    const stallEngine = async route => {
      stalledEngineRequests.add(route.request().url());
      await engineGate;
      await route.abort().catch(() => {});
    };
    await page.route(engineModule, stallEngine);
    let committed;
    try {
      await page.getByRole('button', { name: 'New Game', exact: true }).click();
      await expect(page.getByRole('dialog')).toContainText('closes it without a score');
      await page.getByRole('button', { name: 'Start new dungeon', exact: true }).click();
      await expect(page.locator('#dungeon-map')).toBeVisible();
      const coldRun = await dungeonSnapshot(page);
      assert.notEqual(coldRun.id, replaced.id);
      const admission = (await journal(coldRun.id))?.admission;
      assert.equal(admission?.playerId, owner);
      assert.equal(admission?.runId, coldRun.id);
      await expect.poll(() => stalledEngineRequests.size).toBeGreaterThan(0);
      await expect(page.locator('canvas')).toHaveCount(0);
      await walkDungeon(page);
      await expect(page.getByRole('heading', { name: 'Loading encounter', exact: true })).toBeVisible();
      committed = await settledDungeonSnapshot(page);
      assert.equal(committed.id, coldRun.id);
      assert.equal(committed.phase, 'battle');
      await expect(page.locator('#dungeon-load-error')).toContainText('Could not load the encounter', { timeout: 25_000 });
      const retained = await settledDungeonSnapshot(page);
      assert.equal(retained.id, committed.id);
      assert.equal(retained.activeBattle.seed, committed.activeBattle.seed);
      assert.deepEqual(retained.encounterEntry, committed.encounterEntry);
      assert.deepEqual((await journal(coldRun.id)).admission, admission);
      assert.equal((await getAttempt(coldRun.id)).status, 'open');
      await expect(page.locator('canvas')).toHaveCount(0);
    } finally {
      await page.unroute(engineModule, stallEngine);
      releaseEngine();
    }
    await page.getByRole('button', { name: 'Reload page', exact: true }).click();
    await expect(page.locator('#game')).toHaveAttribute('data-phase', 'player', { timeout: 20_000 });
    const recoveredBattle = await settledDungeonSnapshot(page);
    assert.equal(recoveredBattle.id, committed.id);
    assert.equal(recoveredBattle.activeBattle.seed, committed.activeBattle.seed);
    assert.deepEqual(recoveredBattle.encounterEntry, committed.encounterEntry);
    assert.equal((await journal(recoveredBattle.id)).admission.runId, committed.id);
    assert.equal((await getAttempt(recoveredBattle.id)).status, 'open');
    await page.goto(home);
    await page.getByRole('button', { name: 'New Game', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('closes it without a score');
    await page.getByRole('button', { name: 'Start new dungeon', exact: true }).click();
    await expect(page.locator('#dungeon-map')).toBeVisible();
    assert.notEqual((await dungeonSnapshot(page)).id, recoveredBattle.id);
    await expect.poll(async () => (await getAttempt(recoveredBattle.id)).status).toBe('replaced');
    await expect.poll(async () => (await getAttempt(replaced.id)).status).toBe('replaced');

    await page.goto(home);
    let expiredKey;
    await page.route(collection, route => {
      expiredKey = route.request().postDataJSON().startKey;
      return route.fulfill({ status: 409, json: { error: 'attemptExpired' },
        headers: { 'Access-Control-Allow-Origin': new URL(home).origin } });
    }, { times: 1 });
    await startNewDungeon(page);
    await expect(page.getByRole('dialog')).toContainText('finish window expired');
    await page.route(collection, route => {
      assert.notEqual(route.request().postDataJSON().startKey, expiredKey);
      return route.abort();
    }, { times: 1 });
    await page.getByRole('button', { name: 'Retry ranked start' }).click();
    await expect(page.getByRole('dialog')).toContainText('could not start your ranked dungeon');
    await page.getByRole('button', { name: 'Start local dungeon' }).click();
    await expect(page.locator('#dungeon-map')).toBeVisible();
    const local = await dungeonSnapshot(page);
    assert.equal(await journal(local.id), null);
    assert.equal(local.victoryRecovery, DUNGEON_VICTORY_RECOVERY);
    await page.goto(home);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.locator('#dungeon-map')).toBeVisible();
    assert.equal((await dungeonSnapshot(page)).id, local.id);
    assert.equal(await journal(local.id), null);
    console.log(JSON.stringify({ runId: started.id, seed: started.seed, walked: walked.length,
      decisions: decisions.length, outcome: verification.outcome, reloads: verification.reloads.length }));
    return { retained: verifiedJournal, readJournal: () => journal(started.id) };
  } finally { await scripts.close(); }
}

test('production Records account through an HTTPS provider fixture', { timeout: 360_000 }, async t => {
  // Windows holds the SQLite handles until the server exits. Release resources
  // in reverse order and keep cleaning up even if one shutdown assertion fails.
  const cleanup = [];
  const defer = action => cleanup.unshift(action);
  t.after(async () => {
    const errors = [];
    for (const action of cleanup) {
      try { await action(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Account fixture shutdown failed');
  });
  const directory = await mkdtemp(join(tmpdir(), 'tactics-records-'));
  defer(() => rm(directory, { recursive: true, force: true }));
  const auth = await provider(defer, directory);
  const db = join(directory, 'accounts.sqlite');
  const tokenFile = join(directory, 'worker.token');
  const keyFile = join(directory, 'checkpoint.key');
  await writeFile(tokenFile, randomBytes(32).toString('hex'), { mode: 0o600 });
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
  const api = await startApi(defer, db, auth, tokenFile);
  const worker = spawn(process.execPath, ['dist-leaderboard/leaderboard.mjs', 'replay-queue-worker'], {
    env: { LEADERBOARD_WORKER_API_URL: api, LEADERBOARD_WORKER_TOKEN_FILE: tokenFile, LEADERBOARD_CHECKPOINT_KEY_FILE: keyFile },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const workerExit = once(worker, 'exit');
  defer(async () => { worker.kill('SIGTERM'); assert.deepEqual(await workerExit, process.platform === 'win32' ? [null, 'SIGTERM'] : [0, null]); });
  const initial = new LeaderboardStore(db);
  initial.publishRuleset({ ...rankedDungeonV1, id: 'previous-board', opensAt: 10, closesAt: 100, finishBy: 100 });
  initial.publishRuleset({ ...rankedDungeonV1, opensAt: 100, closesAt: Date.now() + 600_000, finishBy: Date.now() + 900_000 });
  initial.close();
  const outDir = join(directory, 'web');
  const npm = process.env.npm_execpath;
  await exec(npm ? process.execPath : 'npm', [...(npm ? [npm] : []), 'run', 'build:bundle', '--', `--base=${base}`, `--outDir=${outDir}`], {
    env: { ...process.env, VITE_LEADERBOARD_API_ORIGIN: api, VITE_LEADERBOARD_SUPABASE_URL: auth.origin,
      VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY: key, VITE_LEADERBOARD_INVENTORY: 'true', VITE_POSTHOG_KEY: 'phc_local676',
      VITE_POSTHOG_HOST: telemetryOrigin, VITE_POSTHOG_ENABLED: 'true', VITE_POSTHOG_TEST_OPT_IN: 'true' },
  });
  const web = await preview({ base, configLoader: 'bundle', build: { outDir }, preview: { host: '127.0.0.1', port: 4175, strictPort: true } });
  defer(() => web.close());

  await t.test('profile inventory merges once across owners, lost replies and browser engines', async sub => {
    const address = 'supplies@example.invalid';
    const endpoint = api + '/leaderboard/account/inventory';
    const slots = ['tactics-guru:account:inventory:primary:v1','tactics-guru:account:inventory:backup:v1'];
    const guest = encodeAccountInventory({ materials: [{ materialId: 'material:arcane-dust', quantity: 6 }], dungeons: [],
      gear: [{ instanceId: 'earlier:reward:1', itemId: 'item:warding_charm', rarity: 'rare' }],
      wallet: { silver: 3, revision: 2 }, progress: { xp: 13, recipes: ['recipe:revive-kit'] } });
    const seed = (page, text) => page.evaluate(({ slots, text }) => {
      for (const key of slots) localStorage.setItem(key, text);
    }, { slots, text });
    const local = page => page.evaluate(keys => keys.map(key => localStorage.getItem(key)), slots);
    const browserPage = async (engine, device) => {
      const browser = await engine.launch(engine === chromium ? { channel: 'chromium' } : {});
      sub.after(() => browser.close());
      const { defaultBrowserType: _, screen: __, ...options } = devices[device];
      const context = await browser.newContext({ ...options, ignoreHTTPSErrors: true });
      await observeAnalytics(context, sub);
      const page = await context.newPage();
      await page.goto(home);
      await startNewDungeon(page, !!options.hasTouch);
      await expect(page.locator('#dungeon-map')).toBeVisible();
      await page.goto(home);
      return page;
    };
    async function login(page, email, touch) {
      await openRecords(page, touch);
      await openGlobal(page, touch);
      await expect(account(page)).toContainText('undelivered workshop item');
      await send(page, email, touch);
      await expect(account(page).getByRole('status')).toContainText('Check your email.');
      const signedIn = profileRequest(page);
      await page.goto(auth.mailUrl(email));
      await expect(account(page).getByLabel('Public alias')).toBeVisible();
      return (await signedIn).json();
    }
    async function inspect(page, touch, amount, summary) {
      await page.goto(home + '?game=dungeon');
      await expect(page.locator('#dungeon-map')).toBeVisible();
      await activateButton(page.getByRole('button', { name: 'Materials', exact: true }), touch);
      const panel = page.getByRole('dialog', { name: 'Materials' });
      await expect(panel).toContainText(summary);
      await expect(panel.getByRole('listitem').filter({ hasText: 'Arcane Dust' })).toContainText(amount + ' / 99');
      assert.deepEqual(await local(page), [null, null]);
    }
    const first = await browserPage(chromium, 'Desktop Chrome');
    await seed(first, guest);
    const ids = [];
    await first.route(endpoint, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      ids.push(route.request().postDataJSON().id);
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      if (ids.length === 1) return route.abort();
      return route.fulfill({ response });
    });
    const profile = await login(first, address, false);
    await expect(first.getByRole('button', { name: 'Retry inventory sync' })).toBeVisible();
    assert.deepEqual(await local(first), [guest, guest]);
    await first.getByRole('button', { name: 'Retry inventory sync' }).click();
    await expect.poll(() => local(first)).toEqual([null, null]);
    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1]);
    await inspect(first, false, 6, /3 silver.*13 crafting XP.*1 recipe.*1 stashed/);

    // The same signed-in context still owns a real profile. Direct test
    // routes may initialize identity but must not inspect either inventory.
    const sandbox = await first.context().newPage();
    const inventoryRequests = [];
    sandbox.on('request', request => {
      if (request.url() === endpoint) inventoryRequests.push(request.method());
    });
    await sandbox.addInitScript(() => {
      window.inventoryAccess = [];
      for (const method of ['getItem', 'setItem', 'removeItem', 'clear']) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (...args) {
          if (this === localStorage && (method === 'clear' || String(args[0]).startsWith('tactics-guru:account:inventory:')))
            window.inventoryAccess.push(method);
          return original.apply(this, args);
        };
      }
    });
    for (const [route, target] of [['map', '#map-grid'], ['battle', '#battle-scroll'], ['run', '#run-start'], ['dungeon', '#dungeon-map']]) {
      await sandbox.goto(home + route);
      await expect(sandbox.locator(target)).toBeVisible();
      assert.deepEqual(await sandbox.evaluate(() => window.inventoryAccess), [], route);
      assert.deepEqual(inventoryRequests, [], route);
    }
    await sandbox.close();

    const writer = new LeaderboardStore(db);
    try {
      const effect = { spend: [{ materialId: 'material:arcane-dust', quantity: 2 }], grant: [{ materialId: 'material:leather-scrap', quantity: 3 }],
        learn: ['recipe:aiming-charm'], xp: 8, remove: [], deposit: [{ instanceId: 'second:reward:1', itemId: 'item:aiming_charm', rarity: 'epic' }] };
      assert.equal(writer.inventories.applyVerified(profile.id, 'fixture:craft', effect).ok, true);
      assert.equal(writer.inventories.applyVerified(profile.id, 'fixture:craft', effect).repeated, true);
    } finally { writer.close(); }
    const second = await browserPage(webkit, 'iPhone 13');
    assert.equal((await login(second, address, true)).id, profile.id);
    await inspect(second, true, 4, /3 silver.*21 crafting XP.*2 recipes.*2 stashed/);
    await first.goto(home);
    await first.getByRole('button', { name: 'Settings', exact: true }).click();
    await account(first).getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(account(first).getByRole('status')).toContainText('Signed out');
    assert.deepEqual(await local(first), [null, null]);
    await first.goto(home);
    await seed(first, guest);
    assert.notEqual((await login(first, 'next-owner@example.invalid', false)).id, profile.id);
    await inspect(first, false, 6, /3 silver.*13 crafting XP.*1 recipe.*1 stashed/);
    await inspect(second, true, 4, /3 silver.*21 crafting XP.*2 recipes.*2 stashed/);
  });

  const profiles = [
    ['desktop Chromium', chromium, 'Desktop Chrome'],
    ['portrait touch WebKit', webkit, 'iPhone 13'],
    ['landscape touch WebKit', webkit, 'iPhone 13 landscape'],
  ];

  for (const [name, engine, descriptor] of profiles) await t.test(`session renewal on ${name}`, async sub => {
    const { defaultBrowserType: _, screen: __, ...device } = devices[descriptor];
    const touch = !!device.hasTouch;
    const browser = await engine.launch(engine === chromium
      ? { channel: 'chromium', executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : { executablePath: process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE });
    sub.after(() => browser.close());
    const context = await browser.newContext({ ...device, ignoreHTTPSErrors: true });
    const returning = await context.newPage();
    await observeAnalytics(context, sub);
    const email = `renew-${name.replaceAll(' ', '-').toLowerCase()}@example.invalid`;
    await returning.goto(home);
    await openRecords(returning, touch);
    await openGlobal(returning, touch);
    await send(returning, email, touch);
    await expect(account(returning).getByRole('status')).toContainText('Check your email.');
    await returning.goto(auth.mailUrl(email));
    await expect(account(returning).getByLabel('Public alias')).toBeVisible();

    const stored = () => returning.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('tactics-guru:accounts', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const store = db.transaction('sessions', 'readonly').objectStore('sessions');
        const keys = await new Promise((resolve, reject) => {
          const request = store.getAllKeys();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const key = keys.find(key => typeof key === 'string' && key.startsWith('tactics-guru:account:') && key.endsWith(':session'));
        const value = await new Promise((resolve, reject) => {
          const request = db.transaction('sessions', 'readonly').objectStore('sessions').get(key);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        return { key, ...JSON.parse(value) };
      } finally { db.close(); }
    });
    const day = 86_400_000;
    const beforeRenewal = await stored();
    const simultaneous = await context.newPage();
    const visit = new Date(beforeRenewal.renewal.until - day);
    await returning.clock.setFixedTime(visit);
    await simultaneous.clock.setFixedTime(visit);
    const gate = Promise.withResolvers();
    auth.flags.refreshGate = gate.promise;
    const refreshUrl = auth.origin + '/auth/v1/token?grant_type=refresh_token';
    try {
      await Promise.all([returning.waitForRequest(refreshUrl), returning.reload()]);
      await simultaneous.goto(home);
      await expect(simultaneous.getByRole('button', { name: 'New Game', exact: true })).toBeVisible();
    } finally {
      gate.resolve();
      delete auth.flags.refreshGate;
    }
    await expect.poll(async () => (await stored()).renewal?.token).not.toBe(beforeRenewal.renewal.token);
    assert.equal((await stored()).renewal.until, visit.getTime() + 30 * day);
    assert.equal(auth.refreshes.filter(token => token === beforeRenewal.renewal.token).length, 1);
    for (const tab of [returning, simultaneous]) {
      await activateButton(tab.getByRole('button', { name: 'Settings', exact: true }), touch);
      await expect(account(tab).getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    }
    const afterRenewal = await stored();
    await returning.clock.setFixedTime(new Date(afterRenewal.renewal.until));
    await returning.reload();
    await openRecords(returning, touch);
    await openGlobal(returning, touch);
    await expect(account(returning).getByLabel('Email address')).toBeVisible();
    await expect(account(simultaneous).getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
    assert.equal(auth.refreshes.includes(afterRenewal.renewal.token), false);

    if (engine === chromium) {
      await send(returning, email, touch);
      await expect(account(returning).getByRole('status')).toContainText('Check your email.');
      await returning.goto(auth.mailUrl(email));
      await expect(account(returning).getByLabel('Public alias')).toBeVisible();
      await showSettings(returning, touch);
      await expect(account(returning).getByRole('button', { name: 'Delete leaderboard profile' })).toBeVisible();
      const lateTab = await context.newPage();
      await lateTab.clock.setFixedTime(new Date(afterRenewal.renewal.until));
      const minted = Promise.withResolvers();
      const release = Promise.withResolvers();
      await lateTab.route(refreshUrl, async route => {
        const response = await route.fetch();
        minted.resolve(response.status());
        await release.promise;
        await route.fulfill({ response });
      });
      const lateResponse = lateTab.waitForResponse(refreshUrl);
      try {
        await lateTab.goto(home);
        assert.equal(await minted.promise, 200);
        await activateButton(account(returning).getByRole('button', { name: 'Sign out', exact: true }), touch);
        await expect(account(returning).getByRole('status')).toContainText('Signed out.');
      } finally {
        release.resolve();
      }
      await lateResponse;
      // Wait for the already-minted response to finish processing before checking storage.
      await lateTab.evaluate(async key => navigator.locks.request(`${key}:refresh`, () => {}), beforeRenewal.key);
      assert.deepEqual(await stored(), { key: beforeRenewal.key });
      await openRecords(lateTab, touch);
      await openGlobal(lateTab, touch);
      await expect(account(lateTab).getByLabel('Email address')).toBeVisible();
    }
  });

  let publishedRows;
  for (const [name, engine, descriptor] of profiles) await t.test(name, async sub => {
    const isChromium = engine === chromium;
    const { defaultBrowserType: _, screen: __, ...device } = devices[descriptor];
    const touch = !!device.hasTouch;
    const browser = await engine.launch(isChromium
      ? { channel: 'chromium', executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : { executablePath: process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE });
    sub.after(() => browser.close());
    const first = await browser.newContext({ ...device, ignoreHTTPSErrors: true });
    const second = await browser.newContext({ ...device, ignoreHTTPSErrors: true });
    for (const context of [first, second]) await observeAnalytics(context, sub);
    const a = await first.newPage();
    const b = await second.newPage();
    const mailA = name.replaceAll(' ', '-').toLowerCase() + '-' + firstEmail;
    const mailB = name.replaceAll(' ', '-').toLowerCase() + '-' + secondEmail;
    const alias = `First ${isChromium ? 'Desktop' : device.viewport.width > 600 ? 'Landscape' : 'Portrait'}`;

    await a.goto(home);
    if (isChromium) {
      let admissionRequests = 0;
      const offline = route => { admissionRequests++; return route.abort('internetdisconnected'); };
      await a.route(`${api}/**`, offline);
      await startNewDungeon(a);
      await expect(a.locator('#dungeon-map')).toBeVisible();
      assert.equal(admissionRequests, 0);
      assert.equal(await a.evaluate(() => Object.keys(localStorage).some(key => key.includes(':ranked:v1:'))), false);
      await a.unroute(`${api}/**`, offline);
      await a.goto(home);
      await expect(a.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    }
    await openRecords(a, touch);
    await expect(a.getByRole('region', { name: 'Device records' })).toContainText('No finished journeys recorded yet.');
    const route = `${api}/leaderboard/standings`;
    await expect(a.getByRole('tab', { name: 'Global' })).toBeVisible();
    await expect(a.getByRole('button', { name: 'Ranked dungeon', exact: true })).toHaveCount(0);

    const records = a.getByRole('dialog', { name: 'Hall of Records' });
    const localBounds = await records.boundingBox();
    assert.ok(localBounds);
    const viewportHeight = await a.evaluate(() => window.innerHeight);
    assert.ok(localBounds.height >= viewportHeight - 33);
    const closeBounds = await records.getByRole('button', { name: 'Close', exact: true }).boundingBox();
    await openGlobal(a, touch);
    await expect(account(a).getByLabel('Email address')).toBeVisible();
    assert.deepEqual(await records.boundingBox(), localBounds);
    assert.deepEqual(await records.getByRole('button', { name: 'Close', exact: true }).boundingBox(), closeBounds);
    await activateButton(records.getByRole('tab', { name: 'Local', exact: true }), touch);
    assert.deepEqual(await records.boundingBox(), localBounds);
    await openGlobal(a, touch);
    auth.flags.rateLimited = true;
    await send(a, mailA, touch);
    await expect(account(a).getByRole('status')).toHaveText('Please wait before requesting another link.');
    auth.flags.rateLimited = false;
    await send(a, mailA, touch);
    await expect(account(a).getByRole('status')).toContainText('Check your email.');
    // A provider fallback drops the marker even when this browser has a verifier.
    const exchanges = [];
    const recordExchange = request => {
      if (request.url() === auth.origin + '/auth/v1/token?grant_type=pkce') exchanges.push(request);
    };
    a.on('request', recordExchange);
    await a.goto(home + '?code=' + randomUUID());
    await expect(a).toHaveURL(home);
    await expect(account(a).getByRole('status')).toContainText('expired or can’t be used');
    await expect(account(a).getByRole('button', { name: 'Send a new link' })).toBeEnabled();
    a.off('request', recordExchange);
    assert.equal(exchanges.length, 0);
    await send(a, mailA, touch);
    await expect(account(a).getByRole('status')).toContainText('Check your email.');
    auth.messages.get(mailA).expired = true;
    await a.goto(auth.mailUrl(mailA));
    await expect(a).toHaveURL(home);
    await expect(account(a).getByRole('status')).toContainText('expired');
    await send(a, mailA, touch);
    await expect(account(a).getByRole('status')).toContainText('Check your email.');
    auth.flags.rateLimited = true;
    await send(a, mailA, touch); // A failed resend keeps the last valid link usable.
    await expect(account(a).getByRole('status')).toContainText('Please wait');
    auth.flags.rateLimited = false;
    await a.goto(home + '?account=verify&code=invalid-fixture-code');
    await expect(a).toHaveURL(home);
    await expect(account(a).getByRole('status')).toContainText('expired or can’t be used');

    // The original browser can open its email in a fresh tab. Another context cannot use its code.
    // Obtain the fixture's redirect through HTTPS in the browser; the application strips it on the wrong browser.
    const foreign = b.waitForResponse(response => response.url() === auth.mailUrl(mailA) && response.status() === 303);
    await b.goto(auth.mailUrl(mailA));
    const callbackUrl = await (await foreign).headerValue('location');
    await expect(b).toHaveURL(home);
    await expect(account(b).getByRole('status')).toContainText('same browser');
    const observing = await first.newPage();
    await observing.goto(home);
    await openRecords(observing, touch);
    await openGlobal(observing, touch);
    await expect(account(observing).getByLabel('Email address')).toBeVisible();

    const returning = await first.newPage();
    auth.flags.userOffline = true;
    await returning.goto(callbackUrl);
    await expect(account(returning).getByRole('status')).toContainText('temporarily unavailable');
    const signedIn = returning.waitForResponse(response => response.url() === `${api}/leaderboard/account/session`
      && response.request().method() === 'POST' && response.ok());
    auth.flags.userOffline = false;
    const retryConnection = account(returning).getByRole('button', { name: 'Retry account connection' });
    // Focus can restore the session while the manual retry is becoming actionable.
    const firstProfileResp = await Promise.any([
      signedIn,
      activateButton(retryConnection, touch, { timeout: 2_000 }).then(() => signedIn),
    ]);
    const firstProfile = await firstProfileResp.json();
    const firstToken = await firstProfileResp.request().headerValue('authorization');
    assert.deepEqual(Object.keys(firstProfile).sort(), ['alias', 'id']);
    assert.equal(firstProfile.alias, null);
    await expect(returning).toHaveURL(home);
    await expect(account(returning).getByLabel('Public alias')).toBeVisible();
    await activateButton(returning.getByRole('button', { name: 'Close', exact: true }), touch);
    await activateButton(returning.getByRole('button', { name: 'Settings', exact: true }), touch);
    const settings = returning.getByRole('dialog', { name: 'Settings' });
    await activateButton(settings.locator('summary').filter({ hasText: /^Advanced$/ }), touch);
    await settings.getByRole('combobox', { name: 'Starting floor layout' }).selectOption('arena-v1');
    await activateButton(settings.getByRole('button', { name: 'Close', exact: true }), touch);
    if (isChromium) {
      await cancelPendingAliasStart(returning, api, alias);
      await returning.goto(home);
      await startNewDungeon(returning);
    } else {
      await startNewDungeon(returning, touch);
      const aliasDialog = returning.getByRole('dialog', { name: 'Choose a public alias' });
      await aliasDialog.getByLabel('Public alias').fill('Tactics-Guru');
      await activateButton(aliasDialog.getByRole('button', { name: 'Save alias and start' }), touch);
      await expect(aliasDialog.getByRole('status')).toContainText('reserved');
      await aliasDialog.getByLabel('Public alias').fill(alias);
      await activateButton(aliasDialog.getByRole('button', { name: 'Save alias and start' }), touch);
    }
    await expect(returning.locator('#dungeon-map')).toBeVisible();
    const ranked = JSON.parse(await returning.locator('#game').getAttribute('data-dungeon-snapshot'));
    assert.equal(ranked.floors[0].descriptor.generator, 'rooms-v1');
    await returning.goto(home);
    await openRecords(returning, touch);
    await openGlobal(returning, touch);
    await expect(account(returning)).toContainText(alias);
    await expect(recordsPanel(a)).not.toContainText(firstProfile.id);
    await expect(recordsPanel(observing)).not.toContainText(firstProfile.id);
    await expect(account(b).getByLabel('Email address')).toBeVisible();
    const freshTab = await first.newPage();
    await freshTab.goto(home);
    const sessionUrl = api + '/leaderboard/account/session';
    let releaseProfile;
    const profileGate = new Promise(resolve => { releaseProfile = resolve; });
    const delayedProfile = freshTab.waitForRequest(request => request.url() === sessionUrl && request.method() === 'POST');
    await freshTab.route(sessionUrl, async route => {
      await profileGate;
      await route.continue();
    }, { times: 1 });
    try {
      await openRecords(freshTab, touch);
      await openGlobal(freshTab, touch);
      await delayedProfile;
      await expect(account(freshTab).getByRole('status')).toContainText('Connecting to your account');
      await expect(account(freshTab).getByRole('button', { name: 'Retry account connection' })).toHaveCount(0);
    } finally { releaseProfile(); }
    await expect(account(freshTab)).toContainText(alias);

    // A failed request is retryable, but the replacement request is not.
    await activateButton(freshTab.getByRole('button', { name: 'Close', exact: true }), touch);
    let releaseTimeout;
    const timeoutGate = new Promise(resolve => { releaseTimeout = resolve; });
    const timeoutRequest = freshTab.waitForRequest(request => request.url() === sessionUrl && request.method() === 'POST');
    await freshTab.route(sessionUrl, async route => {
      await timeoutGate;
      // The application's AbortSignal may already have cancelled the route.
      await route.abort().catch(() => {});
    }, { times: 1 });
    const retry = account(freshTab).getByRole('button', { name: 'Retry account connection' });
    try {
      await openRecords(freshTab, touch);
      await openGlobal(freshTab, touch);
      await timeoutRequest;
      const timeoutStarted = performance.now();
      await expect(retry).toBeEnabled({ timeout: 12_000 });
      assert.ok(performance.now() - timeoutStarted >= 4_000, 'Retry must follow the application timeout, not an immediate network failure');
    } finally { releaseTimeout(); }
    let releaseRetry;
    const retryGate = new Promise(resolve => { releaseRetry = resolve; });
    await freshTab.route(sessionUrl, async route => {
      await retryGate;
      await route.continue();
    }, { times: 1 });
    try {
      await activateButton(retry, touch);
      await expect(account(freshTab).getByRole('status')).toContainText('Connecting to your account');
      await expect(retry).toHaveCount(0);
    } finally { releaseRetry(); }
    await expect(account(freshTab)).toContainText(alias);
    await expect(retry).toHaveCount(0);

    await activateButton(freshTab.getByRole('button', { name: 'Close', exact: true }), touch);
    let releaseOffline;
    const offlineGate = new Promise(resolve => { releaseOffline = resolve; });
    const offlineRequest = freshTab.waitForRequest(request => request.url() === sessionUrl && request.method() === 'POST');
    await freshTab.route(sessionUrl, async route => {
      await offlineGate;
      await route.abort('internetdisconnected');
    }, { times: 1 });
    try {
      await openRecords(freshTab, touch);
      await openGlobal(freshTab, touch);
      await offlineRequest;
      await freshTab.evaluate(() => window.dispatchEvent(new Event('online')));
    } finally { releaseOffline(); }
    await expect(account(freshTab)).toContainText(alias);
    await expect(retry).toHaveCount(0);

    await freshTab.close();
    await observing.close();
    assert.equal(await returning.evaluate(email => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(email), mailA), false);
    const storedAccount = () => returning.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('tactics-guru:accounts', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const store = db.transaction('sessions', 'readonly').objectStore('sessions');
        const keys = await new Promise((resolve, reject) => {
          const request = store.getAllKeys();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const key = keys.find(key => typeof key === 'string' && key.startsWith('tactics-guru:account:') && key.endsWith(':session'));
        const value = await new Promise((resolve, reject) => {
          const request = db.transaction('sessions', 'readonly').objectStore('sessions').get(key);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        return { key, ...JSON.parse(value) };
      } finally { db.close(); }
    });
    assert.equal(auth.refreshTokens.get((await storedAccount()).renewal.token)?.email, mailA);

    await expect(account(returning)).not.toContainText(firstProfile.id);
    returning.on('request', recordExchange);
    await returning.goto(home + '?code=' + randomUUID());
    await expect(returning).toHaveURL(home);
    await expect(account(returning).getByRole('status')).toContainText('You’re still signed in.');
    await expect(account(returning)).toContainText(alias);
    await expect(account(returning)).not.toContainText(firstProfile.id);
    await expect(account(returning).getByRole('button', { name: 'Retry account connection' })).toHaveCount(0);
    returning.off('request', recordExchange);
    assert.equal(exchanges.length, 0);

    await activateButton(returning.getByRole('button', { name: 'Close', exact: true }), touch);
    // Refusals are independent. The account and personal records remain usable.
    await returning.route(api + '/leaderboard/account/attempts', intercept => intercept.fulfill({
      status: 409, json: { error: 'admissionsClosed' }, headers: { 'Access-Control-Allow-Origin': webOrigin },
    }), { times: 1 });
    await startNewDungeon(returning, touch);
    await expect(returning.getByRole('dialog')).toContainText('closed to new ranked attempts');
    await activateButton(returning.getByRole('button', { name: 'Cancel', exact: true }), touch);
    await expect(returning).toHaveURL(home);
    await returning.route(route, intercept => intercept.fulfill({
      status: 503, json: { error: 'publicLeaderboardClosed' }, headers: { 'Access-Control-Allow-Origin': webOrigin },
    }), { times: 1 });
    await openRecords(returning, touch);
    await openGlobal(returning, touch);
    await expect(recordsPanel(returning)).toContainText('Public standings are currently closed.');
    await expect(recordsPanel(returning)).toContainText('Your rank on the current board');
    await expect(account(returning)).toContainText(alias);

    const edit = account(returning).getByRole('link', { name: 'Change alias' });
    await activateButton(edit, touch);
    const rename = returning.getByRole('dialog', { name: 'Change alias' });
    const aliasInput = rename.getByLabel('Public alias');
    const saveAlias = rename.getByRole('button', { name: 'Save alias' });
    const cancelRename = rename.getByRole('button', { name: 'Cancel', exact: true });
    await expect(aliasInput).toHaveValue(alias);
    // The nested dialog shares the records panel's frame and stays on narrow screens.
    const frame = dialog => dialog.evaluate(node => {
      const { backgroundColor, color, borderBottomWidth } = getComputedStyle(node);
      return { backgroundColor, color, borderBottomWidth };
    });
    assert.deepEqual(await frame(rename), await frame(returning.locator('.records-dialog')));
    const viewport = returning.viewportSize();
    await returning.setViewportSize({ width: 320, height: viewport.height });
    const bounds = await rename.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320, `Change alias spans ${JSON.stringify(bounds)}`);
    await returning.setViewportSize(viewport);
    await aliasInput.focus();
    await returning.keyboard.press('Shift+Tab');
    await expect(cancelRename).toBeFocused();
    await returning.keyboard.press('Tab');
    await expect(aliasInput).toBeFocused();
    await returning.keyboard.press('Tab');
    await expect(saveAlias).toBeFocused();
    await rename.getByLabel('Public alias').fill('Tactics-Guru');
    await activateButton(rename.getByRole('button', { name: 'Save alias' }), touch);
    await expect(rename.getByRole('status')).toContainText('reserved');
    if (touch) await rename.getByRole('button', { name: 'Cancel' }).tap();
    else await returning.keyboard.press('Escape');
    await expect(edit).toBeFocused();
    await activateButton(edit, touch);
    await rename.getByLabel('Public alias').fill(alias + ' New');
    await activateButton(rename.getByRole('button', { name: 'Save alias' }), touch);
    await expect(account(returning)).toContainText(alias + ' New');
    await expect(edit).toBeFocused();
    await activateButton(edit, touch);
    await rename.getByLabel('Public alias').fill(alias);
    await activateButton(rename.getByRole('button', { name: 'Save alias' }), touch);
    await expect(rename).toHaveCount(0);
    await activateButton(returning.getByRole('tab', { name: 'Local', exact: true }), touch);

    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    await returning.route(route, async intercept => { await blocked; await intercept.continue(); }, { times: 1 });
    try {
      if (touch) await openGlobal(returning, touch);
      else {
        const localTab = returning.getByRole('tab', { name: 'Local' });
        await localTab.focus();
        await returning.keyboard.press('ArrowRight');
        await expect(returning.getByRole('tab', { name: 'Global' })).toBeFocused();
        await expect(returning.getByRole('tab', { name: 'Global' })).toHaveAttribute('aria-selected', 'true');
      }
      await expect(recordsPanel(returning)).toContainText(/(Loading global|Refreshing) standings/);
    } finally { release(); }
    await expect(recordsPanel(returning)).toContainText('Ranked by floors cleared, then battles won');
    await expect(recordsPanel(returning)).toContainText('Your rank on the current board');
    if (!publishedRows) await expect(recordsPanel(returning)).toContainText('No verified ranked finishes yet.');
    else {
      assert.deepEqual(await recordsPanel(returning).locator('tbody tr').allTextContents(), publishedRows);
      const dialog = returning.getByRole('dialog');
      assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    }
    const boards = recordsPanel(returning).getByRole('combobox', { name: 'Ruleset' });
    await boards.selectOption('previous-board');
    await expect(recordsPanel(returning)).toContainText('Ruleset previous-board.');
    await expect(recordsPanel(returning)).toContainText('No verified ranked finishes yet.');
    await boards.selectOption('');
    await expect(recordsPanel(returning)).toContainText(`Ruleset ${rankedDungeonV1.id}.`);
    await activateButton(returning.getByRole('tab', { name: 'Local', exact: true }), touch);

    await send(b, mailA, touch);
    await expect(account(b).getByRole('status')).toContainText('Check your email.');
    const same = profileRequest(b);
    await b.goto(auth.mailUrl(mailA));
    const secondProfileResp = await same;
    assert.equal((await secondProfileResp.json()).id, firstProfile.id);
    await expect(account(b)).toContainText(alias);

    const captured = isChromium ? await verifyRankedJourney(returning, api, firstProfile.id, firstToken) : undefined;
    if (captured) {
      await returning.goto(home);
      await openRecords(returning, touch);
      await openGlobal(returning, touch);
      const panel = recordsPanel(returning);
      await expect(panel.getByRole('table', { name: 'Top 20 players' })).toContainText(alias);
      await expect(panel).toContainText('Rank 1 ·');
      await expect(panel).toContainText('Verified ·');
      publishedRows = await panel.locator('tbody tr').allTextContents();
      const failPublicRead = route => route.abort('internetdisconnected');
      await returning.route(route, failPublicRead);
      const refresh = panel.getByRole('button', { name: 'Refresh global records' });
      await refresh.focus();
      await returning.keyboard.press('Enter');
      await expect(panel).toContainText('Standings may be stale.');
      await expect(refresh).toBeFocused();
      assert.deepEqual(await panel.locator('tbody tr').allTextContents(), publishedRows);
      await returning.unroute(route, failPublicRead);
      await refresh.click();
      await expect(panel).not.toContainText('Standings may be stale.');

      // The actual verified dungeon stays attributed to its run alias even after a fresh read.
      const renamed = alias + ' Next';
      await edit.click();
      await rename.getByLabel('Public alias').fill(renamed);
      await rename.getByRole('button', { name: 'Save alias' }).click();
      await expect(account(returning).getByText(renamed, { exact: true })).toBeVisible();
      await returning.reload();
      await openRecords(returning, touch);
      await openGlobal(returning, touch);
      await expect(account(returning).getByText(renamed, { exact: true })).toBeVisible();
      await expect(panel.getByRole('rowheader', { name: alias, exact: true })).toHaveCount(1);
      await expect(panel.getByRole('listitem').filter({ hasText: alias + ' · Verified' }).first()).toBeVisible();
      await edit.click();
      await rename.getByLabel('Public alias').fill(alias);
      await rename.getByRole('button', { name: 'Save alias' }).click();
      await expect(account(returning).getByText(alias, { exact: true })).toBeVisible();

      const otherBrowser = recordsPanel(b);
      // The sign-in callback already opened Global before the ranked finish was published.
      await activateButton(otherBrowser.getByRole('button', { name: 'Refresh global records' }), touch);
      await expect(otherBrowser).toContainText('Rank 1 ·');
      await expect(otherBrowser).toContainText('Verified ·');
      assert.deepEqual(await otherBrowser.locator('tbody tr').allTextContents(), publishedRows);
    }
    const store = new LeaderboardStore(db);
    const attempt = store.startAttempt(firstProfile.id, 'fixture-start', () => 150);
    store.close();
    const readAttempt = authorization => fetch(`${api}/leaderboard/account/attempts/${attempt.runId}`, { headers: { authorization } });
    assert.equal((await readAttempt(firstToken)).status, 200);

    await activateButton(a.getByRole('button', { name: 'Close', exact: true }), touch);
    await openRecords(a, touch);
    await openGlobal(a, touch);
    await expect(recordsPanel(a)).toContainText('Your rank on the current board');
    if (captured) {
      await activateButton(a.getByRole('tab', { name: 'Local' }), touch);
      await expect(a.getByRole('status', { name: 'Ranked dungeon finishes' })).toContainText('Ranked finish verified');
      await openGlobal(a, touch);
    }

    await showSettings(returning, touch);
    const signOut = account(returning).getByRole('button', { name: 'Sign out', exact: true });
    if (touch) await signOut.tap(); else await signOut.click();
    await expect(account(returning).getByRole('status')).toContainText('Signed out. Enter an email');
    await showRecordsFromSettings(returning, touch);
    await expect(account(returning)).not.toContainText(alias);
    await expect(returning.getByRole('tab', { name: 'Global' })).toBeVisible();
    await expect(account(a).getByRole('status')).toContainText('Your session has ended.');
    await expect(a.getByRole('tab', { name: 'Global' })).toBeVisible();
    await expect(a.locator('#records-view-global').getByText('Your rank on the current board')).toBeHidden();
    await expect(a.locator('[aria-label="Ranked dungeon finishes"]')).toHaveText('');
    await expect(account(b)).toContainText(alias);
    assert.equal((await readAttempt(firstToken)).status, 401);
    assert.equal((await readAttempt(await secondProfileResp.request().headerValue('authorization'))).status, 200);
    await send(returning, mailB, touch);
    await expect(account(returning).getByRole('status')).toContainText('Check your email.');
    const different = profileRequest(returning);
    await returning.goto(auth.mailUrl(mailB));
    const switched = await different;
    const switchedId = (await switched.json()).id;
    assert.notEqual(switchedId, firstProfile.id);
    await expect(account(a).getByLabel('Public alias')).toBeVisible();
    await expect(account(a)).not.toContainText(alias);
    await expect(recordsPanel(a)).not.toContainText('Rank 1 ·');
    await expect(a.getByRole('tab', { name: 'Global' })).toBeVisible();
    if (captured) {
      assert.deepEqual(await captured.readJournal(), captured.retained);
      await expect(returning.getByRole('status', { name: 'Ranked dungeon finishes' })).toBeHidden();
      await expect(returning.getByRole('tab', { name: 'Global' })).toBeVisible();
      await expect(returning.getByRole('button', { name: 'Ranked dungeon', exact: true })).toHaveCount(0);
      const sandbox = await first.newPage();
      const external = [];
      await sandbox.route(`${api}/**`, route => { external.push(route.request().url()); return route.abort(); });
      await sandbox.goto(home + 'dungeon?entry=ranked');
      await expect(sandbox.locator('#dungeon-map')).toBeVisible();
      assert.equal(external.length, 0);
      await sandbox.close();
    }
    assert.equal((await readAttempt(await switched.request().headerValue('authorization'))).status, 404);
    await activateButton(returning.getByRole('button', { name: 'Close', exact: true }), touch);
    await startNewDungeon(returning, touch);
    await expect(returning.getByRole('dialog')).toContainText('Choose a public alias');
    await activateButton(returning.getByRole('button', { name: 'Start local dungeon', exact: true }), touch);
    await expect(returning.locator('#dungeon-map')).toBeVisible();
    await returning.goto(home);
    await openRecords(returning, touch);
    await openGlobal(returning, touch);

    await account(returning).getByLabel('Public alias').fill(alias.toLowerCase());
    await account(returning).getByRole('button', { name: 'Save alias' }).click();
    await expect(account(returning).getByRole('status')).toContainText('already in use');

    await showSettings(returning, touch);
    auth.flags.logoutOffline = true;
    await account(returning).getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(account(returning).getByRole('status')).toContainText('server could not confirm sign-out');
    auth.flags.logoutOffline = false;
    await showRecordsFromSettings(returning, touch);
    const disposableEmail = name.replaceAll(' ', '-').toLowerCase() + '-delete@example.invalid';
    await send(returning, disposableEmail, touch);
    await expect(account(returning).getByRole('status')).toContainText('Check your email.');
    await returning.goto(auth.mailUrl(disposableEmail));
    await expect(account(returning).getByLabel('Public alias')).toBeVisible();
    await showSettings(returning, touch);
    await expect(account(returning).getByRole('button', { name: 'Delete leaderboard profile' })).toBeVisible();
    await activateButton(account(returning).getByRole('button', { name: 'Delete leaderboard profile' }), touch);
    await activateButton(account(returning).getByRole('button', { name: 'Confirm profile deletion' }), touch);
    await expect(account(returning).getByRole('status')).toContainText('Leaderboard profile deleted.');
    await expect(account(a).getByRole('status')).toContainText('Your session has ended.');
    await expect(account(b)).toContainText(alias);

    // Guest boot and New Game never depend on the enabled provider or API.
    const unexpectedExternal = [];
    const guestContext = await browser.newContext(device);
    const guest = await guestContext.newPage();
    await guest.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin === webOrigin) return route.continue();
      // Simulate blocked telemetry and still fail for any other external request.
      if (request.url() !== captureEndpoint || request.method() !== 'POST') unexpectedExternal.push(request.url());
      return route.abort('internetdisconnected');
    });
    await guest.goto(home);
    const newGame = guest.getByRole('button', { name: 'New Game', exact: true });
    if (touch) await newGame.tap(); else await newGame.click();
    await expect(guest.locator('#dungeon-map')).toBeVisible({ timeout: 20_000 });
    assert.deepEqual(unexpectedExternal, []);

    const legacy = await readFile(new URL('../fixtures/saves/issue-476/legacy-dungeon.json', import.meta.url), 'utf8');
    await guest.evaluate(legacy => {
      localStorage.clear();
      localStorage.setItem('tactics-guru:phaser:dungeon:primary:v1', legacy);
    }, legacy);
    await guest.goto(home + '?game=dungeon');
    await expect(guest.locator('#game')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 });
    await expect(guest.locator('#game')).toHaveAttribute('data-dungeon-snapshot', new RegExp(JSON.parse(legacy).payload.id));
    assert.deepEqual(unexpectedExternal, []);
  });
});
