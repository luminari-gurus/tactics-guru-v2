// Local, offline three-job witness only. The schema is fixed here, never supplied
// by the snapshot. Omit identity fields and target-only settlement metadata.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const schema = [
  ['player_profiles', 'id alias deleted_at'],
  ['rulesets', 'id encounter_policy replay_version rules_version rng_version content_version scoring_version material_loot gathering opens_at closes_at finish_by'],
  ['ranked_attempts', 'run_id player_id start_key ruleset_id seed status created_at run_alias'],
  ['ranked_finish_jobs', 'run_id digest received_at status reason replay checkpoint revision lease_id lease_until'],
].map(([table, names]) => {
  const columns = names.split(' ');
  return { table, columns,
    select: `SELECT ${columns.join(', ')} FROM ${table} ORDER BY ${columns[0]}`,
    insert: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})` };
});

export function fromSQLite(sql) {
  sql.exec('BEGIN');
  try {
    return Object.fromEntries(schema.map(({ table, select }) =>
      [table, sql.prepare(select).all().map(row => ({ ...row }))]));
  } finally {
    sql.exec('ROLLBACK');
  }
}

export async function fromD1(db) {
  const rows = await db.batch(schema.map(({ select }) => db.prepare(select)));
  return Object.fromEntries(schema.map(({ table }, i) => [table, rows[i].results]));
}

// Only expose the target to the harness after commit AND exact readback.
// Reject nonempty targets inside the write batch via the singleton primary key.
export async function copyPending(db, snapshot) {
  const counts = [1, 2, 3, 3];
  if (schema.some(({ table }, i) => snapshot[table].length !== counts[i])) throw Error('Incomplete fixture');
  for (const job of snapshot.ranked_finish_jobs) {
    if (job.status !== 'pending' || !job.checkpoint || !job.lease_id ||
        Buffer.byteLength(job.replay) > 262144 || Buffer.byteLength(job.checkpoint) > 262144 ||
        createHash('sha256').update(job.replay).digest('hex') !== job.digest) throw Error('Invalid evidence');
  }
  const guard = `INSERT INTO finish_sweep (id, after_row) SELECT 1, 0 WHERE
    ${schema.map(({ table }) => 'EXISTS (SELECT 1 FROM ' + table + ')').join(' OR ')}`;
  const inserts = schema.flatMap(({ table, columns, insert }) =>
    snapshot[table].map(row => db.prepare(insert).bind(...columns.map(name => row[name]))));
  await db.batch([db.prepare(guard), ...inserts]);
  if (!isDeepStrictEqual(await fromD1(db), snapshot)) throw Error('Copy readback mismatch');
  return db;
}
