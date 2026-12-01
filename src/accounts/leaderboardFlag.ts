import type { PlayerAccount } from './playerAccount';
import { browserCollectionAllowed } from '../telemetry/browser';

const flag = 'global-leaderboard';

type Account = Pick<PlayerAccount, 'rankedOwner' | 'expiresAt'>;

/** Re-evaluate for each entry; a late response must still belong to this session. */
export async function leaderboardEnabled(account?: Account): Promise<boolean> {
  const owner = account?.rankedOwner;
  const expiresAt = account?.expiresAt;
  if (!owner || !expiresAt || expiresAt <= Date.now()) return false;
  const env = import.meta.env;
  try {
    if (!browserCollectionAllowed(env)) return false;
    const response = await fetch(env.VITE_POSTHOG_HOST + '/flags/?v=2', {
      method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      signal: AbortSignal.timeout(3000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: env.VITE_POSTHOG_KEY, distinct_id: owner, flag_keys_to_evaluate: [flag] }),
    });
    if (!response.ok) return false;
    const data = await response.json();
    const result = data?.flags?.[flag];
    return result?.enabled === true && !result.variant && !result.failed && !data.errorsWhileComputingFlags
      && account?.rankedOwner === owner && account.expiresAt === expiresAt && expiresAt > Date.now() && browserCollectionAllowed(env);
  } catch { return false; }
}
