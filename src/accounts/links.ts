import { routeHref } from '../app/routes';

const callbackParameter = 'account';
const callbackValue = 'verify';

/** Hosted Pages origins that may receive a provider email callback. */
const hostedAuthRedirectOrigins = new Set([
  'https://tactics-guru-v2.pages.dev',
  'https://leaderboard-staging.tactics-guru-v2.pages.dev',
]);

export function isAllowedAuthRedirectOrigin(origin: string): boolean {
  if (hostedAuthRedirectOrigins.has(origin)) return true;
  try {
    const url = new URL(origin);
    if (url.origin !== origin) return false;
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

export function accountReturnUrl(origin = location.origin, base = import.meta.env.BASE_URL): URL {
  const url = new URL(routeHref('menu', base), origin);
  url.searchParams.set(callbackParameter, callbackValue);
  return url;
}

export function allowedAccountReturnUrl(origin = location.origin, base = import.meta.env.BASE_URL): URL | undefined {
  if (!isAllowedAuthRedirectOrigin(origin)) return;
  return accountReturnUrl(origin, base);
}

export interface AccountCallback {
  readonly code: string | null;
}

export function consumeAccountCallback(): AccountCallback | null {
  const url = new URL(location.href);
  if (url.pathname !== accountReturnUrl().pathname) return null;
  const marked = url.searchParams.get(callbackParameter) === callbackValue;
  const codes = url.searchParams.getAll('code');
  // The provider's Site URL fallback can carry a code without our callback marker.
  if (!marked && codes.length === 0) return null;
  const code = codes.length === 1 && /^[\w-]{1,256}$/.test(codes[0]) ? codes[0] : null;
  const failed = ['error', 'error_code', 'error_description'].some(key => url.searchParams.has(key));
  // Strip the whole callback before mounting UI, including any unexpected provider fields.
  history.replaceState(history.state, '', url.pathname);
  return { code: marked && !failed && !url.hash ? code : null };
}
