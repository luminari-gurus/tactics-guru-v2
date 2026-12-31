import { dirname, resolve } from 'node:path';
import { createTradeDispatch } from './tradeDispatch';
import { createProfileShopStore } from './profileShopLedger';
import { readFileSync } from 'node:fs';
import { rankedIdPattern } from '../../domain/rankedDungeonAdmission';
import { isPlainRecord } from '../../domain/validation';
import { playableDungeonRuleset, rankedDungeonV1, rankedDungeonV5 } from '../../domain/rankedDungeonVersions';
import { createLeaderboardApi } from './api';
import { backupLeaderboard } from './backup';
import { isProviderSession, supabaseSessionVerifier } from './session';
import { LeaderboardStore, type PlayerDeletion } from './store';
import { workerToken } from './workerCredentials';

function readUtcTime(name: string, value: string | undefined): number {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) {
    throw new Error(`${name} must use UTC YYYY-MM-DDTHH:mm:ssZ`);
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().replace('.000Z', 'Z') !== value) {
    throw new Error(`${name} must be a valid UTC timestamp`);
  }
  return time;
}

function allowedOrigins(value = ''): ReadonlySet<string> {
  const origins = value.split(',').map(origin => origin.trim()).filter(Boolean);
  for (const origin of origins) {
    const parsed = new URL(origin);
    const localHttp = parsed.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(parsed.hostname);
    if ((!localHttp && parsed.protocol !== 'https:') || origin !== parsed.origin) {
      throw new Error('LEADERBOARD_ALLOWED_ORIGINS requires exact HTTPS origins or HTTP loopback origins');
    }
  }
  return new Set(origins);
}

function admissionsPolicy(mode = 'closed', configuredIds = '') {
  const ids = configuredIds.split(',').map(id => id.trim()).filter(Boolean);
  if (mode === 'closed' || mode === 'open') {
    if (mode === 'open' && ids.length) throw new Error('Clear pilot IDs before opening ranked admissions');
    return mode;
  }
  if (mode !== 'pilot' || ids.length === 0 || ids.some(id => !rankedIdPattern.test(id))) {
    throw new Error('Use closed, open or pilot admissions with valid player IDs');
  }
  return new Set(ids);
}

function publicReadsEnabled(value = 'off'): boolean {
  if (value !== 'off' && value !== 'on') throw new Error('LEADERBOARD_PUBLIC_READS must be off or on');
  return value === 'on';
}

function isPlayerDeletion(value: unknown): value is PlayerDeletion {
  return isPlainRecord(value) && typeof value.digest === 'string' && /^[0-9a-f]{64}$/.test(value.digest)
    && typeof value.deletedAt === 'number' && Number.isSafeInteger(value.deletedAt) && value.deletedAt > 0;
}

export function moderateLeaderboard(action?: string, id?: string): void {
  const filename = process.env.LEADERBOARD_DB_PATH;
  if (!filename) throw new Error('LEADERBOARD_DB_PATH is required');
  const store = new LeaderboardStore(filename);
  try {
    if (action === 'export-deletions' && !id) {
      console.log(JSON.stringify(store.playerDeletions()));
      return;
    }
    if (action === 'restore-deletions' && !id) {
      const input: unknown = JSON.parse(readFileSync(0, 'utf8'));
      if (!Array.isArray(input) || !input.every(isPlayerDeletion)) throw new Error('Invalid deletion records');
      store.restorePlayerDeletions(input);
      return;
    }
    if (action === 'export-session-revocations' && !id) {
      console.log(JSON.stringify(store.sessionRevocations()));
      return;
    }
    if (action === 'restore-session-revocations' && !id) {
      const input: unknown = JSON.parse(readFileSync(0, 'utf8'));
      if (!Array.isArray(input) || !input.every(isProviderSession)) throw new Error('Invalid session revocation records');
      store.restoreSessionRevocations(input);
      return;
    }
    if (!id || !rankedIdPattern.test(id)) throw new Error('Supply a player ID or run ID');
    if (action === 'delete-player') {
      const deletion = store.deletePlayer(id);
      if (!deletion) throw new Error('No matching record');
      console.info(JSON.stringify({ event: 'leaderboardProfileDeleted', playerId: id, ...deletion }));
    } else if (action === 'disqualify' || action === 'reinstate') {
      if (!store.setDisqualified(id, action === 'disqualify')) throw new Error('No matching record');
    } else {
      throw new Error('Choose delete-player, disqualify, reinstate, export-deletions, restore-deletions, export-session-revocations or restore-session-revocations');
    }
  } finally {
    store.close();
  }
}

export async function runLeaderboard(command: string, destination?: string): Promise<void> {
  const env = process.env;
  const filename = env.LEADERBOARD_DB_PATH;
  if (!filename) throw new Error('LEADERBOARD_DB_PATH is required');
  if (command === 'backup') {
    if (!destination) throw new Error('Supply a new filename for the leaderboard snapshot');
    await backupLeaderboard(filename, destination);
    return;
  }

  // Explicit private staging composition only. This never opens admissions.
  const shops = env.LEADERBOARD_PROFILE_SHOPS ?? 'off';
  if (shops !== 'off' && (shops !== 'on' || env.LEADERBOARD_MODE !== 'staging'))
    throw Error('Profile shops require explicit staging mode');
  if (shops === 'on' && (env.LEADERBOARD_ADMISSIONS === 'open' || publicReadsEnabled(env.LEADERBOARD_PUBLIC_READS)))
    throw Error('Profile shops require private admissions and disabled public reads');
  const verifyTrade = createTradeDispatch(resolve(dirname(process.argv[1]), 'trade-proof.mjs'));
  const store = new LeaderboardStore(filename, shops === 'on' ? db => createProfileShopStore(db, verifyTrade) : undefined);
  try {
    const { LEADERBOARD_BOARD_OPENS_AT: opens, LEADERBOARD_BOARD_CLOSES_AT: closes, LEADERBOARD_BOARD_FINISH_BY: finish } = env;
    const predecessor = env.LEADERBOARD_BOARD_SUCCESSOR_OF;
    if (opens || closes || finish || predecessor) {
      const id = env.LEADERBOARD_BOARD_RULESET || rankedDungeonV1.id;
      const ruleset = shops === 'on' && id === rankedDungeonV5.id ? rankedDungeonV5 : playableDungeonRuleset(id);
      if (!ruleset) throw new Error('Unknown LEADERBOARD_BOARD_RULESET');
      store.publishRuleset({ ...ruleset, opensAt: readUtcTime('LEADERBOARD_BOARD_OPENS_AT', opens),
        closesAt: readUtcTime('LEADERBOARD_BOARD_CLOSES_AT', closes), finishBy: readUtcTime('LEADERBOARD_BOARD_FINISH_BY', finish),
      }, predecessor || undefined);
    }
    if (command === 'migrate') {
      store.close();
      return;
    }

    const mode = env.LEADERBOARD_MODE ?? 'production';
    if (mode !== 'production' && mode !== 'staging') throw new Error('Invalid LEADERBOARD_MODE');
    const stagingFile = env.LEADERBOARD_STAGING_TOKEN_FILE;
    if (mode === 'production' && stagingFile) throw new Error('Production must not configure a staging token');
    const stagingToken = stagingFile ? readFileSync(stagingFile, 'utf8').trim() : undefined;
    if (stagingToken !== undefined && !/^[A-Za-z0-9_-]{32,128}$/.test(stagingToken)) {
      throw new Error('Staging token must be 32–128 base64url characters');
    }
    const port = Number(env.LEADERBOARD_PORT ?? 8080);
    if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('Invalid LEADERBOARD_PORT');
    const cutoff = env.LEADERBOARD_SESSION_ISSUED_AFTER;
    const issuedAfter = cutoff ? readUtcTime('LEADERBOARD_SESSION_ISSUED_AFTER', cutoff) : undefined;
    const verifySession = supabaseSessionVerifier(env.LEADERBOARD_SUPABASE_URL, env.LEADERBOARD_SUPABASE_PUBLISHABLE_KEY, issuedAfter);
    const workerFile = env.LEADERBOARD_WORKER_TOKEN_FILE;
    const server = createLeaderboardApi(store, { origins: allowedOrigins(env.LEADERBOARD_ALLOWED_ORIGINS), stagingToken, verifySession,
      workerToken: workerFile ? workerToken(workerFile) : undefined,
      publicReads: publicReadsEnabled(env.LEADERBOARD_PUBLIC_READS),
      admissions: admissionsPolicy(env.LEADERBOARD_ADMISSIONS, env.LEADERBOARD_PILOT_PLAYER_IDS) });
    store.finishes.expire();
    store.shops?.expire(Date.now());
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, env.LEADERBOARD_HOST ?? '0.0.0.0', resolve);
    });
    const address = server.address();
    if (address && typeof address !== 'string') console.log(`Leaderboard API listening on port ${address.port}`);
    const prune = setInterval(() => {
      try { store.finishes.expire(); store.shops?.expire(Date.now()); }
      catch (error) { console.error('Leaderboard could not expire replay evidence', error); }
    }, 15 * 60_000).unref();
    const stop = () => {
      clearInterval(prune);
      server.close(() => store.close());
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    store.close();
    throw error;
  }
}
