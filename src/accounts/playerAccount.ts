import { GuestTransfer } from '../persistence/guestTransfer';
import { createProfileAccountStorage, type InventoryRequest } from '../persistence/profileAccountStorage';
import type { AccountStorage } from '../persistence/accountStorage';
import { isPlayableDungeonAdmission, rankedIdPattern } from '../domain/rankedDungeonAdmission';
import { rankedFinishRejections, type RankedFinishReceipt } from '../domain/rankedDungeonFinish';
import { isDungeonStandings, isPersonalDungeonRecords } from '../domain/rankedDungeonStandings';
import { isPlainRecord } from '../domain/validation';
import { accountReturnUrl, type AccountCallback } from './links';
import { changeStoredSession, sessionStorageTimeout } from './sessionStore';

export interface PlayerProfile {
  readonly id: string;
  readonly alias: string | null;
}

interface AccountConfig {
  readonly api: string;
  readonly provider: string;
  readonly key: string;
}

interface BrowserSession {
  readonly token: string;
  readonly expiresAt: number;
  readonly owner?: string;
  readonly renewal?: {
    readonly id: string;
    readonly token: string;
    readonly until: number;
  };
}

interface PendingLink {
  readonly verifier: string;
  readonly expiresAt: number;
}

export class AccountError extends Error {
  constructor(readonly code: string) { super(code); }
}

function exactOrigin(value: string | undefined, loopback = false): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.origin !== value) return;
    if (url.protocol === 'https:' || (loopback && url.protocol === 'http:'
      && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) return value;
  } catch { /* An invalid account configuration disables the feature. */ }
}

function leaderboardOrigin(): string | undefined {
  return exactOrigin(import.meta.env.VITE_LEADERBOARD_API_ORIGIN, true);
}

/** The site deploys on every merge and the leaderboard API does not. Leave this
 * unset until the API at this origin serves `account/inventory`. */
const profileInventoryEnabled = () => import.meta.env.VITE_LEADERBOARD_INVENTORY === 'true';

export function createPlayerAccount(inventory = false): PlayerAccount | undefined {
  const api = leaderboardOrigin();
  const provider = exactOrigin(import.meta.env.VITE_LEADERBOARD_SUPABASE_URL);
  const key: string | undefined = import.meta.env.VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY;
  if (api && provider && key?.match(/^sb_publishable_[\w-]+$/)) return new PlayerAccount({ api, provider, key }, inventory && profileInventoryEnabled(), inventory);
}

const requestWait = 6500;
/** The API replays the run so far before it accepts a trade. Outlast its own 30 s limit. */
const tradeWait = 35_000;

async function accountFetch(url: string | URL, init: RequestInit, wait = requestWait): Promise<Response> {
  try {
    return await fetch(url, { ...init, cache: 'no-store', credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(wait) });
  } catch {
    throw new AccountError('unavailable');
  }
}

export function createDungeonStandingsReader() {
  const api = leaderboardOrigin();
  if (!api) return;
  return async (ruleset?: string) => {
    const url = new URL('/leaderboard/standings', api);
    if (ruleset) url.searchParams.set('ruleset', ruleset);
    const response = await accountFetch(url, { method: 'GET' });
    const data: unknown = await response.json().catch(() => undefined);
    if (response.ok && isDungeonStandings(data)) return data;
    if (response.status === 503 && isPlainRecord(data) && data.error === 'publicLeaderboardClosed') {
      throw new AccountError('publicLeaderboardClosed');
    }
    throw new AccountError('unavailable');
  };
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const tokenPattern = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const inactivityWindow = 30 * 24 * 60 * 60 * 1000;
const invalidRefreshCodes = new Set([
  'refresh_token_not_found', 'refresh_token_already_used', 'session_not_found',
  'session_expired', 'user_not_found', 'user_banned', 'invalid_grant',
]);

function refreshToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,8192}$/.test(value);
}

function providerIdentity(token: string, provider: string): string | undefined {
  try {
    const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (claims?.iss === `${provider}/auth/v1` && typeof claims.sub === 'string' && rankedIdPattern.test(claims.sub)
      && typeof claims.session_id === 'string' && rankedIdPattern.test(claims.session_id)) {
      return `${claims.sub}:${claims.session_id}`;
    }
  } catch { /* The access token could not be decoded. */ }
}

function renewedSession(data: unknown, id: string): BrowserSession {
  if (!isPlainRecord(data) || typeof data.access_token !== 'string' || data.access_token.length > 8192
    || !tokenPattern.test(data.access_token) || !refreshToken(data.refresh_token)
    || typeof data.expires_in !== 'number' || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) {
    throw new AccountError('unavailable');
  }
  const now = Date.now();
  return { token: data.access_token, expiresAt: now + data.expires_in * 1000,
    renewal: { id, token: data.refresh_token, until: now + inactivityWindow } };
}

function loginId(session?: BrowserSession): string | undefined {
  return session?.renewal?.id ?? session?.token;
}

function sessionDeadline(session: BrowserSession) {
  return session.renewal?.until ?? session.expiresAt;
}

function parseStoredSession(value: string | null): { session?: BrowserSession; expiredOwner?: string } {
  try {
    const stored = JSON.parse(value ?? 'null') as (Partial<BrowserSession> & { expiredOwner?: string }) | null;
    const expiredOwner = typeof stored?.expiredOwner === 'string' && rankedIdPattern.test(stored.expiredOwner)
      ? stored.expiredOwner : undefined;
    if (typeof stored?.token === 'string' && stored.token.length <= 8192 && tokenPattern.test(stored.token)
      && typeof stored.expiresAt === 'number' && Number.isFinite(stored.expiresAt)) {
      const owner = typeof stored.owner === 'string' && rankedIdPattern.test(stored.owner) ? stored.owner : undefined;
      const renewal = typeof stored.renewal?.id === 'string' && rankedIdPattern.test(stored.renewal.id)
        && refreshToken(stored.renewal.token) && Number.isFinite(stored.renewal.until) ? stored.renewal : undefined;
      return { session: { token: stored.token, expiresAt: stored.expiresAt, owner, renewal }, expiredOwner: owner ? undefined : expiredOwner };
    }
    return { expiredOwner };
  } catch { return {}; }
}

// Bound lock acquisition, not the work under an acquired lock. The store
// independently bounds its open and transaction phases.
function sessionLock<T>(name: string, work: () => Promise<T>, onAcquisitionFailure: () => void): Promise<T> {
  if (!navigator.locks) return work();
  const locks = navigator.locks;
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController();
    let acquired = false;
    let failed = false;
    const timer = setTimeout(failAcquisition, sessionStorageTimeout);
    function failAcquisition() {
      if (failed || acquired) return;
      failed = true;
      clearTimeout(timer);
      controller.abort();
      onAcquisitionFailure();
      reject(new AccountError('sessionStorageUnavailable'));
    }
    const acquire = async () => {
      if (failed || controller.signal.aborted) throw new AccountError('sessionStorageUnavailable');
      acquired = true;
      clearTimeout(timer);
      return work();
    };
    const fail = (error: unknown) => {
      if (acquired) reject(error);
      else failAcquisition();
    };
    try {
      void locks.request(name, { signal: controller.signal }, acquire).then(resolve, fail);
    } catch (error) {
      fail(error);
    }
  });
}

export class PlayerAccount {
  private session?: BrowserSession;
  private accessReady = false;
  private sessionOpen = false;
  private expiredOwner?: string;
  private revision = 0;
  private sessionWrite?: (value: string) => void;
  private initialization: Promise<void>;
  private initialized = false;
  private storageFailed = false;
  private writes: Promise<unknown> = Promise.resolve();
  private readonly channel?: BroadcastChannel;
  private expiryTimer?: ReturnType<typeof setTimeout>;
  private callbackProfile?: Promise<PlayerProfile>;
  private refreshing?: Promise<void>;
  private readonly sessionKey: string;
  private readonly linkKey: string;
  private readonly sessionChanged = new Set<(source: 'local' | 'shared') => void>();

  private readonly transfer?: GuestTransfer;
  private readonly transferRecovery?: GuestTransfer;
  private inventoryProvider?: { owner: string; revision: number; storage: AccountStorage };
  private failedTransfer?: string;

  constructor(private readonly config: AccountConfig, inventory = false, recoverInventory = inventory) {
    const namespace = `tactics-guru:account:${config.provider}:${accountReturnUrl().pathname}:${config.api}`;
    this.sessionKey = `${namespace}:session`;
    // A rollback can disable API calls with an import still in flight. Only
    // ordinary routes may release that claim back to its original owner.
    if (recoverInventory || inventory) this.transferRecovery = new GuestTransfer(this.sessionKey);
    if (inventory) this.transfer = this.transferRecovery;
    this.linkKey = `${namespace}:pending-link`;
    // Notifications carry no credentials. Every recipient rereads IndexedDB.
    try {
      if (typeof window.BroadcastChannel === 'function') {
        this.channel = new BroadcastChannel(this.sessionKey);
        this.channel.onmessage = () => { void this.reconcile().catch(() => {}); };
      }
    } catch { /* Storage events and focus still trigger reconciliation. */ }
    window.addEventListener('storage', event => {
      if (event.key === null || event.key === `${this.sessionKey}:changed` || event.key === this.sessionKey) {
        void this.reconcile().catch(() => {});
      }
    });
    window.addEventListener('pageshow', event => { if (event.persisted) this.revisit(); });
    window.addEventListener('focus', () => {
      void this.reconcile().then(() => { if (!this.accessReady) this.visit(); }).catch(() => {});
    });
    window.addEventListener('online', () => this.revisit());
    this.initialization = this.reconcile().catch(() => {}).then(() => { this.initialized = true; this.releaseTransfer(); });
    void this.initialization.then(() => this.visit());
  }

  /** Resolve local authority, without waiting for provider renewal. */
  async ready(): Promise<void> { await this.initialization; }

  /** Retry a temporary storage failure without falling back to a second authority. */
  async recheckSession(): Promise<void> {
    await this.ready();
    await this.reconcile();
  }

  private async reconcile(): Promise<void> {
    await this.changeSession(() => {});
  }

  private revisit() {
    void this.reconcile().then(() => this.visit()).catch(() => {});
  }

  /** The verified owner of the current session. Private API requests still authenticate. */
  get rankedOwner() {
    return this.initialized && !this.storageFailed && this.accessReady ? this.session?.owner : undefined;
  }

  /** Local capture can outlive authentication. Private reads and uploads still require rankedOwner. */
  get expiredRankedOwner() {
    return this.accessReady && !this.storageFailed ? this.expiredOwner : this.session?.owner ?? this.expiredOwner;
  }

  get sessionRevision() {
    return this.revision;
  }

  get rankedNamespace() {
    return this.sessionKey;
  }

  get expiresAt(): number | undefined {
    return this.initialized && !this.storageFailed && this.accessReady ? this.session?.expiresAt : undefined;
  }

  get canConnect(): boolean {
    return this.initialized && !this.storageFailed && this.sessionOpen || this.callbackProfile !== undefined;
  }

  get sessionUnavailable(): boolean {
    return this.storageFailed;
  }

  onSessionChanged(listener: (source: 'local' | 'shared') => void): () => void {
    this.sessionChanged.add(listener);
    return () => { this.sessionChanged.delete(listener); };
  }

  private applySession(session: BrowserSession | undefined, expiredOwner: string | undefined, source: 'local' | 'shared') {
    const previous = this.session;
    const now = Date.now();
    const open = session !== undefined && sessionDeadline(session) > now;
    const ready = open && session.expiresAt > now;
    const changed = loginId(previous) !== loginId(session) || previous?.owner !== session?.owner
      || this.expiredOwner !== expiredOwner || this.accessReady !== ready || this.sessionOpen !== open;
    this.session = session;
    this.expiredOwner = expiredOwner;
    this.accessReady = ready;
    this.sessionOpen = open;
    this.scheduleExpiry();
    if (!changed) return;
    this.revision++;
    for (const listener of this.sessionChanged) listener(source);
    this.releaseTransfer();
  }

  private releaseTransfer() {
    const signedOut = () => !this.session && !this.storageFailed;
    if (signedOut()) void this.transferRecovery?.release(signedOut);
  }

  private scheduleExpiry() {
    clearTimeout(this.expiryTimer);
    if (!this.session || !this.sessionOpen) return;
    const deadline = sessionDeadline(this.session);
    const next = this.accessReady ? Math.min(this.session.expiresAt, deadline) : deadline;
    this.expiryTimer = setTimeout(() => {
      this.expire();
      if (!this.sessionOpen) this.visit();
    }, Math.min(2 ** 31 - 1, Math.max(0, next - Date.now())));
  }

  private legacySession(): string {
    // Read legacy browser storage only when IndexedDB has never held a record.
    // A committed JSON null is a permanent signed-out tombstone, not absence.
    try {
      const shared = localStorage.getItem(this.sessionKey);
      if (shared !== null) {
        const { session, expiredOwner } = parseStoredSession(shared);
        // The released legacy client stored access tokens only.
        return JSON.stringify(session ? { ...session, renewal: undefined } : expiredOwner ? { expiredOwner } : null);
      }
      const { session } = parseStoredSession(sessionStorage.getItem(this.sessionKey));
      const legacyOwner = sessionStorage.getItem(`${this.sessionKey}:ranked-owner`);
      const owner = legacyOwner && rankedIdPattern.test(legacyOwner) ? legacyOwner : undefined;
      return JSON.stringify(session && session.expiresAt > Date.now()
        ? { ...session, owner, renewal: undefined } : owner ? { expiredOwner: owner } : null);
    } catch {
      // Do not commit a tombstone for a read that could not be completed.
      throw new AccountError('sessionStorageUnavailable');
    }
  }

  private clearLegacySession() {
    try {
      localStorage.removeItem(this.sessionKey);
      localStorage.removeItem(`${this.sessionKey}:fallback`);
      sessionStorage.removeItem(this.sessionKey);
      sessionStorage.removeItem(`${this.sessionKey}:ranked-owner`);
    } catch { /* Legacy bytes are never consulted once the authority has a record. */ }
  }

  private notifyCommittedChange() {
    try { this.channel?.postMessage('changed'); } catch { /* Focus and storage events also reconcile. */ }
    try { localStorage.setItem(`${this.sessionKey}:changed`, crypto.randomUUID()); } catch { /* BroadcastChannel also notifies. */ }
  }

  private markStorageFailed() {
    if (this.storageFailed) return;
    this.storageFailed = true;
    clearTimeout(this.expiryTimer);
    this.revision++;
    for (const listener of this.sessionChanged) listener('shared');
  }

  private remember(session?: BrowserSession, expiredOwner?: string): void {
    if (!this.sessionWrite) throw new AccountError('sessionStorageUnavailable');
    this.sessionWrite(JSON.stringify(session || expiredOwner ? { ...session, expiredOwner } : null));
  }

  // Every mutation reads and writes the same transactional record. No network
  // request holds this lock; a sign-out can invalidate a refresh in flight.
  private changeSession<T>(change: () => T): Promise<T> {
    const update = async () => {
      let pending: string | undefined;
      let callbackFailed = false;
      let recovered = false;
      const install = (stored: string, source: 'local' | 'shared') => {
        const { session, expiredOwner } = parseStoredSession(stored);
        this.applySession(session, expiredOwner, source);
      };
      try {
        const result = await changeStoredSession(this.sessionKey, (stored, write) => {
          const authoritative = stored ?? this.legacySession();
          // An existing record is already committed. A migrated record is
          // staged until commit, just like all other writes.
          if (stored === undefined) {
            write(authoritative);
            pending = authoritative;
          } else {
            recovered = this.storageFailed;
            this.storageFailed = false;
            install(authoritative, 'shared');
          }
          this.sessionWrite = value => { write(value); pending = value; };
          try { return change(); }
          catch (error) { callbackFailed = true; throw error; }
          finally { this.sessionWrite = undefined; }
        });
        recovered ||= this.storageFailed;
        this.storageFailed = false;
        if (pending !== undefined) {
          install(pending, 'local');
          this.clearLegacySession();
          this.notifyCommittedChange();
        }
        if (recovered) {
          this.revision++;
          for (const listener of this.sessionChanged) listener('shared');
        }
        return result;
      } catch (error) {
        if (callbackFailed) throw error;
        this.markStorageFailed();
        throw new AccountError('sessionStorageUnavailable');
      }
    };
    // Web Locks also order post-commit publication across tabs. IndexedDB
    // transactions remain the sole authority even without Web Locks.
    const run = () => sessionLock(`${this.sessionKey}:write`, update, () => this.markStorageFailed());
    const next = this.writes.then(run, run);
    this.writes = next.catch(() => {});
    return next;
  }

  private visit() {
    if (this.storageFailed) return;
    this.expire();
    if (this.session && !this.sessionOpen) {
      void this.changeSession(() => {
        if (this.session && !this.sessionOpen) this.remember(undefined, this.session.owner ?? this.expiredOwner);
      }).catch(() => { /* A subsequent visit can clear the stale record. */ });
      return;
    }
    void this.refresh().catch(() => { /* Reconnect, revisit, or retry from the account panel. */ });
  }

  private refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.expire();
    const renewal = this.session?.renewal;
    if (this.storageFailed || !renewal || !this.sessionOpen || !navigator.locks || !navigator.onLine) return Promise.resolve();
    this.refreshing = sessionLock(`${this.sessionKey}:refresh`, async () => {
      const matches = () => this.sessionOpen && this.session?.renewal?.id === renewal.id
        && this.session.renewal.until === renewal.until && this.session.renewal.token === renewal.token;
      const previous = await this.changeSession(() => matches() ? this.session : undefined);
      if (!previous) return;

      const response = await this.provider('token?grant_type=refresh_token', { refresh_token: renewal.token });
      const data: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        const invalid = response.status >= 400 && response.status < 500 && response.status !== 429
          && isPlainRecord(data) && (invalidRefreshCodes.has(String(data.error_code)) || data.error === 'invalid_grant');
        if (!invalid) throw new AccountError('unavailable');
        await this.changeSession(() => {
          if (matches()) this.remember(undefined, this.session?.owner ?? this.expiredOwner);
        });
        return;
      }

      this.expire();
      if (!matches()) return;
      const next = renewedSession(data, renewal.id);
      const identity = providerIdentity(previous.token, this.config.provider);
      if (!identity || identity !== providerIdentity(next.token, this.config.provider)) {
        await this.changeSession(() => {
          if (matches()) this.remember(undefined, this.session?.owner ?? this.expiredOwner);
        });
        return;
      }

      // Persist the new credential before another request or navigation can
      // interrupt validation. Every private API request still verifies access.
      const installed = await this.changeSession(() => {
        if (!matches()) return false;
        this.remember({ ...next, owner: this.session?.owner });
        return true;
      });
      if (!installed) return;

      // The leaderboard can independently revoke a session or delete its profile.
      const profile = await this.fetchAccount('profile', 'GET', next.token).catch(() => undefined);
      if (profile?.status === 401 || profile?.status === 410) {
        await this.changeSession(() => {
          if (this.session?.renewal?.id === renewal.id && this.session.token === next.token) {
            this.remember(undefined, profile.status === 401 ? this.session.owner ?? this.expiredOwner : undefined);
          }
        });
      }
    }, () => {}).finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private provider(path: string | URL, body?: unknown, token?: string): Promise<Response> {
    const headers: Record<string, string> = { apikey: this.config.key };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const url = new URL(path, `${this.config.provider}/auth/v1/`);
    return accountFetch(url, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  async sendLink(email: string): Promise<void> {
    await this.recheckSession();
    this.expire();
    if (this.canConnect) throw new AccountError('alreadySignedIn');
    let stored: string;
    let previous: string | null;
    let challenge: string;
    try {
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
      challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
      stored = JSON.stringify({ verifier, expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
      previous = localStorage.getItem(this.linkKey);
      localStorage.setItem(this.linkKey, stored);
    } catch {
      throw new AccountError('linkStorage');
    }
    try {
      const url = new URL(`${this.config.provider}/auth/v1/otp`);
      url.searchParams.set('redirect_to', accountReturnUrl().href);
      const response = await this.provider(url, { email, create_user: true, code_challenge: challenge, code_challenge_method: 's256' });
      if (!response.ok) throw new AccountError(response.status === 429 ? 'rateLimit' : 'sendFailed');
    } catch (error) {
      try {
        if (localStorage.getItem(this.linkKey) === stored) {
          if (previous === null) localStorage.removeItem(this.linkKey);
          else localStorage.setItem(this.linkKey, previous);
        }
      } catch { /* A fresh request can create a verifier once storage is available. */ }
      throw error;
    }
  }

  async finishLink(callback: AccountCallback): Promise<PlayerProfile> {
    await this.ready();
    this.expire();
    if (this.canConnect) return Promise.reject(new AccountError('alreadySignedIn'));
    await this.reconcile();
    if (this.canConnect) throw new AccountError('alreadySignedIn');
    this.callbackProfile = this.exchangeLink(callback).finally(() => { this.callbackProfile = undefined; });
    return this.callbackProfile;
  }

  private async exchangeLink(callback: AccountCallback): Promise<PlayerProfile> {
    if (!callback.code) throw new AccountError('invalidLink');
    const previous = await this.changeSession(() => {
      if (this.sessionOpen) throw new AccountError('alreadySignedIn');
      return loginId(this.session);
    });
    let stored: string | null;
    let pending: Partial<PendingLink> | null;
    try {
      stored = localStorage.getItem(this.linkKey);
      pending = JSON.parse(stored ?? 'null');
    } catch {
      throw new AccountError('linkStorage');
    }
    if (typeof pending?.verifier !== 'string' || !/^[\w-]{43}$/.test(pending.verifier)
      || typeof pending.expiresAt !== 'number' || pending.expiresAt <= Date.now()) throw new AccountError('missingLink');
    const response = await this.provider('token?grant_type=pkce', { auth_code: callback.code, code_verifier: pending.verifier });
    if (!response.ok) throw new AccountError(response.status < 500 ? 'invalidLink' : 'unavailable');
    try {
      if (localStorage.getItem(this.linkKey) === stored) localStorage.removeItem(this.linkKey);
    } catch { /* The provider has already consumed the code. */ }
    const { token, expiresAt, renewal } = renewedSession(await response.json(), crypto.randomUUID());
    if (!providerIdentity(token, this.config.provider)) throw new AccountError('unavailable');
    await this.changeSession(() => {
      if (this.sessionOpen || previous !== loginId(this.session)) throw new AccountError('alreadySignedIn');
      this.remember({ token, expiresAt, renewal: navigator.locks ? renewal : undefined });
    });
    return this.requestProfile('session', 'POST');
  }

  private expire() {
    if (!this.storageFailed) this.applySession(this.session, this.expiredOwner, 'local');
  }

  /** Recover the current login without silently switching to a different account. */
  async recoverAccess(): Promise<void> {
    await this.ready();
    this.expire();
    const id = loginId(this.session);
    await this.reconcile();
    const expected = id ?? loginId(this.session);
    await this.requireAccess();
    if (!expected || loginId(this.session) !== expected) throw new AccountError('sessionEnded');
  }

  private async requireAccess() {
    this.expire();
    if (this.storageFailed) throw new AccountError('sessionStorageUnavailable');
    if (this.sessionOpen && !this.accessReady) await this.refresh();
    if (!this.accessReady) throw new AccountError(this.sessionOpen ? 'unavailable' : 'sessionEnded');
  }

  private fetchAccount(path: string, method: string, token: string, body?: object | string, wait?: number) {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return accountFetch(`${this.config.api}/leaderboard/account/${path}`,
      { method, headers, body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body) }, wait);
  }

  private async request(path: string, method: string, body?: object | string, target?: { owner?: string; revision?: number; wait?: number }): Promise<unknown> {
    this.expire();
    await this.ready();
    const id = loginId(this.session);
    await this.reconcile();
    await this.requireAccess();
    const session = this.session;
    const matchesTarget = () => (target?.owner === undefined || target.owner === this.session?.owner)
      && (target?.revision === undefined || target.revision === this.revision);
    const sessionIsCurrent = () => {
      this.expire();
      return !this.storageFailed && this.accessReady && loginId(this.session) === id && matchesTarget();
    };
    if (!session || !sessionIsCurrent()) throw new AccountError('sessionEnded');
    const response = await this.fetchAccount(path, method, session.token, body, target?.wait);
    await this.reconcile();
    if (!sessionIsCurrent()) throw new AccountError('sessionEnded');
    if (response.status === 401) {
      await this.changeSession(() => {
        if (loginId(this.session) === id && this.session?.token === session.token)
          this.remember(undefined, this.session.owner ?? this.expiredOwner);
      });
      throw new AccountError('sessionEnded');
    }
    const data = await response.json().catch(() => undefined);
    await this.reconcile();
    if (!sessionIsCurrent()) throw new AccountError('sessionEnded');
    if ((response.status === 410 && data?.error === 'accountDeleted')
      || (response.ok && path === 'profile' && method === 'DELETE')) {
      await this.changeSession(() => { if (loginId(this.session) === id) this.remember(); });
    }
    if (!response.ok) throw new AccountError(typeof data?.error === 'string' ? data.error : 'unavailable');
    return data;
  }

  private async requestProfile(path: string, method: string, alias?: string, revision?: number): Promise<PlayerProfile> {
    await this.ready();
    this.expire();
    const id = loginId(this.session);
    const data = await this.request(path, method, alias === undefined ? undefined : { alias }, { revision }) as Partial<PlayerProfile> | undefined;
    if (typeof data?.id !== 'string' || !rankedIdPattern.test(data.id) || !(data.alias === null || typeof data.alias === 'string')) {
      throw new AccountError('unavailable');
    }
    const profile = { id: data.id, alias: data.alias };
    await this.changeSession(() => {
      if (!this.accessReady || !this.session || loginId(this.session) !== id
        || (revision !== undefined && revision !== this.revision)) throw new AccountError('sessionEnded');
      if (this.session.owner !== profile.id) this.remember({ ...this.session, owner: profile.id });
    });
    // Complete the session write before waiting on the inventory lock. The
    // transfer uses its own authenticated requests and may need to reconcile.
    await this.syncInventory(profile.id);
    if (this.rankedOwner !== profile.id || loginId(this.session) !== id) throw new AccountError('sessionEnded');
    return profile;
  }

  private readonly inventoryRequest: InventoryRequest = (owner, command) =>
    this.request('inventory', command ? 'POST' : 'GET', command, { owner });

  get inventoryNeedsRetry() {
    return !!this.failedTransfer && this.failedTransfer === this.rankedOwner;
  }

  async syncInventory(owner: string): Promise<boolean> {
    if (!this.transfer) return true;
    const revision = this.sessionRevision;
    const current = () => this.rankedOwner === owner && this.sessionRevision === revision;
    if (!current()) return false;
    const ok = await this.transfer.merge(owner, current, this.inventoryRequest, () => this.reconcile());
    if (current()) this.failedTransfer = ok ? undefined : owner;
    return ok && current();
  }

  /** Stable per verified login. A view retained by an earlier login cannot
   * redirect a write into the next player's inventory. */
  profileInventory(): AccountStorage | null {
    const owner = this.rankedOwner, revision = this.sessionRevision;
    if (!owner || !this.transfer) return null;
    if (this.inventoryProvider?.owner === owner && this.inventoryProvider.revision === revision) return this.inventoryProvider.storage;
    const current = () => this.rankedOwner === owner && this.sessionRevision === revision;
    const storage = createProfileAccountStorage(owner, current, async (player, command) => {
      if (!current() || !await this.syncInventory(owner) || !current()) throw new AccountError('unavailable');
      return this.inventoryRequest(player, command);
    });
    this.inventoryProvider = { owner, revision, storage };
    return storage;
  }

  rankedStartStorageKey(owner: string) {
    return `${this.rankedNamespace}:ranked-start:${owner}`;
  }

  pendingRankedStart(owner: string): string | undefined {
    if (this.rankedOwner !== owner) return;
    try {
      const key = sessionStorage.getItem(this.rankedStartStorageKey(owner));
      if (key && /^[A-Za-z0-9_-]{1,128}$/.test(key)) return key;
    } catch { /* This browser cannot recover a pending start without tab storage. */ }
  }

  async startRankedDungeon(owner: string, startKey: string, mode: 'start' | 'recover' = 'start') {
    // Recover or start with the server's committed profile even when a
    // separate guest source needs repair. Never borrow the unconfirmed copy.
    if (mode === 'start') await this.syncInventory(owner);
    const data = await this.request(mode === 'recover' ? 'attempts/recover' : 'attempts', 'POST', { startKey }, { owner });
    if (!isPlayableDungeonAdmission(data, owner)) {
      if (isPlainRecord(data) && data.playerId === owner && ['abandoned', 'replaced', 'finished'].includes(String(data.status)))
        throw new AccountError('rankedAttemptClosed');
      throw new AccountError('rankedAdmissionUnavailable');
    }
    return data;
  }

  async retireRankedDungeon(owner: string, runId: string, status: 'abandoned' | 'replaced') {
    await this.request(`attempts/${runId}`, 'PATCH', { status }, { owner });
  }

  async rankedShop(owner: string, runId: string, proposal?: string) {
    if (!/^[a-f0-9-]{36}$/.test(runId)) throw new AccountError('unavailable');
    return this.request(`attempts/${runId}/shop`, proposal === undefined ? 'GET' : 'POST', proposal,
      { owner, ...(proposal !== undefined && { wait: tradeWait }) });
  }

  async rankedDungeonFinish(owner: string, runId: string, replay?: string): Promise<RankedFinishReceipt> {
    const data = await this.request(`attempts/${runId}/finish`, replay === undefined ? 'GET' : 'POST', replay, { owner });
    if (isPlainRecord(data) && data.runId === runId) {
      if (data.status === 'pending' || data.status === 'verified') return { runId, status: data.status };
      const reason = rankedFinishRejections.find(reason => reason === data.reason);
      if (data.status === 'rejected' && reason) return { runId, status: 'rejected', reason };
    }
    throw new AccountError('unavailable');
  }

  async personalDungeonRecords(owner: string) {
    const data = await this.request('records', 'GET', undefined, { owner });
    if (!isPersonalDungeonRecords(data)) throw new AccountError('unavailable');
    return data;
  }

  async deleteProfile(revision: number): Promise<void> {
    await this.request('profile', 'DELETE', undefined, { revision });
  }

  profile(): Promise<PlayerProfile> {
    return this.callbackProfile ?? this.requestProfile('session', 'POST');
  }

  saveAlias(alias: string, revision: number): Promise<PlayerProfile> {
    return this.requestProfile('profile', 'PATCH', alias, revision);
  }

  async signOut(revision: number): Promise<boolean> {
    await this.ready();
    const owner = this.session?.owner;
    if (owner && this.transfer)
      await this.transfer.detach(owner, () => this.session?.owner === owner && revision === this.revision, () => this.reconcile());
    const session = await this.changeSession(() => {
      if (!this.session || revision !== this.revision) throw new AccountError('sessionEnded');
      const current = this.session;
      this.remember();
      return current;
    });
    // Revoke on the API while the provider still recognizes the current session.
    const revoke = await this.fetchAccount('session', 'DELETE', session.token).catch(() => undefined);
    const logout = await this.provider('logout?scope=local', undefined, session.token).catch(() => undefined);
    return Boolean((revoke?.ok || revoke?.status === 401)
      && (logout?.ok || logout?.status === 401 || logout?.status === 404));
  }
}
