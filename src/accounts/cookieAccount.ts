import { rankedIdPattern } from '../domain/rankedDungeonAdmission';
import { GuestTransfer } from '../persistence/guestTransfer';
import { AccountError, RankedAccount, type RequestTarget } from './rankedAccount';
import type { PlayerProfile } from './playerAccount';

async function send(path: string, method: string, body?: object | string, user?: string, wait = 6500) {
  const response = await fetch(path, {
    method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(wait),
    headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(user && { 'X-Expected-Auth-User': user }) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }).catch(() => { throw new AccountError('unavailable'); });
  // Both 204 and a committed 202 clear the cookie even if the body is lost.
  if (method === 'DELETE' && response.ok) return response.status;
  const data = await response.json().catch(() => undefined);
  if (!response.ok) throw new AccountError(response.status === 401 ? 'sessionEnded' : data?.error ?? 'unavailable');
  if (data === undefined) throw new AccountError('unavailable');
  return data;
}

export class CookieAccount extends RankedAccount {
  private user?: string;
  private owner?: string;
  private readonly listeners = new Set<(source: 'local' | 'shared') => void>();
  private readonly initialization: Promise<void>;
  private loading?: Promise<PlayerProfile>;
  private check = 0;
  private readonly channel?: BroadcastChannel;
  private timer?: ReturnType<typeof setTimeout>;
  sessionRevision = 0;
  expiresAt: number | undefined;
  expiredRankedOwner: string | undefined;
  sessionUnavailable = false;
  readonly inventoryNeedsRetry = false;
  readonly rankedNamespace: string;

  constructor(private readonly origin: string) {
    super();
    this.rankedNamespace = 'tactics-guru:cookie:' + origin;
    // Park only an existing reservation, under its original identity. Never import guest data.
    void new GuestTransfer(this.rankedNamespace).release(() => true);
    const refresh = () => this.recheckSession().catch(() => {});
    this.initialization = refresh();
    // A link may be opened in another tab. Notifications never carry identity.
    try {
      if (typeof window.BroadcastChannel === 'function') {
        this.channel = new BroadcastChannel(this.rankedNamespace);
        this.channel.onmessage = refresh;
      }
    } catch { /* Focus and pageshow still reconcile the cookie. */ }
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('pageshow', event => { if (event.persisted) void refresh(); });
  }

  ready() { return this.initialization; }
  get canConnect() { return !!this.user; }
  get rankedOwner() { return !this.sessionUnavailable && (this.expiresAt ?? 0) > Date.now() ? this.owner : undefined; }
  profileInventory() { return null; }
  async syncInventory(owner: string) { return this.rankedOwner === owner; }

  onSessionChanged(listener: (source: 'local' | 'shared') => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private replace(user?: string, owner?: string, expiry?: number, unavailable = false, local = false) {
    clearTimeout(this.timer);
    if (expiry) this.timer = setTimeout(() => this.replace(), Math.max(0, expiry - Date.now()));
    if (this.user === user && this.owner === owner && this.expiresAt === expiry && this.sessionUnavailable === unavailable) return;
    this.expiredRankedOwner = user || local ? undefined : this.owner ?? this.expiredRankedOwner;
    this.user = user;
    this.owner = owner;
    this.expiresAt = expiry;
    this.sessionUnavailable = unavailable;
    this.loading = undefined;
    this.sessionRevision++;
    for (const listener of this.listeners) listener(local ? 'local' : 'shared');
  }

  async recheckSession() {
    const check = ++this.check;
    const revision = this.sessionRevision;
    const current = () => check === this.check && revision === this.sessionRevision;
    try {
      const value = await send('/api/auth/get-session', 'GET');
      if (!current()) return;
      if (value === null) return this.replace();
      const expiry = Date.parse(value?.expiresAt);
      const user = value?.user?.id;
      if (value?.user?.emailVerified !== true || typeof user !== 'string' || !rankedIdPattern.test(user) || !(expiry > Date.now()))
        throw new AccountError('unavailable');
      if (user === this.user && expiry === this.expiresAt) return;
      const profile = this.validate(await send('/leaderboard/account/session', 'POST', undefined, user));
      if (current()) this.replace(user, profile.id, expiry);
    } catch (error) {
      if (current()) this.replace(undefined, undefined, undefined, true);
      throw error;
    }
  }

  async recoverAccess() {
    const owner = this.owner ?? this.expiredRankedOwner;
    await this.recheckSession();
    if (!this.rankedOwner || (owner && owner !== this.rankedOwner)) throw new AccountError('sessionEnded');
  }

  async sendLink(email: string) {
    await this.recheckSession();
    if (this.user) throw new AccountError('alreadySignedIn');
    await send('/api/auth/sign-in/magic-link', 'POST', { email, callbackURL: this.origin + '/?account=verify' });
  }

  async finishLink() {
    await this.recheckSession();
    if (!this.user) throw new AccountError('invalidLink');
    this.channel?.postMessage('changed');
    return this.profile();
  }

  protected async request(path: string, method: string, body?: object | string, target?: RequestTarget) {
    const revision = this.sessionRevision;
    if (!this.user || !this.rankedOwner || (target?.owner !== undefined && target.owner !== this.owner) ||
        (target?.revision !== undefined && target.revision !== revision)) throw new AccountError('sessionEnded');
    try {
      const result = await send('/leaderboard/account/' + path, method, body, this.user, target?.wait);
      if (revision !== this.sessionRevision) throw new AccountError('sessionEnded');
      return result;
    } catch (error) {
      if (revision === this.sessionRevision && error instanceof AccountError &&
          ['sessionEnded', 'accountDeleted'].includes(error.code)) this.replace();
      throw error;
    }
  }

  private validate(value: unknown): PlayerProfile {
    const profile = value as Partial<PlayerProfile> | null;
    if (typeof profile?.id !== 'string' || !rankedIdPattern.test(profile.id) ||
        !(profile.alias === null || typeof profile.alias === 'string')) throw new AccountError('unavailable');
    return { id: profile.id, alias: profile.alias };
  }

  profile() {
    const revision = this.sessionRevision;
    return this.loading ??= this.request('session', 'POST').then(value => this.validate(value)).finally(() => {
      if (revision === this.sessionRevision) this.loading = undefined;
    });
  }
  async saveAlias(alias: string, revision: number) {
    return this.validate(await this.request('profile', 'PATCH', { alias }, { revision }));
  }
  async deleteProfile(revision: number) {
    await this.request('profile', 'DELETE', undefined, { revision });
    this.endLocalSession();
  }
  private endLocalSession() {
    this.replace(undefined, undefined, undefined, false, true);
    this.channel?.postMessage('changed');
  }
  async signOut(revision: number) {
    const status = await this.request('session', 'DELETE', undefined, { revision });
    this.endLocalSession();
    return status === 204;
  }
}
