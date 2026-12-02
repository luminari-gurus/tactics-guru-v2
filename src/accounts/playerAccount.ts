import { isRankedDungeonAdmission, rankedIdPattern } from '../domain/rankedDungeonAdmission';
import { rankedFinishRejections, type RankedFinishReceipt } from '../domain/rankedDungeonFinish';
import { isDungeonStandings, isPersonalDungeonRecords } from '../domain/rankedDungeonStandings';
import { isPlainRecord } from '../domain/validation';
import { accountReturnUrl, allowedAccountReturnUrl, type AccountCallback } from './links';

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

export function createPlayerAccount(): PlayerAccount | undefined {
  const api = leaderboardOrigin();
  const provider = exactOrigin(import.meta.env.VITE_LEADERBOARD_SUPABASE_URL);
  const key: string | undefined = import.meta.env.VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY;
  if (api && provider && key?.match(/^sb_publishable_[\w-]+$/)) return new PlayerAccount({ api, provider, key });
}

async function accountFetch(url: string | URL, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, cache: 'no-store', credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6500) });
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

export class PlayerAccount {
  private session: BrowserSession | undefined;
  private owner?: string;
  private callbackProfile?: Promise<PlayerProfile>;
  private readonly sessionKey: string;
  private readonly linkKey: string;
  private readonly ownerKey: string;
  private readonly sessionEnded = new Set<() => void>();

  constructor(private readonly config: AccountConfig) {
    const namespace = `tactics-guru:account:${config.provider}:${accountReturnUrl().pathname}`;
    this.sessionKey = `${namespace}:${config.api}:session`;
    this.linkKey = `${namespace}:pending-link`;
    this.ownerKey = `${this.sessionKey}:ranked-owner`;
    try {
      const owner = sessionStorage.getItem(this.ownerKey);
      if (owner && rankedIdPattern.test(owner)) this.owner = owner;
      const stored = JSON.parse(sessionStorage.getItem(this.sessionKey) ?? 'null') as Partial<BrowserSession> | null;
      if (typeof stored?.token === 'string' && tokenPattern.test(stored.token)
        && typeof stored.expiresAt === 'number' && Number.isFinite(stored.expiresAt)) {
        this.session = { token: stored.token, expiresAt: stored.expiresAt };
      }
    } catch { /* Browser storage can be disabled or contain an old session. */ }
  }

  /** The last verified owner for this tab's token. Private API requests still authenticate. */
  get rankedOwner() {
    return this.owner;
  }

  get rankedNamespace() {
    return this.sessionKey;
  }

  get expiresAt(): number | undefined {
    return this.session?.expiresAt;
  }

  get canConnect(): boolean {
    return this.session !== undefined || this.callbackProfile !== undefined;
  }

  private rememberOwner(owner?: string) {
    this.owner = owner;
    try {
      if (owner) sessionStorage.setItem(this.ownerKey, owner);
      else sessionStorage.removeItem(this.ownerKey);
    } catch { /* The verified owner remains available in this tab. */ }
  }

  onSessionEnded(listener: () => void): () => void {
    this.sessionEnded.add(listener);
    return () => { this.sessionEnded.delete(listener); };
  }

  private remember(session?: BrowserSession): void {
    const previous = this.session;
    this.session = session;
    try {
      if (session) sessionStorage.setItem(this.sessionKey, JSON.stringify(session));
      else sessionStorage.removeItem(this.sessionKey);
    } catch { /* The active page can hold the session without tab storage. */ }
    if (previous && !session) for (const listener of this.sessionEnded) listener();
  }

  private provider(path: string | URL, body?: unknown, token?: string): Promise<Response> {
    const headers: Record<string, string> = { apikey: this.config.key };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const url = new URL(path, `${this.config.provider}/auth/v1/`);
    return accountFetch(url, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  async sendLink(email: string): Promise<void> {
    if (this.canConnect) throw new AccountError('alreadySignedIn');
    const redirect = allowedAccountReturnUrl();
    if (!redirect) throw new AccountError('sendFailed');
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
      url.searchParams.set('redirect_to', redirect.href);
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

  finishLink(callback: AccountCallback): Promise<PlayerProfile> {
    if (this.canConnect) return Promise.reject(new AccountError('alreadySignedIn'));
    this.callbackProfile = this.exchangeLink(callback).finally(() => { this.callbackProfile = undefined; });
    return this.callbackProfile;
  }

  private async exchangeLink(callback: AccountCallback): Promise<PlayerProfile> {
    if (!callback.code) throw new AccountError('invalidLink');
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
    const data = await response.json();
    if (typeof data?.access_token !== 'string' || data.access_token.length > 8192 || !tokenPattern.test(data.access_token)
      || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) throw new AccountError('unavailable');
    // Keep only the short-lived access token in this tab. The provider's refresh token is never stored.
    this.rememberOwner();
    this.remember({ token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 });
    return this.requestProfile('session', 'POST');
  }

  expire(): boolean {
    if (!this.session || this.session.expiresAt > Date.now()) return false;
    this.remember();
    return true;
  }

  private async request(path: string, method: string, body?: object | string): Promise<unknown> {
    this.expire();
    const session = this.session;
    if (!session) throw new AccountError('sessionEnded');
    const headers: Record<string, string> = { Authorization: `Bearer ${session.token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await accountFetch(`${this.config.api}/leaderboard/account/${path}`,
      { method, headers, body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body) });
    if (this.session?.token !== session.token || this.expire()) throw new AccountError('sessionEnded');
    if (response.status === 401) {
      this.remember();
      throw new AccountError('sessionEnded');
    }
    const data = await response.json().catch(() => undefined);
    if (this.session?.token !== session.token || this.expire()) throw new AccountError('sessionEnded');
    if (response.status === 410 && data?.error === 'accountDeleted') {
      this.rememberOwner();
      this.remember();
    }
    if (!response.ok) throw new AccountError(typeof data?.error === 'string' ? data.error : 'unavailable');
    return data;
  }

  private async requestProfile(path: string, method: string, alias?: string): Promise<PlayerProfile> {
    const token = this.session?.token;
    const data = await this.request(path, method, alias === undefined ? undefined : { alias }) as Partial<PlayerProfile> | undefined;
    if (!this.session || this.session.token !== token) throw new AccountError('sessionEnded');
    if (typeof data?.id !== 'string' || !rankedIdPattern.test(data.id) || !(data.alias === null || typeof data.alias === 'string')) {
      throw new AccountError('unavailable');
    }
    this.rememberOwner(data.id);
    return { id: data.id, alias: data.alias };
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
    if (this.rankedOwner !== owner) throw new AccountError('sessionEnded');
    const data = await this.request(mode === 'recover' ? 'attempts/recover' : 'attempts', 'POST', { startKey });
    if (!isRankedDungeonAdmission(data, owner)) {
      if (isPlainRecord(data) && data.playerId === owner && ['abandoned', 'replaced', 'finished'].includes(String(data.status)))
        throw new AccountError('rankedAttemptClosed');
      throw new AccountError('rankedAdmissionUnavailable');
    }
    return data;
  }

  async retireRankedDungeon(owner: string, runId: string, status: 'abandoned' | 'replaced') {
    if (this.rankedOwner !== owner) throw new AccountError('sessionEnded');
    await this.request(`attempts/${runId}`, 'PATCH', { status });
  }

  async rankedDungeonFinish(owner: string, runId: string, replay?: string): Promise<RankedFinishReceipt> {
    if (this.rankedOwner !== owner) throw new AccountError('sessionEnded');
    const data = await this.request(`attempts/${runId}/finish`, replay === undefined ? 'GET' : 'POST', replay);
    if (this.rankedOwner !== owner) throw new AccountError('sessionEnded');
    if (isPlainRecord(data) && data.runId === runId) {
      if (data.status === 'pending' || data.status === 'verified') return { runId, status: data.status };
      const reason = rankedFinishRejections.find(reason => reason === data.reason);
      if (data.status === 'rejected' && reason) return { runId, status: 'rejected', reason };
    }
    throw new AccountError('unavailable');
  }

  async personalDungeonRecords(owner: string) {
    if (this.rankedOwner !== owner) throw new AccountError('sessionEnded');
    const data = await this.request('records', 'GET');
    if (this.rankedOwner !== owner) throw new AccountError('sessionEnded');
    if (!isPersonalDungeonRecords(data)) throw new AccountError('unavailable');
    return data;
  }

  async deleteProfile(): Promise<void> {
    await this.request('profile', 'DELETE');
    this.rememberOwner();
    this.remember();
  }

  profile(): Promise<PlayerProfile> {
    return this.callbackProfile ?? this.requestProfile('session', 'POST');
  }

  saveAlias(alias: string): Promise<PlayerProfile> {
    return this.requestProfile('profile', 'PATCH', alias);
  }

  async signOut(): Promise<boolean> {
    const session = this.session;
    this.rememberOwner();
    this.remember();
    if (!session) return true;
    // Revoke on the API while the provider still recognizes the current session.
    const revoke = await accountFetch(`${this.config.api}/leaderboard/account/session`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${session.token}` } }).catch(() => undefined);
    const logout = await this.provider('logout?scope=local', undefined, session.token).catch(() => undefined);
    return Boolean((revoke?.ok || revoke?.status === 401)
      && (logout?.ok || logout?.status === 401 || logout?.status === 404));
  }
}
