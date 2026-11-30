import { link, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

export async function backupLeaderboard(filename: string, destination: string): Promise<void> {
  const directory = await mkdtemp(join(dirname(destination), '.leaderboard-backup-'));
  try {
    const temporary = join(directory, 'snapshot.sqlite');
    const source = new DatabaseSync(filename, { readOnly: true });
    try {
      await backup(source, temporary, { rate: 32 });
    } finally {
      source.close();
    }
    const copy = new DatabaseSync(temporary, { readOnly: true });
    try {
      const integrity = copy.prepare('PRAGMA quick_check').all();
      if (integrity.length !== 1 || integrity[0].quick_check !== 'ok' ||
        copy.prepare('PRAGMA foreign_key_check').get()) {
        throw new Error('Leaderboard snapshot failed integrity checks');
      }
    } finally {
      copy.close();
    }
    // Publish the checked snapshot beside the temporary file without replacing any existing file.
    await link(temporary, destination);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}
