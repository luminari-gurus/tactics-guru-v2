import { isPlainRecord } from '../../domain/validation';

export interface ProviderSession {
  readonly issuer: string;
  readonly sessionId: string;
}

export interface VerifiedSession extends ProviderSession {
  readonly subject: string;
  readonly expiresAt: number;
}

export type VerifySession = (token: string) => Promise<VerifiedSession | undefined>;

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function isProviderSession(value: unknown): value is ProviderSession {
  if (!isPlainRecord(value) || typeof value.issuer !== 'string'
    || typeof value.sessionId !== 'string' || !uuid.test(value.sessionId)) return false;
  const issuer = URL.parse(value.issuer);
  return issuer?.protocol === 'https:' && value.issuer === `${issuer.origin}/auth/v1`;
}

export class IdentityProviderUnavailable extends Error {}

export function supabaseSessionVerifier(projectUrl?: string, publishableKey?: string, issuedAfter?: number): VerifySession | undefined {
  if (!projectUrl && !publishableKey) return undefined;
  if (!projectUrl || !publishableKey?.match(/^sb_publishable_[A-Za-z0-9_-]+$/)) {
    throw new Error('Configure both the Supabase project HTTPS origin and its publishable key');
  }
  const url = new URL(projectUrl);
  if (url.protocol !== 'https:' || projectUrl !== url.origin) {
    throw new Error('The Supabase project URL must be an exact HTTPS origin');
  }
  const issuer = `${url.origin}/auth/v1`;

  return async token => {
    // The claims narrow the request. They become usable only after Auth validates
    // this exact token and returns its confirmed user over HTTPS.
    const jwt = /^[\w-]+\.([\w-]+)\.[\w-]+$/.exec(token);
    if (!jwt) return undefined;
    let claims: Record<string, unknown> | null;
    try {
      claims = JSON.parse(Buffer.from(jwt[1], 'base64url').toString('utf8'));
    } catch {
      return undefined;
    }
    if (!claims || claims.iss !== issuer || claims.aud !== 'authenticated' || claims.role !== 'authenticated'
      || typeof claims.sub !== 'string' || !uuid.test(claims.sub)
      || typeof claims.session_id !== 'string' || !uuid.test(claims.session_id)
      || typeof claims.exp !== 'number' || !Number.isSafeInteger(claims.exp) || claims.exp <= Date.now() / 1000) {
      return undefined;
    }
    if (issuedAfter !== undefined && (typeof claims.iat !== 'number' || !Number.isSafeInteger(claims.iat)
      || claims.iat >= claims.exp || claims.iat * 1000 <= issuedAfter)) return undefined;

    try {
      // Supabase Auth's getUser endpoint validates the bearer token on the provider.
      const response = await fetch(`${issuer}/user`, {
        headers: { apikey: publishableKey, Authorization: `Bearer ${token}` },
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3000),
      });
      if ([400, 401, 403, 404].includes(response.status)) {
        await response.body?.cancel();
        return undefined;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new IdentityProviderUnavailable();
      }
      const user = await response.json();
      if (user?.id !== claims.sub || user.is_anonymous === true || typeof user.email !== 'string' || !user.email
        || typeof user.email_confirmed_at !== 'string' || !Number.isFinite(Date.parse(user.email_confirmed_at))
        || claims.exp <= Date.now() / 1000) return undefined;
      return { issuer, subject: claims.sub, sessionId: claims.session_id, expiresAt: claims.exp * 1000 };
    } catch {
      throw new IdentityProviderUnavailable();
    }
  };
}
