import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leaderboardAccess, leaderboardEnabled } from '../../src/accounts/leaderboardFlag';

describe('global leaderboard tester flag', () => {
  const request = vi.fn<typeof fetch>();
  const session = () => ({ rankedOwner: 'tester-profile', expiresAt: Date.now() + 60_000, sessionRevision: 1 });
  const response = (enabled: boolean) => Response.json({ flags: { 'global-leaderboard': { enabled } } });

  beforeEach(() => {
    vi.stubEnv('VITE_POSTHOG_ENABLED', 'true');
    vi.stubEnv('VITE_POSTHOG_HOST', 'https://us.i.posthog.com');
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test');
    vi.stubEnv('VITE_POSTHOG_DEV_OPT_IN', 'true');
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('location', { hostname: 'example.com' });
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('fetch', request);
    request.mockReset();
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('requests only this flag for the signed-in profile', async () => {
    request.mockResolvedValue(response(true));
    expect(await leaderboardEnabled(session())).toBe(true);
    const [url, init] = request.mock.calls[0];
    expect(url).toBe('https://us.i.posthog.com/flags/?v=2');
    expect(init?.credentials).toBe('omit');
    expect(JSON.parse(String(init?.body))).toEqual({
      token: 'phc_test', distinct_id: 'tester-profile', flag_keys_to_evaluate: ['global-leaderboard'],
    });
  });

  it('rejects disabled, missing, partial, and unavailable evaluations', async () => {
    request.mockResolvedValueOnce(response(false))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ errorsWhileComputingFlags: true, flags: { 'global-leaderboard': { enabled: true } } }))
      .mockRejectedValueOnce(new Error('offline'));
    for (let i = 0; i < 4; i++) expect(await leaderboardEnabled(session())).toBe(false);
  });

  it('distinguishes an explicitly disabled rollout from an unavailable access check', async () => {
    request.mockResolvedValueOnce(response(false))
      .mockResolvedValueOnce(Response.json({ errorsWhileComputingFlags: true, flags: {} }))
      .mockRejectedValueOnce(new Error('offline'));
    expect(await leaderboardAccess(session())).toBe('disabled');
    expect(await leaderboardAccess(session())).toBe('unavailable');
    expect(await leaderboardAccess(session())).toBe('unavailable');
  });

  it('discards a positive result after the account changes', async () => {
    const account = session();
    request.mockImplementation(async () => {
      account.rankedOwner = 'another-profile';
      return response(true);
    });
    expect(await leaderboardEnabled(account)).toBe(false);
  });

  it('keeps a result through rotation but discards it after signing in again', async () => {
    const account = session();
    request.mockImplementationOnce(async () => {
      account.expiresAt += 60_000;
      return response(true);
    }).mockImplementationOnce(async () => {
      account.sessionRevision++;
      return response(true);
    });
    expect(await leaderboardEnabled(account)).toBe(true);
    expect(await leaderboardEnabled(account)).toBe(false);
  });

  it('skips evaluation for guests, expired sessions and privacy opt-outs', async () => {
    expect(await leaderboardEnabled()).toBe(false);
    expect(await leaderboardEnabled({ ...session(), expiresAt: 1 })).toBe(false);
    vi.stubGlobal('navigator', { globalPrivacyControl: true });
    expect(await leaderboardEnabled(session())).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});
