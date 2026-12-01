import { readFileSync } from 'node:fs';
import { rankedIdPattern } from '../../domain/rankedDungeonAdmission';
import { rankedDungeonV1 } from '../../domain/rankedDungeonVersions';
import { createLeaderboardApi } from './api';
import { backupLeaderboard } from './backup';
import { supabaseSessionVerifier } from './session';
import { LeaderboardStore } from './store';
import { workerToken } from './workerCredentials';

function readBoardTime(name: string, value: string | undefined): number {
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

export function moderateLeaderboard(action?: string, id?: string): void {
  if (!id || !rankedIdPattern.test(id) || !['delete-player', 'disqualify', 'reinstate'].includes(action ?? '')) {
    throw new Error('Supply delete-player <player ID>, disqualify <run ID> or reinstate <run ID>');
  }
  const filename = process.env.LEADERBOARD_DB_PATH;
  if (!filename) throw new Error('LEADERBOARD_DB_PATH is required');
  const store = new LeaderboardStore(filename);
  try {
    const changed = action === 'delete-player' ? store.deletePlayer(id) : store.setDisqualified(id, action === 'disqualify');
    if (!changed) throw new Error('No matching record');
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

  const store = new LeaderboardStore(filename);
  try {
    const { LEADERBOARD_BOARD_OPENS_AT: opens, LEADERBOARD_BOARD_CLOSES_AT: closes, LEADERBOARD_BOARD_FINISH_BY: finish } = env;
    if (opens || closes || finish) {
      store.publishRuleset({ ...rankedDungeonV1, opensAt: readBoardTime('LEADERBOARD_BOARD_OPENS_AT', opens),
        closesAt: readBoardTime('LEADERBOARD_BOARD_CLOSES_AT', closes), finishBy: readBoardTime('LEADERBOARD_BOARD_FINISH_BY', finish) });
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
    const verifySession = supabaseSessionVerifier(env.LEADERBOARD_SUPABASE_URL, env.LEADERBOARD_SUPABASE_PUBLISHABLE_KEY);
    const workerFile = env.LEADERBOARD_WORKER_TOKEN_FILE;
    const server = createLeaderboardApi(store, { origins: allowedOrigins(env.LEADERBOARD_ALLOWED_ORIGINS), stagingToken, verifySession,
      workerToken: workerFile ? workerToken(workerFile) : undefined,
      publicReads: publicReadsEnabled(env.LEADERBOARD_PUBLIC_READS),
      admissions: admissionsPolicy(env.LEADERBOARD_ADMISSIONS, env.LEADERBOARD_PILOT_PLAYER_IDS) });
    store.finishes.expire();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, env.LEADERBOARD_HOST ?? '0.0.0.0', resolve);
    });
    const address = server.address();
    if (address && typeof address !== 'string') console.log(`Leaderboard API listening on port ${address.port}`);
    const prune = setInterval(() => {
      try { store.finishes.expire(); }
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
