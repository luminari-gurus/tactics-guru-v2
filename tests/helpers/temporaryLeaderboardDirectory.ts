import { mkdtempSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function temporaryLeaderboardDirectory(prefix: string) {
  // Match leaderboard-persistence.test.mjs on CI. Keep file-backed SQLite,
  // WAL and FULL synchronization while avoiding the VM disk's flush latency.
  const create = (root: string) => mkdtempSync(join(root, prefix));
  if (process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true') {
    try {
      const { bavail, bsize } = statfsSync('/dev/shm');
      if (bavail * bsize >= 64 * 1024 * 1024) return create('/dev/shm');
    } catch { /* Fall back to the normal temporary directory. */ }
  }
  return create(tmpdir());
}
