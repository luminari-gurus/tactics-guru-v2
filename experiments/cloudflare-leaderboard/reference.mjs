import { DatabaseSync } from 'node:sqlite';
import { RankedStandings } from '../../src/server/leaderboard/standings.ts';
import { fixtures } from './model.mjs';

// Exercise the existing read implementation without opening a store or starting HTTP.
export function reference() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE rulesets(id, scoring_version, opens_at);
    INSERT INTO rulesets VALUES ('sun','floors-then-battles-v1',1),
      ('moon','floors-then-battles-v1',2), ('future','floors-then-battles-v1',4),
      ('other','fictional',3);
    CREATE TABLE player_profiles(id PRIMARY KEY, deleted_at);
    CREATE TABLE ranked_attempts(run_id PRIMARY KEY, run_alias);
    CREATE TABLE ranked_results(run_id PRIMARY KEY, player_id, ruleset_id, floors_cleared, battles_won, accepted_at);
    CREATE TABLE ranked_disqualifications(run_id PRIMARY KEY);
  `);
  const standings = new RankedStandings(db);
  return {
    finish(board, index) {
      const row = fixtures[index];
      const run = board + '-' + row.id;
      db.prepare('INSERT OR IGNORE INTO player_profiles VALUES (?, ?)').run(row.player, row.deleted ? 1 : null);
      db.prepare('INSERT OR IGNORE INTO ranked_attempts VALUES (?, ?)').run(run, row.alias);
      if (row.excluded) db.prepare('INSERT OR IGNORE INTO ranked_disqualifications VALUES (?)').run(run);
      db.prepare('INSERT OR IGNORE INTO ranked_results VALUES (?, ?, ?, ?, ?, ?)')
        .run(run, row.player, board, row.floors, row.battles, row.time);
    },
    read: board => standings.publicBoard(3, board),
    close: () => db.close(),
  };
}
