import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { encodeAccountInventory } from '../../src/domain/accountInventory';
import { backupLeaderboard } from '../../src/server/leaderboard/backup';
import { leaderboardMigrations, migrate } from '../../src/server/leaderboard/migrations';
import { ProfileInventories, storedInventory } from '../../src/server/leaderboard/profileInventories';

it('adopts populated private shop rows, survives reopening and leaves the schema 10 recovery copy readable', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'profile-adoption-'));
  const file = join(directory, 'original.sqlite'), recovery = join(directory, 'recovery.sqlite');
  const balance = { materials: [{ materialId: 'material:leather-scrap', quantity: 35 }], dungeons: [],
    wallet: { silver: 8, revision: 3 } } as const;
  const text = encodeAccountInventory(balance)!;
  let db = new DatabaseSync(file);
  try {
    for (const migration of leaderboardMigrations.slice(0, 10)) db.exec(migration);
    db.exec(`PRAGMA user_version = 10;
      INSERT INTO player_profiles(id,issuer,subject,created_at) VALUES ('existing','issuer','subject',1);
      CREATE TABLE profile_inventories (player_id TEXT PRIMARY KEY REFERENCES player_profiles(id), envelope TEXT NOT NULL) STRICT;`);
    db.prepare('INSERT INTO profile_inventories VALUES (?, ?)').run('existing', text);
    await backupLeaderboard(file, recovery);
    migrate(db);
    db.close();
    db = new DatabaseSync(file);
    migrate(db);
    expect(storedInventory(db, 'existing')).toEqual(balance);
    expect(db.prepare('SELECT envelope FROM profile_inventories').get()?.envelope).toBe(text);
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(leaderboardMigrations.length);
    // A rollback after any new writes must preserve both the balance and its
    // receipt. Reopen a fresh post-upgrade backup with a compatible reader.
    const live = join(directory, 'with-writes.sqlite');
    const effect = { grant: [{ materialId: 'material:leather-scrap', quantity: 4 }],
      xp: 7, spend: [], learn: [], deposit: [], remove: [] } as const;
    expect(new ProfileInventories(db).applyVerified('existing', 'craft:1', effect)).toMatchObject({ ok: true, repeated: false });
    await backupLeaderboard(file, live);
    db.close();
    db = new DatabaseSync(live);
    migrate(db);
    expect(new ProfileInventories(db).applyVerified('existing', 'craft:1', effect)).toMatchObject({ ok: true, repeated: true });
    expect(storedInventory(db, 'existing')).toMatchObject({ materials: [{ quantity: 39 }], progress: { xp: 7 } });
    db.close();
    db = new DatabaseSync(recovery, { readOnly: true });
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(10);
    expect(storedInventory(db, 'existing')).toEqual(balance);
  } finally {
    if (db.isOpen) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
