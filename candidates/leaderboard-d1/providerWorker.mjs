// Bundle with nodejs_compat and the providerFetch.mjs injection shown in providerWorker.test.mjs.
// Local composition only. No default export, environment discovery or live binding.
import { supabaseSessionVerifier } from '../../src/server/leaderboard/session.ts';
import { accountWorker } from './accountWorker.mjs';

// Match the optional recovery cutoff in the Node runtime. Never drop a bad cutoff.
function recoveryCutoff(value) {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) {
    throw new Error('Expected a UTC session cutoff');
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().replace('.000Z', 'Z') !== value) {
    throw new Error('Invalid UTC session cutoff');
  }
  return time;
}

export function providerWorker({ projectUrl, publishableKey, issuedAfter } = {}) {
  return accountWorker(supabaseSessionVerifier(projectUrl, publishableKey, recoveryCutoff(issuedAfter)));
}
