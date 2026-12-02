import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountReturnUrl, allowedAccountReturnUrl, isAllowedAuthRedirectOrigin,
} from '../../src/accounts/links';
import { AccountError, PlayerAccount } from '../../src/accounts/playerAccount';

afterEach(() => vi.unstubAllGlobals());

describe('auth redirect origin allowlist', () => {
  it('allows production, staging, and HTTP loopback origins', () => {
    expect(isAllowedAuthRedirectOrigin('https://tactics-guru-v2.pages.dev')).toBe(true);
    expect(isAllowedAuthRedirectOrigin('https://leaderboard-staging.tactics-guru-v2.pages.dev')).toBe(true);
    for (const origin of ['http://127.0.0.1:4175', 'http://localhost:5173', 'http://[::1]:4173']) {
      expect(isAllowedAuthRedirectOrigin(origin)).toBe(true);
    }
  });

  it('rejects other Pages previews, http hosted origins, and non-origins', () => {
    for (const origin of [
      'https://other-branch.tactics-guru-v2.pages.dev',
      'http://tactics-guru-v2.pages.dev',
      'https://tactics-guru-v2.pages.dev/',
      'https://tactics-guru-v2.pages.dev/?account=verify',
      'https://evil.example',
      'https://tactics-guru-v2.pages.dev.evil.example',
      'file://tactics-guru-v2.pages.dev',
      '',
    ]) expect(isAllowedAuthRedirectOrigin(origin)).toBe(false);
  });
});

describe('account return URL', () => {
  it('builds ?account=verify on the requesting origin and path', () => {
    expect(accountReturnUrl('https://tactics-guru-v2.pages.dev', '/').href)
      .toBe('https://tactics-guru-v2.pages.dev/?account=verify');
    expect(accountReturnUrl('https://leaderboard-staging.tactics-guru-v2.pages.dev', '/').href)
      .toBe('https://leaderboard-staging.tactics-guru-v2.pages.dev/?account=verify');
    expect(accountReturnUrl('http://127.0.0.1:4175', '/account-fixture/').href)
      .toBe('http://127.0.0.1:4175/account-fixture/?account=verify');
  });

  it('uses location.origin when it is allowlisted and refuses other origins', () => {
    vi.stubGlobal('location', { origin: 'https://tactics-guru-v2.pages.dev' });
    expect(allowedAccountReturnUrl()?.href).toBe('https://tactics-guru-v2.pages.dev/?account=verify');
    expect(allowedAccountReturnUrl('https://leaderboard-staging.tactics-guru-v2.pages.dev')?.href)
      .toBe('https://leaderboard-staging.tactics-guru-v2.pages.dev/?account=verify');
    expect(allowedAccountReturnUrl('https://other-branch.tactics-guru-v2.pages.dev')).toBeUndefined();
  });
});

describe('sendLink redirect_to', () => {
  function storage() {
    return { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() };
  }

  function account(origin: string, fetchImpl: typeof fetch) {
    vi.stubGlobal('location', { origin });
    vi.stubGlobal('sessionStorage', storage());
    vi.stubGlobal('localStorage', storage());
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => { bytes.fill(1); return bytes; },
      subtle: { digest: async () => new Uint8Array(32) },
    });
    vi.stubGlobal('fetch', fetchImpl);
    return new PlayerAccount({
      api: 'https://api.example.test', provider: 'https://auth.example.test', key: 'sb_publishable_test',
    });
  }

  it('sends redirect_to from the current allowlisted origin', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 200 }));
    await account('https://tactics-guru-v2.pages.dev', request).sendLink('qa@example.invalid');
    expect(new URL(String(request.mock.calls[0][0])).searchParams.get('redirect_to'))
      .toBe('https://tactics-guru-v2.pages.dev/?account=verify');
  });

  it('does not request a link from a host outside the allowlist', async () => {
    const request = vi.fn<typeof fetch>();
    await expect(account('https://other-branch.tactics-guru-v2.pages.dev', request).sendLink('qa@example.invalid'))
      .rejects.toEqual(new AccountError('sendFailed'));
    expect(request).not.toHaveBeenCalled();
  });
});
