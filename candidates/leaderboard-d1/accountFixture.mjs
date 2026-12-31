import { readFile } from 'node:fs/promises';
import { fixture } from './dispatchFixture.mjs';

export async function accountFixture(t, runtime) {
  const f = await fixture(t, null, runtime);
  const migration = await readFile(new URL('./0009-accounts.sql', import.meta.url), 'utf8');
  await f.db.batch(migration.split(/;(?=\s*$)/m).filter(s => s.trim()).map(s => f.db.prepare(s)));
  return f;
}

export async function publish(db, board) {
  await db.prepare(`INSERT INTO rulesets (id, opens_at, closes_at, finish_by, encounter_policy,
    replay_version, rules_version, rng_version, content_version, scoring_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(board.id, board.opensAt, board.closesAt, board.finishBy,
      board.encounterPolicy, board.replayVersion, board.rulesVersion, board.rngVersion,
      board.contentVersion, board.scoringVersion).run();
}
