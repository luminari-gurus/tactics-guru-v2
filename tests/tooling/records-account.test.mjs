import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { chromium, devices, expect, webkit } from '@playwright/test';
import { preview } from 'vite';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions.ts';
import { LeaderboardStore } from '../../src/server/leaderboard/store.ts';

const exec = promisify(execFile);
const base = '/account-fixture/';
const webOrigin = 'http://127.0.0.1:4175';
const home = webOrigin + base;
const key = 'sb_publishable_records_fixture';
const firstEmail = 'first@example.invalid';
const secondEmail = 'second@example.invalid';

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

async function provider(t, directory) {
  const certFile = join(directory, 'provider.pem');
  const keyFile = join(directory, 'provider.key');
  await exec('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyFile, '-out', certFile]);
  const secret = randomBytes(32);
  const messages = new Map();
  const codes = new Map();
  const users = new Map();
  const sessions = new Map();
  const flags = { rateLimited: false, userOffline: false, logoutOffline: false };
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
      if (!users.has(mail.email)) users.set(mail.email, randomUUID());
      const subject = users.get(mail.email);
      const expiresIn = mail.email === 'expires@example.invalid' ? 15 : 3600;
      const claims = { iss: origin + '/auth/v1', sub: subject, exp: Math.floor(Date.now() / 1000) + expiresIn,
        aud: 'authenticated', role: 'authenticated', session_id: randomUUID() };
      const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
      const unsigned = `${encode({ alg: 'HS256' })}.${encode(claims)}`;
      const token = `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
      sessions.set(token, { id: subject, email: mail.email, email_confirmed_at: new Date().toISOString() });
      return json(response, 200, { access_token: token, expires_in: expiresIn, refresh_token: 'fixture-refresh-token' });
    }
    const token = request.headers.authorization?.replace(/^Bearer /, '');
    if (request.method === 'GET' && url.pathname === '/auth/v1/user') {
      if (flags.userOffline) return json(response, 503, {});
      const user = sessions.get(token);
      return json(response, user ? 200 : 401, user ?? {});
    }
    if (request.method === 'POST' && url.pathname === '/auth/v1/logout' && url.searchParams.get('scope') === 'local') {
      if (flags.logoutOffline) return json(response, 503, {});
      return response.writeHead(sessions.delete(token) ? 204 : 401).end();
    }
    json(response, 404, {});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `https://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { origin, certFile, flags, messages, users, sessions,
    mailUrl: email => `${origin}/mail?id=${messages.get(email).id}` };
}

async function fromStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function startApi(t, db, auth) {
  const child = spawn(process.execPath, ['dist-leaderboard/leaderboard.mjs', 'api'], {
    env: { ...process.env, LEADERBOARD_MODE: 'production', LEADERBOARD_DB_PATH: db, LEADERBOARD_PORT: '0',
      LEADERBOARD_HOST: '127.0.0.1', LEADERBOARD_ALLOWED_ORIGINS: webOrigin, LEADERBOARD_SUPABASE_URL: auth.origin,
      LEADERBOARD_SUPABASE_PUBLISHABLE_KEY: key, NODE_EXTRA_CA_CERTS: auth.certFile },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    assert.equal((await exited)[0], 0);
  });
  for await (const chunk of child.stdout) {
    const port = /listening on port (\d+)/.exec(chunk.toString())?.[1];
    if (port) return `http://127.0.0.1:${port}`;
  }
  throw new Error('Leaderboard API exited during startup');
}

const account = page => page.getByRole('region', { name: 'Leaderboard account' });

async function openRecords(page, touch) {
  const button = page.getByRole('button', { name: 'Hall of Records', exact: true });
  if (touch) await button.tap(); else await button.click();
}

async function send(page, email, touch) {
  const panel = account(page);
  await panel.getByLabel('Email address').fill(email);
  const button = panel.getByRole('button', { name: /send sign-in link/i });
  if (touch) await button.tap(); else await panel.getByLabel('Email address').press('Enter');
}

function profileRequest(page) {
  return page.waitForResponse(response => response.url().endsWith('/leaderboard/account/session')
    && response.request().method() === 'POST');
}

test('production Records account through an HTTPS provider fixture', { timeout: 180_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tactics-records-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const auth = await provider(t, directory);
  const db = join(directory, 'accounts.sqlite');
  const api = await startApi(t, db, auth);
  const outDir = join(directory, 'web');
  await exec('npm', ['run', 'build:bundle', '--', `--base=${base}`, `--outDir=${outDir}`], {
    env: { ...process.env, VITE_LEADERBOARD_API_ORIGIN: api, VITE_LEADERBOARD_SUPABASE_URL: auth.origin,
      VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY: key },
  });
  const web = await preview({ base, configLoader: 'bundle', build: { outDir }, preview: { host: '127.0.0.1', port: 4175, strictPort: true } });
  t.after(() => web.close());

  for (const [name, engine, descriptor] of [
    ['desktop Chromium', chromium, 'Desktop Chrome'],
    ['portrait touch WebKit', webkit, 'iPhone 13'],
    ['landscape touch WebKit', webkit, 'iPhone 13 landscape'],
  ]) await t.test(name, async sub => {
    const isChromium = engine === chromium;
    const { defaultBrowserType: _, screen: __, ...device } = devices[descriptor];
    const touch = !!device.hasTouch;
    const browser = await engine.launch(isChromium
      ? { channel: 'chromium', executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : { executablePath: process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE });
    sub.after(() => browser.close());
    const first = await browser.newContext({ ...device, ignoreHTTPSErrors: true });
    const second = await browser.newContext({ ...device, ignoreHTTPSErrors: true });
    const a = await first.newPage();
    const b = await second.newPage();
    const mailA = name.replaceAll(' ', '-').toLowerCase() + '-' + firstEmail;
    const mailB = name.replaceAll(' ', '-').toLowerCase() + '-' + secondEmail;
    const alias = `First ${isChromium ? 'Desktop' : device.viewport.width > 600 ? 'Landscape' : 'Portrait'}`;

    await a.goto(home);
    await openRecords(a, touch);
    await expect(a.getByRole('region', { name: 'Device records' })).toContainText('No finished journeys recorded yet.');
    auth.flags.rateLimited = true;
    await send(a, mailA, touch);
    await expect(account(a).getByRole('status')).toHaveText('Please wait before requesting another link.');
    auth.flags.rateLimited = false;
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
    const returning = await first.newPage();
    auth.flags.userOffline = true;
    await returning.goto(callbackUrl);
    await expect(account(returning).getByRole('status')).toContainText('temporarily unavailable');
    auth.flags.userOffline = false;
    const signedIn = profileRequest(returning);
    await account(returning).getByRole('button', { name: 'Retry account connection' }).click();
    const firstProfileResp = await signedIn;
    const firstProfile = await firstProfileResp.json();
    const firstToken = await firstProfileResp.request().headerValue('authorization');
    assert.deepEqual(Object.keys(firstProfile).sort(), ['alias', 'id']);
    assert.equal(firstProfile.alias, null);
    await expect(returning).toHaveURL(home);
    await expect(account(returning).getByRole('status')).toContainText('Choose a public alias');
    await account(returning).getByLabel('Public alias').fill('Tactics-Guru');
    await account(returning).getByRole('button', { name: 'Save alias' }).click();
    await expect(account(returning).getByRole('status')).toContainText('reserved');
    await account(returning).getByLabel('Public alias').fill(alias);
    await account(returning).getByRole('button', { name: 'Save alias' }).click();
    await expect(account(returning)).toContainText(`Signed in as ${alias}.`);
    assert.equal(await returning.evaluate(email => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(email), mailA), false);
    assert.equal(await returning.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }).includes('fixture-refresh-token')), false);

    await returning.reload();
    await openRecords(returning, touch);
    await expect(account(returning)).toContainText(`Signed in as ${alias}.`);

    await send(b, mailA, touch);
    await expect(account(b).getByRole('status')).toContainText('Check your email.');
    const same = profileRequest(b);
    await b.goto(auth.mailUrl(mailA));
    const secondProfileResp = await same;
    assert.equal((await secondProfileResp.json()).id, firstProfile.id);
    await expect(account(b)).toContainText(`Signed in as ${alias}.`);

    const store = new LeaderboardStore(db);
    store.publishRuleset({ ...rankedDungeonV1, opensAt: 100, closesAt: 200, finishBy: 250 });
    const attempt = store.startAttempt(firstProfile.id, 'fixture-start', () => 150);
    store.close();
    const readAttempt = authorization => fetch(`${api}/leaderboard/account/attempts/${attempt.runId}`, { headers: { authorization } });
    assert.equal((await readAttempt(firstToken)).status, 200);

    const signOut = account(returning).getByRole('button', { name: 'Sign out', exact: true });
    if (touch) await signOut.tap(); else await signOut.click();
    await expect(account(returning).getByRole('status')).toContainText('Signed out. Enter an email');
    await expect(account(returning)).not.toContainText(alias);
    assert.equal((await readAttempt(firstToken)).status, 401);
    assert.equal((await readAttempt(await secondProfileResp.request().headerValue('authorization'))).status, 200);
    await send(returning, mailB, touch);
    await expect(account(returning).getByRole('status')).toContainText('Check your email.');
    const different = profileRequest(returning);
    await returning.goto(auth.mailUrl(mailB));
    const switched = await different;
    assert.notEqual((await switched.json()).id, firstProfile.id);
    assert.equal((await readAttempt(await switched.request().headerValue('authorization'))).status, 404);
    await account(returning).getByLabel('Public alias').fill(alias.toLowerCase());
    await account(returning).getByRole('button', { name: 'Save alias' }).click();
    await expect(account(returning).getByRole('status')).toContainText('already in use');

    auth.flags.logoutOffline = true;
    await account(returning).getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(account(returning).getByRole('status')).toContainText('server could not confirm sign-out');
    auth.flags.logoutOffline = false;
    await returning.clock.install();
    await send(returning, 'expires@example.invalid', touch);
    await expect(account(returning).getByRole('status')).toContainText('Check your email.');
    await returning.goto(auth.mailUrl('expires@example.invalid'));
    await expect(account(returning).getByRole('status')).toContainText('Choose a public alias');
    await returning.clock.fastForward(20_000);
    await expect(account(returning).getByRole('status')).toContainText('Your session has ended.');

    // Guest boot and New Game never depend on the enabled provider or API.
    const external = [];
    const guest = await first.newPage();
    await guest.route('**/*', route => {
      if (new URL(route.request().url()).origin === webOrigin) return route.continue();
      external.push(route.request().url());
      return route.abort('internetdisconnected');
    });
    await guest.goto(home);
    const newGame = guest.getByRole('button', { name: 'New Game', exact: true });
    if (touch) await newGame.tap(); else await newGame.click();
    await expect(guest.locator('#dungeon-map')).toBeVisible({ timeout: 20_000 });
    assert.deepEqual(external, []);
  });
});
