import assert from 'node:assert/strict';

// The protected target digest covers the complete board, including the fixed window.
// Pins come from the verified build, never from an HTTP request or the database.
export function checkBoard(board, pins, now = Date.now()) {
  assert.equal(pins?.id, 'ranked-dungeon-feats-seven-v1');
  assert(board && typeof board === 'object', 'Missing approved board');
  const { opensAt, closesAt, finishBy, ...approved } = board;
  assert.deepEqual(approved, pins, 'Board pins differ from the reviewed Worker');
  assert([opensAt, closesAt, finishBy].every(Number.isSafeInteger) &&
    0 <= opensAt && opensAt <= now && now < closesAt && closesAt <= finishBy, 'Invalid or inactive board window');
}

const inspect = `SELECT id, encounter_policy AS encounterPolicy, replay_version AS replayVersion,
  rules_version AS rulesVersion, rng_version AS rngVersion, content_version AS contentVersion,
  scoring_version AS scoringVersion, opens_at AS opensAt, closes_at AS closesAt, finish_by AS finishBy,
  material_loot AS materialLoot, gathering, EXISTS(SELECT 1 FROM ranked_admission_rollovers) AS rollover
  FROM rulesets LIMIT 2`;

export async function boardPresent(query, board) {
  const rows = await query(inspect);
  assert(Array.isArray(rows));
  if (!rows.length) return false;
  assert.deepEqual(rows, [{ ...board, materialLoot: null, gathering: null, rollover: 0 }],
    'Expected exactly the approved seven-feat board with no rollover');
  return true;
}

// Share the read-only eligibility check with the conditional insert.
const eligible = `NOT EXISTS (SELECT 1 FROM ranked_admission_rollovers)
  AND NOT EXISTS (SELECT 1 FROM ranked_attempts)
  AND NOT EXISTS (SELECT 1 FROM ranked_results)
  AND NOT EXISTS (SELECT 1 FROM ranked_disqualifications)
  AND NOT EXISTS (SELECT 1 FROM ranked_finish_jobs)
  AND (? = 'staging' OR (
    EXISTS (SELECT 1 FROM finish_sweep WHERE id = 1 AND after_row = 0)
    AND NOT EXISTS (SELECT 1 FROM player_profiles)
    AND NOT EXISTS (SELECT 1 FROM profile_inventories)
    AND NOT EXISTS (SELECT 1 FROM profile_inventory_receipts)
    AND NOT EXISTS (SELECT 1 FROM revoked_provider_sessions)
    AND NOT EXISTS (SELECT 1 FROM deleted_player_identities)
    AND NOT EXISTS (SELECT 1 FROM provider_logout_jobs)
  ))`;

export async function checkEmptyAuth(query) {
  const rows = await query(`SELECT 1 FROM user UNION ALL SELECT 1 FROM session
    UNION ALL SELECT 1 FROM account UNION ALL SELECT 1 FROM verification LIMIT 1`);
  assert.deepEqual(rows, [], 'Expected empty production auth');
}

export async function checkGameState(query, environment) {
  assert.deepEqual(await query(`SELECT 1 WHERE NOT (${eligible})`, [environment]), [], 'Unexpected game state');
}

export async function ensureBoard(query, board, register) {
  if (await boardPresent(query, board)) return;
  assert(register, 'Missing approved seven-feat board');
  await register.beforeInsert();
  await query(`INSERT INTO rulesets (id, encounter_policy, replay_version, rules_version, rng_version,
    content_version, scoring_version, opens_at, closes_at, finish_by)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM rulesets) AND ${eligible}`,
  [board.id, board.encounterPolicy, board.replayVersion, board.rulesVersion, board.rngVersion,
    board.contentVersion, board.scoringVersion, board.opensAt, board.closesAt, board.finishBy, register.environment]);
  assert(await boardPresent(query, board), 'Missing approved seven-feat board');
}
