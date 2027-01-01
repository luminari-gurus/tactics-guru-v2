import { productionFeatBoard as board } from '../../src/domain/rankedDungeonVersions.ts';
import { sessionGuard } from './lifecycle.mjs';

// Internal storage only. The caller resolves the player and admission decision.
export const issuedAttempts = `SELECT a.run_id AS runId, a.player_id AS playerId, a.seed,
    a.ruleset_id AS rulesetId, a.status, a.created_at AS createdAt,
    r.id, r.encounter_policy AS encounterPolicy, r.replay_version AS replayVersion,
    r.rules_version AS rulesVersion, r.rng_version AS rngVersion, r.content_version AS contentVersion,
    r.scoring_version AS scoringVersion, r.opens_at AS opensAt, r.closes_at AS closesAt,
    r.finish_by AS finishBy, r.material_loot AS materialLoot, r.gathering
  FROM ranked_attempts a JOIN rulesets r ON r.id = a.ruleset_id
  JOIN player_profiles p ON p.id = a.player_id
  WHERE p.deleted_at IS NULL AND a.created_at IS NOT NULL AND r.finish_by IS NOT NULL`;

const selectAttempt = issuedAttempts + ' AND p.id = ?';

export function stored(row) {
  if (!row) return undefined;
  const { runId, playerId, seed, rulesetId, status, createdAt, ...ruleset } = row;
  if (ruleset.materialLoot === null) delete ruleset.materialLoot;
  if (ruleset.gathering === null) delete ruleset.gathering;
  return { runId, playerId, seed, rulesetId, status, createdAt, ruleset };
}

export async function getAttempt(db, { trustedPlayerId }, runId) {
  return stored(await db.prepare(selectAttempt + ' AND a.run_id = ?').bind(trustedPlayerId, runId).first());
}

const byKey = (db, player, key) => db.prepare(selectAttempt + ' AND a.start_key = ?').bind(player, key);

export async function getAttemptByStartKey(db, { trustedPlayerId }, key) {
  return stored(await byKey(db, trustedPlayerId, key).first());
}

function identity() {
  return { runId: crypto.randomUUID(), seed: crypto.getRandomValues(new Uint32Array(1))[0] };
}

export function validStartKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(key);
}

export async function startAttempt(db, player, key, { admit, sevenOnly = false, now = Date.now(), generate = identity, session }) {
  if (!validStartKey(key)) throw new TypeError('Invalid start request key');
  if (admit !== true) return getAttemptByStartKey(db, player, key);
  const { trustedPlayerId } = player;
  const { runId, seed } = generate();
  const guard = sessionGuard(session);
  // Only a fully published window can issue. A successor cuts admission short
  // without changing the predecessor's stored closesAt or finishBy.
  const pins = sevenOnly ? ` AND r.id = ? AND r.encounter_policy = ? AND r.replay_version = ?
    AND r.rules_version = ? AND r.rng_version = ? AND r.content_version = ? AND r.scoring_version = ?
    AND r.material_loot IS NULL AND r.gathering IS NULL` : '';
  const args = sevenOnly ? [board.id, board.encounterPolicy, board.replayVersion, board.rulesVersion,
    board.rngVersion, board.contentVersion, board.scoringVersion] : [];
  const [, result] = await db.batch([
    db.prepare(`INSERT INTO ranked_attempts
        (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
      SELECT ?, p.id, ?, r.id, ?, 'open', ?, p.alias
      FROM player_profiles p CROSS JOIN rulesets r
      LEFT JOIN ranked_admission_rollovers link ON link.predecessor_id = r.id
      LEFT JOIN rulesets successor ON successor.id = link.successor_id
      WHERE p.id = ? AND p.deleted_at IS NULL AND p.alias IS NOT NULL${guard.sql}${pins}
        AND r.closes_at IS NOT NULL AND r.opens_at <= ? AND ? < COALESCE(successor.opens_at, r.closes_at)
      ON CONFLICT(player_id, start_key) DO NOTHING`)
      .bind(runId, key, seed, now, trustedPlayerId, ...guard.args, ...args, now, now),
    byKey(db, trustedPlayerId, key),
  ]);
  return stored(result.results[0]);
}

export async function receipt(db, { trustedPlayerId }, runId) {
  const row = await db.prepare(`SELECT j.status, j.reason FROM ranked_finish_jobs j
    JOIN ranked_attempts a USING (run_id) JOIN player_profiles p ON p.id = a.player_id
    WHERE p.id = ? AND p.deleted_at IS NULL AND a.run_id = ?`).bind(trustedPlayerId, runId).first();
  if (!row) return undefined;
  return row.status === 'rejected' ? { runId, ...row } : { runId, status: row.status };
}
