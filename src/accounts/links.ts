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
}

export function consumeAccountCallback(): AccountCallback | null {
  const url = new URL(location.href);
  if (url.pathname !== accountReturnUrl().pathname || url.searchParams.get(callbackParameter) !== callbackValue) return null;
  const codes = url.searchParams.getAll('code');
  const code = codes.length === 1 && /^[\w-]{1,256}$/.test(codes[0]) ? codes[0] : null;
  const failed = ['error', 'error_code', 'error_description'].some(key => url.searchParams.has(key));
  // Strip the whole callback before mounting UI, including any unexpected provider fields.
  history.replaceState(history.state, '', url.pathname);
  return { code: failed || url.hash ? null : code };
}
