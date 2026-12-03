import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PlayerAccount } from '../../src/accounts/playerAccount';
import { changeStoredSession } from '../../src/accounts/sessionStore';

vi.mock('../../src/accounts/sessionStore', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/accounts/sessionStore')>();
  return { ...actual, changeStoredSession: vi.fn() };
});

const config = { api: 'https://api.example.com', provider: 'https://auth.example.com', key: 'sb_publishable_fixture' };
const originalOwner = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const nextOwner = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const login = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const day = 86_400_000;
const refreshUrl = `${config.provider}/auth/v1/token?grant_type=refresh_token`;

function storage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
}

const fetchAccount = vi.fn<typeof fetch>();
const requestsTo = (url: string) => fetchAccount.mock.calls.filter(([input]) => String(input) === url);

beforeEach(() => {
  vi.useFakeTimers();
  const locks = new Map<string, Promise<unknown>>();
  vi.stubGlobal('navigator', { onLine: true, locks: {
    request<T>(name: string, callback: () => T) {
      const next = (locks.get(name) ?? Promise.resolve()).then(callback);
      locks.set(name, next.catch(() => undefined));
      return next;
    },
  } });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('location', { origin: 'https://game.example.com' });
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('fetch', fetchAccount.mockReset());
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function seedSession(key: string, owner: string, token: string, lifetime = 60_000) {
  localStorage.setItem(key, JSON.stringify({ owner, token, expiresAt: Date.now() + lifetime }));
}

test.each(['delete', 'alias', 'sign out'])('rejects a stale %s control before sending any request', async action => {
  const key = new PlayerAccount(config).rankedNamespace;
  seedSession(key, originalOwner, 'first.fixture.token');
  const originalTab = new PlayerAccount(config);
  const revision = originalTab.sessionRevision;
  seedSession(key, nextOwner, 'next.fixture.token');

  // The storage write is visible while the original tab still has the old controls rendered.
  const mutate = action === 'delete' ? originalTab.deleteProfile(revision)
    : action === 'alias' ? originalTab.saveAlias('Old player', revision) : originalTab.signOut(revision);
  await expect(mutate).rejects.toMatchObject({ code: 'sessionEnded' });
  expect(fetchAccount).not.toHaveBeenCalled();
  expect(originalTab.rankedOwner).toBe(nextOwner);
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ owner: nextOwner });
});

test('shares the expired capture owner without authorizing private reads', async () => {
  const key = new PlayerAccount(config).rankedNamespace;
  seedSession(key, originalOwner, 'first.fixture.token', 1000);
  const first = new PlayerAccount(config);
  const second = new PlayerAccount(config);

  vi.advanceTimersByTime(1000);
  const reloaded = new PlayerAccount(config);
  for (const tab of [first, second, reloaded]) {
    expect(tab.canConnect).toBe(false);
    expect(tab.rankedOwner).toBeUndefined();
    expect(tab.expiredRankedOwner).toBe(originalOwner);
    await expect(tab.personalDungeonRecords(originalOwner)).rejects.toMatchObject({ code: 'sessionEnded' });
  }
  expect(fetchAccount).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ expiredOwner: originalOwner });
});

function jwt(signature: string, subject = originalOwner) {
  const claims = { iss: `${config.provider}/auth/v1`, sub: subject, session_id: login };
  return `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`;
}

function seedRenewable(age: number, accessLifetime = -1000) {
  const key = new PlayerAccount(config).rankedNamespace;
  localStorage.setItem(key, JSON.stringify({ owner: originalOwner, token: jwt('initial'),
    expiresAt: Date.now() + accessLifetime, renewal: { id: login, token: 'initial-refresh', until: Date.now() + 30 * day - age } }));
  return key;
}

function rotation(subject?: string) {
  return Response.json({ access_token: jwt('rotated', subject), refresh_token: 'rotated-refresh', expires_in: 3600 });
}

test('renews expired access on app visits and shares a single rotation across concurrent tabs', async () => {
  const key = seedRenewable(29 * day);
  fetchAccount.mockImplementation(async input => String(input) === refreshUrl ? rotation() : Response.json({ id: originalOwner, alias: 'Original' }));
  const first = new PlayerAccount(config);
  const second = new PlayerAccount(config);
  expect(first.expiredRankedOwner).toBe(originalOwner);
  await vi.advanceTimersByTimeAsync(0);
  window.dispatchEvent(Object.assign(new Event('storage'), { key }));
  expect(first.rankedOwner).toBe(originalOwner);
  expect(second.rankedOwner).toBe(originalOwner);
  expect(requestsTo(refreshUrl)).toHaveLength(1);
  expect(JSON.parse(requestsTo(refreshUrl)[0][1]?.body as string)).toEqual({ refresh_token: 'initial-refresh' });
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ token: jwt('rotated'),
    expiresAt: Date.now() + 3_600_000, renewal: { token: 'rotated-refresh', until: Date.now() + 30 * day } });
});

test('does not contact the provider at the 30-day inactivity boundary', async () => {
  const key = seedRenewable(30 * day, 1000);
  const account = new PlayerAccount(config);
  await vi.advanceTimersByTimeAsync(0);
  expect(account.canConnect).toBe(false);
  expect(account.expiredRankedOwner).toBe(originalOwner);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ expiredOwner: originalOwner });
  expect(fetchAccount).not.toHaveBeenCalled();
});

test('an offline visit and temporary refresh failure preserve the same credentials until reconnect', async () => {
  const key = seedRenewable(5 * day);
  const before = localStorage.getItem(key);
  vi.stubGlobal('navigator', { ...navigator, onLine: false });
  const account = new PlayerAccount(config);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchAccount).not.toHaveBeenCalled();
  expect(account.rankedOwner).toBeUndefined();
  expect(account.expiredRankedOwner).toBe(originalOwner);
  vi.stubGlobal('navigator', { ...navigator, onLine: true });
  fetchAccount.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0);
  expect(localStorage.getItem(key)).toBe(before);
  expect(account.canConnect).toBe(true);

  fetchAccount.mockResolvedValueOnce(rotation()).mockResolvedValueOnce(Response.json({}, { status: 503 }));
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0);
  expect(account.rankedOwner).toBe(originalOwner);
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ renewal: { token: 'rotated-refresh' } });
});

test.each(['signed out', 'switched accounts'])('discards a refresh result after another tab has %s', async action => {
  const key = seedRenewable(5 * day, 60_000);
  let finishRefresh!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finishRefresh = resolve; });
  fetchAccount.mockImplementation(async input => String(input) === refreshUrl ? pending : new Response(null, { status: 204 }));
  const returning = new PlayerAccount(config);
  const settings = new PlayerAccount(config);
  await vi.advanceTimersByTimeAsync(0);
  expect(requestsTo(refreshUrl)).toHaveLength(1);
  await settings.signOut(settings.sessionRevision);
  if (action === 'switched accounts') seedSession(key, nextOwner, 'next.fixture.token');
  const afterSignOut = localStorage.getItem(key);
  finishRefresh(rotation());
  await vi.advanceTimersByTimeAsync(0);
  expect(localStorage.getItem(key)).toBe(afterSignOut);
  expect(returning.rankedOwner).toBe(action === 'switched accounts' ? nextOwner : undefined);
  expect(requestsTo(refreshUrl)).toHaveLength(1);
});

test.each(['provider revocation', 'leaderboard revocation', 'different provider identity'])('%s requires a new email link', async reason => {
  const key = seedRenewable(day);
  fetchAccount.mockResolvedValueOnce(reason === 'provider revocation'
    ? Response.json({ error_code: 'refresh_token_not_found' }, { status: 400 })
    : rotation(reason === 'different provider identity' ? nextOwner : originalOwner));
  if (reason === 'leaderboard revocation') fetchAccount.mockResolvedValueOnce(new Response(null, { status: 401 }));
  const account = new PlayerAccount(config);
  await vi.advanceTimersByTimeAsync(0);
  expect(account.canConnect).toBe(false);
  expect(account.expiredRankedOwner).toBe(originalOwner);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ expiredOwner: originalOwner });
});

test('a different leaderboard environment does not read or renew the session', async () => {
  seedRenewable(day);
  const staging = new PlayerAccount({ ...config, api: 'https://staging.example.com' });
  await vi.advanceTimersByTimeAsync(0);
  expect(staging.canConnect).toBe(false);
  expect(fetchAccount).not.toHaveBeenCalled();
});

test('recoverAccess waits for delayed rotation instead of treating the login as signed out', async () => {
  seedRenewable(day);
  let finish!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { finish = resolve; });
  fetchAccount.mockImplementation(async input => String(input) === refreshUrl ? delayed : Response.json({ id: originalOwner, alias: 'Original' }));
  const account = new PlayerAccount(config);
  const recovery = account.recoverAccess();
  let completed = false;
  void recovery.then(() => { completed = true; });
  await vi.advanceTimersByTimeAsync(0);
  expect(account.canConnect).toBe(true);
  expect(account.expiresAt).toBeUndefined();
  expect(completed).toBe(false);
  finish(rotation());
  await recovery;
  expect(account.rankedOwner).toBe(originalOwner);
  expect(requestsTo(refreshUrl)).toHaveLength(1);
});


function transactionalStorage(initial: string, abort = false) {
  let committed = initial;
  vi.stubGlobal('indexedDB', {});
  vi.mocked(changeStoredSession).mockImplementation(async (_key, change) => {
    let next = committed;
    const result = change(committed, value => { next = value; });
    if (abort && next !== committed) throw new Error('transaction aborted');
    committed = next;
    return result;
  });
  return () => committed;
}

test('startup reconciles a stale local mirror against a committed sign-out', async () => {
  const key = new PlayerAccount(config).rankedNamespace;
  seedSession(key, originalOwner, 'first.fixture.token');
  transactionalStorage(JSON.stringify({ storeVersion: 2 }));
  const account = new PlayerAccount(config);
  expect(account.rankedOwner).toBeUndefined();
  await account.ready();
  expect(account.canConnect).toBe(false);
  expect(account.rankedOwner).toBeUndefined();
  expect(fetchAccount).not.toHaveBeenCalled();
});

test('an obsolete fallback marker cannot replace a newer committed session', async () => {
  const key = new PlayerAccount(config).rankedNamespace;
  localStorage.setItem(key + ':fallback', JSON.stringify({ storeVersion: 2 }));
  const committed = JSON.stringify({ storeVersion: 3, owner: nextOwner, token: 'next.fixture.token', expiresAt: Date.now() + 60_000 });
  const read = transactionalStorage(committed);
  const account = new PlayerAccount(config);
  await account.ready();
  expect(account.rankedOwner).toBe(nextOwner);
  expect(read()).toBe(committed);
});

test('aborted sign-out does not publish an uncommitted tombstone', async () => {
  const key = new PlayerAccount(config).rankedNamespace;
  const committed = JSON.stringify({ storeVersion: 1, owner: originalOwner, token: 'first.fixture.token', expiresAt: Date.now() + 60_000 });
  localStorage.setItem(key, committed);
  const read = transactionalStorage(committed, true);
  const account = new PlayerAccount(config);
  await account.ready();
  await expect(account.signOut(account.sessionRevision)).rejects.toThrow('transaction aborted');
  expect(account.rankedOwner).toBe(originalOwner);
  expect(localStorage.getItem(key)).toBe(committed);
  expect(read()).toBe(committed);
  expect(fetchAccount).not.toHaveBeenCalled();
});
