import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { productionFeatBoard } from '../../src/domain/rankedDungeonVersions';
import { createDungeonStandingsReader, createPlayerAccount, PlayerAccount } from '../../src/accounts/playerAccount';
import { encodeAccountInventory } from '../../src/domain/accountInventory';
import { ACCOUNT_INVENTORY_KEYS, GUEST_TRANSFER_KEY } from '../../src/persistence/accountStorage';
import { accountReturnUrl } from '../../src/accounts/links';
import { changeStoredSession, sessionStorageTimeout } from '../../src/accounts/sessionStore';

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

const committed = new Map<string, string>();
const sessionKey = () => `tactics-guru:account:${config.provider}:${accountReturnUrl().pathname}:${config.api}:session`;
let storeOffline = false;
let abortWrites = false;

const fetchAccount = vi.fn<typeof fetch>();
const requestsTo = (url: string) => fetchAccount.mock.calls.filter(([input]) => String(input) === url);

beforeEach(() => {
  vi.useFakeTimers();
  committed.clear();
  storeOffline = abortWrites = false;
  vi.mocked(changeStoredSession).mockImplementation(async (key, change) => {
    if (storeOffline) throw new Error('storage unavailable');
    let next = committed.get(key);
    const result = change(next, value => { next = value; });
    if (abortWrites && next !== committed.get(key)) throw new Error('transaction aborted');
    if (next !== undefined) committed.set(key, next);
    return result;
  });
  const locks = new Map<string, Promise<unknown>>();
  vi.stubGlobal('navigator', { onLine: true, locks: {
    request<T>(name: string, ...rest: [{ signal: AbortSignal }, () => T] | [() => T]) {
      const [options, callback] = rest.length === 2 ? rest : [undefined, rest[0]];
      const next = (locks.get(name) ?? Promise.resolve()).then(() => {
        if (options?.signal.aborted) throw new Error('aborted');
        return callback();
      });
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
  vi.unstubAllEnvs();
});

function seedSession(key: string, owner: string, token: string, lifetime = 60_000) {
  committed.set(key, JSON.stringify({ owner, token, expiresAt: Date.now() + lifetime }));
}

test.each(['delete', 'alias', 'sign out'])('rejects a stale %s control before sending any request', async action => {
  const key = sessionKey();
  seedSession(key, originalOwner, 'first.fixture.token');
  const originalTab = new PlayerAccount(config);
  await originalTab.ready();
  const revision = originalTab.sessionRevision;
  seedSession(key, nextOwner, 'next.fixture.token');

  // The storage write is visible while the original tab still has the old controls rendered.
  const mutate = action === 'delete' ? originalTab.deleteProfile(revision)
    : action === 'alias' ? originalTab.saveAlias('Old player', revision) : originalTab.signOut(revision);
  await expect(mutate).rejects.toMatchObject({ code: 'sessionEnded' });
  expect(fetchAccount).not.toHaveBeenCalled();
  expect(originalTab.rankedOwner).toBe(nextOwner);
  expect(JSON.parse(committed.get(key)!)).toMatchObject({ owner: nextOwner });
});

test('shares the expired capture owner without authorizing private reads', async () => {
  const key = sessionKey();
  seedSession(key, originalOwner, 'first.fixture.token', 1000);
  const first = new PlayerAccount(config);
  const second = new PlayerAccount(config);

  await Promise.all([first.ready(), second.ready()]);
  await vi.advanceTimersByTimeAsync(1000);
  const reloaded = new PlayerAccount(config);
  await reloaded.ready();
  for (const tab of [first, second, reloaded]) {
    expect(tab.canConnect).toBe(false);
    expect(tab.rankedOwner).toBeUndefined();
    expect(tab.expiredRankedOwner).toBe(originalOwner);
    await expect(tab.personalDungeonRecords(originalOwner)).rejects.toMatchObject({ code: 'sessionEnded' });
  }
  expect(fetchAccount).not.toHaveBeenCalled();
  expect(JSON.parse(committed.get(key)!)).toEqual({ expiredOwner: originalOwner });
});

function jwt(signature: string, subject = originalOwner) {
  const claims = { iss: `${config.provider}/auth/v1`, sub: subject, session_id: login };
  return `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`;
}

function seedRenewable(age: number, accessLifetime = -1000) {
  const key = sessionKey();
  committed.set(key, JSON.stringify({ owner: originalOwner, token: jwt('initial'),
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
  await Promise.all([first.ready(), second.ready()]);
  await vi.advanceTimersByTimeAsync(0);
  window.dispatchEvent(Object.assign(new Event('storage'), { key: key + ':changed' }));
  await vi.advanceTimersByTimeAsync(0);
  expect(first.rankedOwner).toBe(originalOwner);
  expect(second.rankedOwner).toBe(originalOwner);
  expect(requestsTo(refreshUrl)).toHaveLength(1);
  expect(JSON.parse(requestsTo(refreshUrl)[0][1]?.body as string)).toEqual({ refresh_token: 'initial-refresh' });
  expect(JSON.parse(committed.get(key)!)).toMatchObject({ token: jwt('rotated'),
    expiresAt: Date.now() + 3_600_000, renewal: { token: 'rotated-refresh', until: Date.now() + 30 * day } });
});

test('does not contact the provider at the 30-day inactivity boundary', async () => {
  const key = seedRenewable(30 * day, 1000);
  const account = new PlayerAccount(config);
  await vi.advanceTimersByTimeAsync(0);
  expect(account.canConnect).toBe(false);
  expect(account.expiredRankedOwner).toBe(originalOwner);
  expect(JSON.parse(committed.get(key)!)).toEqual({ expiredOwner: originalOwner });
  expect(fetchAccount).not.toHaveBeenCalled();
});

test('an offline visit and temporary refresh failure preserve the same credentials until reconnect', async () => {
  const key = seedRenewable(5 * day);
  const before = committed.get(key);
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
  expect(committed.get(key)).toBe(before);
  expect(account.canConnect).toBe(true);

  fetchAccount.mockResolvedValueOnce(rotation()).mockResolvedValueOnce(Response.json({}, { status: 503 }));
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0);
  expect(account.rankedOwner).toBe(originalOwner);
  expect(JSON.parse(committed.get(key)!)).toMatchObject({ renewal: { token: 'rotated-refresh' } });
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
  const afterSignOut = committed.get(key);
  finishRefresh(rotation());
  await vi.advanceTimersByTimeAsync(0);
  expect(committed.get(key)).toBe(afterSignOut);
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
  expect(JSON.parse(committed.get(key)!)).toEqual({ expiredOwner: originalOwner });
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


test('startup ignores stale local credentials after a committed sign-out', async () => {
  const key = sessionKey();
  localStorage.setItem(key, JSON.stringify({ owner: originalOwner, token: 'first.fixture.token', expiresAt: Date.now() + 60_000 }));
  committed.set(key, 'null');
  const account = new PlayerAccount(config);
  expect(account.rankedOwner).toBeUndefined();
  await account.ready();
  expect(account.canConnect).toBe(false);
  expect(account.rankedOwner).toBeUndefined();
  expect(fetchAccount).not.toHaveBeenCalled();
});

test('obsolete fallback records never override IndexedDB', async () => {
  const key = sessionKey();
  localStorage.setItem(key + ':fallback', JSON.stringify({ storeVersion: 999 }));
  seedSession(key, nextOwner, 'next.fixture.token');
  const before = committed.get(key);
  const account = new PlayerAccount(config);
  await account.ready();
  expect(account.rankedOwner).toBe(nextOwner);
  expect(committed.get(key)).toBe(before);
});

test('a failed transaction cannot publish a sign-out or write competing credentials', async () => {
  const key = sessionKey();
  seedSession(key, originalOwner, 'first.fixture.token');
  const before = committed.get(key);
  const account = new PlayerAccount(config);
  await account.ready();
  abortWrites = true;
  await expect(account.signOut(account.sessionRevision)).rejects.toMatchObject({ code: 'sessionStorageUnavailable' });
  expect(account.sessionUnavailable).toBe(true);
  expect(account.rankedOwner).toBeUndefined();
  expect(committed.get(key)).toBe(before);
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem(key + ':fallback')).toBeNull();
  expect(fetchAccount).not.toHaveBeenCalled();
  abortWrites = false;
  await account.recheckSession();
  expect(account.rankedOwner).toBe(originalOwner);
});

test('an unavailable authority is not a signed-out session and does not send sign-in requests', async () => {
  const key = sessionKey();
  seedSession(key, originalOwner, 'first.fixture.token');
  storeOffline = true;
  const account = new PlayerAccount(config);
  await account.ready();
  expect(account.sessionUnavailable).toBe(true);
  expect(account.rankedOwner).toBeUndefined();
  await expect(account.sendLink('player@example.invalid')).rejects.toMatchObject({ code: 'sessionStorageUnavailable' });
  expect(fetchAccount).not.toHaveBeenCalled();
  expect(localStorage.getItem(key + ':fallback')).toBeNull();
  storeOffline = false;
  await account.recheckSession();
  expect(account.sessionUnavailable).toBe(false);
  expect(account.rankedOwner).toBe(originalOwner);
});

test('legacy access credentials migrate once and cannot resurrect a committed sign-out', async () => {
  const key = sessionKey();
  const legacy = JSON.stringify({ owner: originalOwner, token: 'first.fixture.token', expiresAt: Date.now() + 60_000 });
  localStorage.setItem(key, legacy);
  fetchAccount.mockResolvedValue(new Response(null, { status: 204 }));
  const account = new PlayerAccount(config);
  await account.ready();
  expect(account.rankedOwner).toBe(originalOwner);
  expect(localStorage.getItem(key)).toBeNull();
  await account.signOut(account.sessionRevision);
  localStorage.setItem(key, legacy);
  const reopened = new PlayerAccount(config);
  await reopened.ready();
  expect(reopened.canConnect).toBe(false);
  expect(committed.get(key)).toBe('null');
});


test('initialization times out waiting for a lock and ignores a late lock callback', async () => {
  const key = sessionKey();
  seedSession(key, originalOwner, 'first.fixture.token');
  let grant!: () => Promise<unknown>;
  vi.stubGlobal('navigator', { onLine: true, locks: {
    request(_name: string, _options: { signal: AbortSignal }, callback: () => Promise<unknown>) {
      grant = callback;
      return new Promise(() => {});
    },
  } });
  const account = new PlayerAccount(config);
  await vi.advanceTimersByTimeAsync(sessionStorageTimeout);
  await account.ready();
  expect(account.sessionUnavailable).toBe(true);
  expect(account.rankedOwner).toBeUndefined();
  await expect(grant()).rejects.toMatchObject({ code: 'sessionStorageUnavailable' });
  expect(account.rankedOwner).toBeUndefined();
  expect(fetchAccount).not.toHaveBeenCalled();
});

test.each(['localStorage', 'sessionStorage'] as const)('failed legacy %s read never commits a signed-out tombstone', async source => {
  const key = sessionKey();
  const legacy = JSON.stringify({ owner: originalOwner, token: 'first.fixture.token', expiresAt: Date.now() + 60_000 });
  const target = source === 'localStorage' ? localStorage : sessionStorage;
  target.setItem(key, legacy);
  if (source === 'sessionStorage') target.setItem(key + ':ranked-owner', originalOwner);
  const read = target.getItem.bind(target);
  const spy = vi.spyOn(target, 'getItem').mockImplementation(() => { throw new Error('temporary storage failure'); });
  const account = new PlayerAccount(config);
  await account.ready();
  expect(account.sessionUnavailable).toBe(true);
  expect(committed.has(key)).toBe(false);
  spy.mockRestore();
  expect(read(key)).toBe(legacy);
  await account.recheckSession();
  expect(account.sessionUnavailable).toBe(false);
  expect(account.rankedOwner).toBe(originalOwner);
});


test.each(['throws', 'rejects'] as const)('initialization exposes unavailable storage when Web Lock acquisition %s', async mode => {
  const key = sessionKey();
  seedSession(key, originalOwner, 'first.fixture.token');
  const before = committed.get(key);
  const healthyNavigator = navigator;
  vi.stubGlobal('navigator', { onLine: true, locks: {
    request() {
      const error = new Error('Web Locks unavailable');
      if (mode === 'throws') throw error;
      return Promise.reject(error);
    },
  } });
  const account = new PlayerAccount(config);
  await account.ready();
  expect(account.sessionUnavailable).toBe(true);
  expect(account.canConnect).toBe(false);
  expect(account.rankedOwner).toBeUndefined();
  await expect(account.sendLink('player@example.invalid')).rejects.toMatchObject({ code: 'sessionStorageUnavailable' });
  expect(committed.get(key)).toBe(before);
  expect(fetchAccount).not.toHaveBeenCalled();
  vi.stubGlobal('navigator', healthyNavigator);
  await account.recheckSession();
  expect(account.sessionUnavailable).toBe(false);
  expect(account.rankedOwner).toBe(originalOwner);
});

test('a stale revision rejected inside an acquired lock is not a storage failure', async () => {
  const key = sessionKey();
  seedSession(key, originalOwner, 'first.fixture.token');
  const account = new PlayerAccount(config);
  await account.ready();
  const revision = account.sessionRevision;
  seedSession(key, nextOwner, 'next.fixture.token');
  await expect(account.signOut(revision)).rejects.toMatchObject({ code: 'sessionEnded' });
  expect(account.sessionUnavailable).toBe(false);
  expect(account.rankedOwner).toBe(nextOwner);
  expect(fetchAccount).not.toHaveBeenCalled();
});

const guestItems = encodeAccountInventory({ materials: [{ materialId: 'material:arcane-dust', quantity: 6 }], dungeons: [] })!;
const inventoryUrl = `${config.api}/leaderboard/account/inventory`;
const archive = (owner: string) => localStorage.getItem(`${GUEST_TRANSFER_KEY}:guest:${sessionKey()}:${owner}`);
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

test.each([undefined, 'true'])('sends guest items to a profile only when the build enables it (%s)', async enabled => {
  vi.stubEnv('VITE_LEADERBOARD_API_ORIGIN', config.api);
  vi.stubEnv('VITE_LEADERBOARD_SUPABASE_URL', config.provider);
  vi.stubEnv('VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY', config.key);
  vi.stubEnv('VITE_LEADERBOARD_INVENTORY', enabled);
  seedSession(sessionKey(), originalOwner, 'original.session.token');
  localStorage.setItem(ACCOUNT_INVENTORY_KEYS.primary, guestItems);
  fetchAccount.mockImplementation(async () => reply(404, { error: 'notFound' }));
  const account = createPlayerAccount(true)!;
  await account.ready();
  expect(await account.syncInventory(originalOwner)).toBe(!enabled);
  expect(account.profileInventory() === null).toBe(!enabled);
  expect(requestsTo(inventoryUrl)).toHaveLength(enabled ? 1 : 0);
  expect(localStorage.getItem(ACCOUNT_INVENTORY_KEYS.primary)).toBe(guestItems);
});

test('a disabled build parks an interrupted import for its original owner and reopens guest storage', async () => {
  vi.stubEnv('VITE_LEADERBOARD_API_ORIGIN', config.api);
  vi.stubEnv('VITE_LEADERBOARD_SUPABASE_URL', config.provider);
  vi.stubEnv('VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY', config.key);
  vi.stubEnv('VITE_LEADERBOARD_INVENTORY', undefined);
  seedSession(sessionKey(), originalOwner, 'original.session.token');
  localStorage.setItem(ACCOUNT_INVENTORY_KEYS.primary, guestItems);
  fetchAccount.mockImplementation(async () => reply(503, {}));
  const original = new PlayerAccount(config, true);
  await original.ready();
  expect(await original.syncInventory(originalOwner)).toBe(false);
  const { id } = JSON.parse(localStorage.getItem(GUEST_TRANSFER_KEY)!);
  committed.set(sessionKey(), 'null');
  const identityOnly = createPlayerAccount()!;
  await identityOnly.ready();
  expect(localStorage.getItem(GUEST_TRANSFER_KEY)).not.toBeNull();
  const disabled = createPlayerAccount(true)!;
  await disabled.ready();
  await vi.waitFor(() => expect(localStorage.getItem(GUEST_TRANSFER_KEY)).toBeNull());
  expect(archive(nextOwner)).toBeNull();
  expect(JSON.parse(archive(originalOwner)!)).toEqual([{ id, snapshot: guestItems }]);
  expect(localStorage.getItem(ACCOUNT_INVENTORY_KEYS.primary)).toBeNull();
  expect(requestsTo(inventoryUrl)).toHaveLength(1);
  seedSession(sessionKey(), originalOwner, 'restored.session.token');
  fetchAccount.mockImplementation(async () => reply(200, { ok: true, owner: originalOwner, repeated: true, envelope: guestItems }));
  const restored = new PlayerAccount(config, true);
  await restored.ready();
  expect(await restored.syncInventory(originalOwner)).toBe(true);
  expect(JSON.parse(String(requestsTo(inventoryUrl).at(-1)![1]!.body))).toMatchObject({ id, snapshot: guestItems });
  expect(archive(originalOwner)).toBeNull();
});

test('a failed inventory transfer does not stop a ranked start', async () => {
  seedSession(sessionKey(), originalOwner, 'original.session.token');
  localStorage.setItem(ACCOUNT_INVENTORY_KEYS.primary, guestItems);
  fetchAccount.mockImplementation(async input => String(input) === inventoryUrl ? reply(404, { error: 'notFound' })
    : reply(503, { error: 'admissionsClosed' }));
  const account = new PlayerAccount(config, true);
  await account.ready();
  await expect(account.startRankedDungeon(originalOwner, 'start')).rejects.toMatchObject({ code: 'admissionsClosed' });
  expect(requestsTo(inventoryUrl)).toHaveLength(1);
  expect(account.inventoryNeedsRetry).toBe(true);
});

test('an expired session sets an unfinished transfer aside for its owner', async () => {
  seedSession(sessionKey(), originalOwner, 'original.session.token');
  localStorage.setItem(ACCOUNT_INVENTORY_KEYS.primary, guestItems);
  fetchAccount.mockRejectedValue(new TypeError('offline'));
  const account = new PlayerAccount(config, true);
  await account.ready();
  expect(await account.syncInventory(originalOwner)).toBe(false);
  expect(localStorage.getItem(GUEST_TRANSFER_KEY)).not.toBeNull();
  await vi.advanceTimersByTimeAsync(60_001);
  await vi.waitFor(() => expect(localStorage.getItem(GUEST_TRANSFER_KEY)).toBeNull());
  expect(localStorage.getItem(ACCOUNT_INVENTORY_KEYS.primary)).toBeNull();
  expect(JSON.parse(archive(originalOwner)!)).toMatchObject([{ snapshot: guestItems }]);
});

test('signing out from a stale tab leaves the next player\'s guest items alone', async () => {
  seedSession(sessionKey(), originalOwner, 'original.session.token');
  const stale = new PlayerAccount(config, true);
  await stale.ready();
  const revision = stale.sessionRevision;
  // Another tab changed players. This one has not heard about it.
  seedSession(sessionKey(), nextOwner, 'next.session.token');
  localStorage.setItem(ACCOUNT_INVENTORY_KEYS.primary, guestItems);
  await expect(stale.signOut(revision)).rejects.toMatchObject({ code: 'sessionEnded' });
  expect(localStorage.getItem(ACCOUNT_INVENTORY_KEYS.primary)).toBe(guestItems);
  expect(archive(originalOwner)).toBeNull();
  expect(fetchAccount).not.toHaveBeenCalled();
});

test('opening Materials in a stale tab leaves guest items for the player who is signed in', async () => {
  seedSession(sessionKey(), originalOwner, 'original.session.token');
  const stale = new PlayerAccount(config, true);
  await stale.ready();
  const materials = stale.profileInventory()!;
  seedSession(sessionKey(), nextOwner, 'next.session.token');
  localStorage.setItem(ACCOUNT_INVENTORY_KEYS.primary, guestItems);
  fetchAccount.mockImplementation(async (_input, init) => {
    const { owner } = JSON.parse(String(init?.body));
    return reply(200, { ok: true, repeated: false, owner, envelope: guestItems });
  });
  expect(await materials.load()).toMatchObject({ ok: false });
  expect(localStorage.getItem(GUEST_TRANSFER_KEY)).toBeNull();
  expect(localStorage.getItem(ACCOUNT_INVENTORY_KEYS.primary)).toBe(guestItems);
  expect(fetchAccount).not.toHaveBeenCalled();

  const next = new PlayerAccount(config, true);
  await next.ready();
  expect(await next.syncInventory(nextOwner)).toBe(true);
  const imports = requestsTo(inventoryUrl).map(([, init]) => JSON.parse(String(init?.body)));
  expect(imports).toMatchObject([{ type: 'merge', owner: nextOwner, snapshot: guestItems }]);
  expect(localStorage.getItem(ACCOUNT_INVENTORY_KEYS.primary)).toBeNull();
  expect(archive(originalOwner)).toBeNull();
});

test('a ranked trade waits longer than the API may take to replay the run', async () => {
  seedSession(sessionKey(), originalOwner, 'original.session.token');
  fetchAccount.mockImplementation(async () => reply(200, { ok: true }));
  const account = new PlayerAccount(config);
  await account.ready();
  const waits = vi.spyOn(AbortSignal, 'timeout');
  await account.rankedShop(originalOwner, login);
  await account.rankedShop(originalOwner, login, '{}');
  const [load, trade] = waits.mock.calls.map(([wait]) => wait);
  waits.mockRestore();
  expect(load).toBeLessThan(10_000);
  expect(trade).toBeGreaterThan(30_000);
});

test('D1 standings retain same-origin access cookies for the current and selected boards', async () => {
  vi.stubEnv('VITE_D1_ACCOUNT_ORIGIN', location.origin);
  vi.stubEnv('BASE_URL', '/');
  const { id, scoringVersion } = productionFeatBoard;
  const board = { rulesets: [id], ruleset: { id, scoringVersion },
    rows: [{ alias: 'Finch', rank: 1, floorsCleared: 0, battlesWon: 2 }] };
  const read = createDungeonStandingsReader()!;
  for (const selected of [undefined, id]) {
    fetchAccount.mockResolvedValueOnce(reply(200, board));
    expect(await read(selected)).toEqual(board);
    const [url, init] = fetchAccount.mock.calls.at(-1)!;
    expect(String(url)).toBe(location.origin + '/leaderboard/standings' + (selected ? '?ruleset=' + id : ''));
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', redirect: 'error',
      cache: 'no-store', referrerPolicy: 'no-referrer' });
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
  }
});

test('legacy public standings still omit credentials even on the same origin', async () => {
  vi.stubEnv('VITE_D1_ACCOUNT_ORIGIN', '');
  vi.stubEnv('VITE_LEADERBOARD_API_ORIGIN', location.origin);
  fetchAccount.mockResolvedValueOnce(reply(200, { ruleset: null, rows: [] }));
  await createDungeonStandingsReader()!();
  expect(fetchAccount.mock.calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'error' });
});

test('a mismatched D1 build cannot fall back to a configured production bearer or standings origin', () => {
  vi.stubEnv('VITE_D1_ACCOUNT_ORIGIN', 'https://stage.example.com');
  vi.stubEnv('VITE_LEADERBOARD_API_ORIGIN', config.api);
  vi.stubEnv('VITE_LEADERBOARD_SUPABASE_URL', config.provider);
  vi.stubEnv('VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY', config.key);
  expect(createPlayerAccount(true)).toBeUndefined();
  expect(createDungeonStandingsReader()).toBeUndefined();
  expect(fetchAccount).not.toHaveBeenCalled();
});

test('the cookie account shares ranked validation and sends raw replay bytes only for the verified owner', async () => {
  vi.stubEnv('VITE_D1_ACCOUNT_ORIGIN', location.origin);
  vi.stubEnv('BASE_URL', '/');
  vi.stubEnv('VITE_LEADERBOARD_INVENTORY', 'true');
  const runId = 'dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const board = { ...productionFeatBoard, opensAt: 1, closesAt: 3, finishBy: 4 };
  const attempt = { playerId: originalOwner, runId, seed: 10, status: 'open', createdAt: 2, rulesetId: board.id, ruleset: board };
  const session = (id: string) => reply(200, { user: { id, emailVerified: true }, expiresAt: new Date(Date.now() + day) });
  const profile = (id: string) => reply(200, { id, alias: 'Finch' });
  fetchAccount.mockResolvedValueOnce(session(login)).mockResolvedValueOnce(profile(originalOwner))
    .mockResolvedValueOnce(reply(200, attempt)).mockResolvedValueOnce(reply(200, attempt))
    .mockResolvedValueOnce(reply(202, { runId, status: 'pending' }))
    .mockResolvedValueOnce(reply(200, { runId, status: 'verified' }));
  const account = createPlayerAccount(true)!;
  await account.ready();
  expect(account.rankedOwner).toBe(originalOwner);
  expect(account.profileInventory()).toBeNull();
  expect(account.rankedNamespace).not.toBe(sessionKey());
  expect(await account.startRankedDungeon(originalOwner, 'fresh')).toEqual(attempt);
  expect(await account.startRankedDungeon(originalOwner, 'fresh', 'recover')).toEqual(attempt);
  const replay = ' {"inputs":[]} ';
  expect(await account.rankedDungeonFinish(originalOwner, runId, replay)).toEqual({ runId, status: 'pending' });
  expect(await account.rankedDungeonFinish(originalOwner, runId)).toEqual({ runId, status: 'verified' });
  const calls = fetchAccount.mock.calls;
  expect(calls[4][1]?.body).toBe(replay);
  expect(calls.slice(2).map(([path]) => path)).toEqual(['attempts', 'attempts/recover',
    'attempts/' + runId + '/finish', 'attempts/' + runId + '/finish'].map(path => '/leaderboard/account/' + path));
  for (const [, init] of calls.slice(1)) {
    expect(init?.credentials).toBe('same-origin');
    const headers = new Headers(init?.headers);
    expect(headers.get('X-Expected-Auth-User')).toBe(login);
    expect(headers.has('Authorization')).toBe(false);
  }
  const revision = account.sessionRevision;
  fetchAccount.mockResolvedValueOnce(session(runId)).mockResolvedValueOnce(profile(nextOwner));
  await account.recheckSession();
  expect(account.rankedOwner).toBe(nextOwner);
  await expect(account.saveAlias('Stale', revision)).rejects.toMatchObject({ code: 'sessionEnded' });
  await expect(account.rankedDungeonFinish(originalOwner, runId, replay)).rejects.toMatchObject({ code: 'sessionEnded' });
  expect(fetchAccount).toHaveBeenCalledTimes(8);
});
