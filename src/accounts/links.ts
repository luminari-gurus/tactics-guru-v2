import { routeHref } from '../app/routes';

const callbackParameter = 'account';
const callbackValue = 'verify';

export function accountReturnUrl(): URL {
  const url = new URL(routeHref('menu', import.meta.env.BASE_URL), location.origin);
  url.searchParams.set(callbackParameter, callbackValue);
  return url;
}

export interface AccountCallback {
  readonly code: string | null;
  readonly cookie?: true;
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
  if (import.meta.env.VITE_D1_ACCOUNT_ORIGIN === url.origin && url.search === '?account=verify' && !url.hash)
    return { code: null, cookie: true };
  return { code: marked && !failed && !url.hash ? code : null };
}
