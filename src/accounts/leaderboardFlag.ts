import type { PlayerAccount } from './playerAccount';
import { browserCollectionAllowed } from '../telemetry/browser';

const flag = 'global-leaderboard';

type Account = Pick<PlayerAccount, 'rankedOwner' | 'expiresAt' | 'sessionRevision'>;

export function leaderboardConfiguredForBrowser(): boolean {
  try { return browserCollectionAllowed(import.meta.env); }
  catch { return false; }
}

/** Re-evaluate for each entry; a late response must still belong to this session. */
export async function leaderboardAccess(account?: Account): Promise<'enabled' | 'disabled' | 'unavailable'> {
  const owner = account?.rankedOwner;
  const revision = account?.sessionRevision;
  const expiresAt = account?.expiresAt;
  if (!expiresAt || expiresAt <= Date.now()) return 'disabled';
  const env = import.meta.env;
  try {
    if (!leaderboardConfiguredForBrowser()) return 'disabled';
    if (!owner) return 'unavailable';
    const response = await fetch(env.VITE_POSTHOG_HOST + '/flags/?v=2', {
      method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      signal: AbortSignal.timeout(3000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: env.VITE_POSTHOG_KEY, distinct_id: owner, flag_keys_to_evaluate: [flag] }),
    });
    if (!response.ok) return 'unavailable';
    const data = await response.json();
    const result = data?.flags?.[flag];
    if (data?.errorsWhileComputingFlags || result?.failed || !data?.flags
      || account?.rankedOwner !== owner || account.sessionRevision !== revision
      || (account.expiresAt ?? 0) <= Date.now()) return 'unavailable';
    return result?.enabled === true && !result.variant && browserCollectionAllowed(env) ? 'enabled' : 'disabled';
  } catch { return 'unavailable'; }
}

export async function leaderboardEnabled(account?: Account): Promise<boolean> {
  return await leaderboardAccess(account) === 'enabled';
}
