import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PlayerAccount } from '../../src/accounts/playerAccount';

const config = { api: 'https://api.example.com', provider: 'https://auth.example.com', key: 'sb_publishable_fixture' };
const originalOwner = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const nextOwner = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function storage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
}

const fetchAccount = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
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
