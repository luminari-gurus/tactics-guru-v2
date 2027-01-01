// Local-only entry. Never selected by a production build flag or URL parameter.
import { AccountError, type PlayerProfile } from '../../src/accounts/playerAccount';
import { rankedIdPattern } from '../../src/domain/rankedDungeonAdmission';
import { GuestTransfer } from '../../src/persistence/guestTransfer';
import { mountPlayerAccount } from '../../src/ui/playerAccount';

const origin = 'https://game.invalid';
const base = '/leaderboard/account/';

async function request(path: string, method: string, body?: object, expected?: string) {
  const response = await fetch(path, {
    method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6500),
    headers: { ...(body && { 'Content-Type': 'application/json' }),
      ...(expected && { 'X-Expected-Auth-User': expected }) },
    body: JSON.stringify(body),
  });
  // A 202 may clear the cookie before its pending response body arrives.
  if (method === 'DELETE' && response.ok) return response.status;
  const data = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) throw new AccountError(response.status === 401 ? 'sessionEnded' : data?.error ?? 'unavailable');
  return data;
}

class CookieAccount {
  private user?: string;
  private listeners = new Set<(source: 'local' | 'shared') => void>();
  sessionRevision = 0;
  expiresAt: number | undefined;
  readonly inventoryNeedsRetry = false;
  readonly sessionUnavailable = false;
  get canConnect() { return !!this.user; }

  onSessionChanged(listener: (source: 'local' | 'shared') => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private replace(user?: string, expiresAt?: number) {
    this.expiresAt = expiresAt;
    if (this.user === user) return;
    this.user = user;
    this.loading = undefined;
    this.sessionRevision++;
    for (const listener of this.listeners) listener(user ? 'shared' : 'local');
  }

  async recheckSession() {
    const revision = this.sessionRevision;
    const data = await request('/api/auth/get-session', 'GET');
    if (revision !== this.sessionRevision) return;
    if (data === undefined) throw new AccountError('unavailable');
    const expiry = Date.parse(data?.expiresAt);
    if (data?.user?.emailVerified === true && rankedIdPattern.test(data.user.id) && expiry > Date.now())
      this.replace(data.user.id, expiry);
    else this.replace();
  }

  async sendLink(email: string) {
    await request('/api/auth/sign-in/magic-link', 'POST', { email, callbackURL: origin + '/?account=verify' });
  }

  async finishLink() {
    // Better Auth consumed the link before the redirect. No PKCE code or bearer is stored.
    await this.recheckSession();
    if (!this.user) throw new AccountError('invalidLink');
    return this.profile();
  }

  private async game(path: string, method: string, revision: number, body?: object) {
    if (!this.user || revision !== this.sessionRevision) throw new AccountError('sessionEnded');
    try {
      const result = await request(base + path, method, body, this.user);
      if (revision !== this.sessionRevision) throw new AccountError('sessionEnded');
      return result;
    } catch (error) {
      if (revision === this.sessionRevision && error instanceof AccountError && error.code === 'sessionEnded') this.replace();
      throw error;
    }
  }

  private async readProfile(revision: number, alias?: string): Promise<PlayerProfile> {
    const value = alias === undefined ? await this.game('session', 'POST', revision)
      : await this.game('profile', 'PATCH', revision, { alias });
    if (typeof value?.id !== 'string' || !rankedIdPattern.test(value.id) ||
        !(value.alias === null || typeof value.alias === 'string')) throw new AccountError('unavailable');
    return { id: value.id, alias: value.alias };
  }

  // Both the sign-in and management panels request the same initial profile.
  private loading?: Promise<PlayerProfile>;
  profile() {
    const revision = this.sessionRevision;
    return this.loading ??= this.readProfile(revision).finally(() => {
      if (revision === this.sessionRevision) this.loading = undefined;
    });
  }
  saveAlias(alias: string, revision: number) { return this.readProfile(revision, alias); }
  async deleteProfile(revision: number) {
    await this.game('profile', 'DELETE', revision);
    this.replace();
  }
  async signOut(revision: number) {
    const status = await this.game('session', 'DELETE', revision);
    this.replace();
    return status === 204;
  }
}

export async function mountLocalAccounts(container: HTMLElement, enabled = false) {
  if (!enabled || location.origin !== origin || location.pathname !== '/') return;
  const account = new CookieAccount();
  const callback = location.search === '?account=verify';
  if (callback) history.replaceState(null, '', '/');
  await account.recheckSession();
  // No current inventory integration. Release only a prior reservation under
  // its recorded namespace and owner. Never wait for the inventory lock to sign in.
  void new GuestTransfer('better-auth-local').release(() => true);
  const close = mountPlayerAccount(container, account, callback && !account.canConnect ? { code: null } : undefined);
  const manage = mountPlayerAccount(container, account, undefined, undefined, true);
  const refresh = () => { void account.recheckSession().catch(() => {}); };
  window.addEventListener('focus', refresh);
  return () => {
    window.removeEventListener('focus', refresh);
    close();
    manage();
  };
}

// Only the private harness includes this entry and supplies the opt-in container.
const root = document.querySelector<HTMLElement>('[data-local-d1-accounts]');
if (root) void mountLocalAccounts(root, true).catch(() => {
  root.textContent = 'Leaderboard sign-in is temporarily unavailable.';
});
