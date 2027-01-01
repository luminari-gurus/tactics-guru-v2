import type { RankedDungeonInput } from '../../domain/rankedDungeonAdmission';
import { isAccountAction, type RankedAccountAction } from '../../domain/rankedShop';
import type { DatabaseSync } from 'node:sqlite';
import { encodeAccountInventory, type AccountInventory } from '../../domain/accountInventory';
import { storedInventory as inventory } from './profileInventories';
import { canonical } from '../../domain/contentIdentity';
import { matchesIssuedDungeon, type RankedDungeonAdmission } from '../../domain/rankedDungeonAdmission';
import { prepareRankedDungeonReplay, type verifyRankedShopRequest } from '../../domain/rankedDungeonReplay';
import { rankedDungeonV4, rankedDungeonV5, rankedDungeonV6, profileRuleset, rankedShopRuleset } from '../../domain/rankedDungeonVersions';
import { readIssuedOpening, profileOpening, shopBalance } from '../../domain/shopBalance';
import type { AttemptShops } from './attemptShops';
import { transaction } from './migrations';
import { commitProfileTrade, type ShopOwner } from './profileShop';
import type { VerifiedSession } from './session';

/**
 * Opt-in profile storage for the unpublished shop board. No default migration or
 * admission change. Install only in a private database with the leaderboard schema.
 * Both tables must be on the same connection as the account and issued attempt.
 */
export function installProfileShopLedger(db: DatabaseSync) {
  transaction(db, () => db.exec(`
    CREATE TABLE IF NOT EXISTS ranked_shop_journals (
      run_id TEXT PRIMARY KEY REFERENCES ranked_attempts(run_id),
      opening TEXT NOT NULL,
      accepted_prefix TEXT
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS discard_trade_prefix_after_finish AFTER UPDATE OF status ON ranked_finish_jobs
      WHEN NEW.status IN ('verified', 'rejected') BEGIN
        UPDATE ranked_shop_journals SET accepted_prefix = NULL WHERE run_id = NEW.run_id;
      END;
    CREATE TRIGGER IF NOT EXISTS discard_trade_prefix_after_retirement AFTER UPDATE OF status ON ranked_attempts
      WHEN NEW.status <> 'open' BEGIN
        UPDATE ranked_shop_journals SET accepted_prefix = NULL WHERE run_id = NEW.run_id;
      END;
    CREATE TRIGGER IF NOT EXISTS scrub_profile_shops AFTER UPDATE OF deleted_at ON player_profiles
      WHEN NEW.deleted_at IS NOT NULL BEGIN
        DELETE FROM ranked_shop_journals WHERE run_id IN (SELECT run_id FROM ranked_attempts WHERE player_id = NEW.id);
      END;
  `));
}

/** Called by the trusted issuer inside the same transaction as a fresh attempt.
 * No client inventory or request key is accepted as an opening balance. */
export function pinShopOpening(db: DatabaseSync, runId: string) {
  if (!db.isTransaction) throw Error('Shop issuance requires an active transaction');
  const row = db.prepare(`SELECT a.player_id AS id, a.ruleset_id AS board FROM ranked_attempts a
    JOIN player_profiles p ON p.id = a.player_id
    WHERE a.run_id = ? AND a.status = 'open' AND a.ruleset_id IN (?, ?, ?) AND p.deleted_at IS NULL`)
    .get(runId, rankedDungeonV4.id, rankedDungeonV5.id, rankedDungeonV6.id);
  if (!row) throw Error('Missing shop attempt');
  const source = inventory(db, row.id as string);
  const opening = profileRuleset(row.board) ? profileOpening(source) : shopBalance(source);
  db.prepare('INSERT INTO ranked_shop_journals (run_id, opening) VALUES (?, ?)').run(runId, canonical(opening));
  return opening;
}

interface History {
  admission: RankedDungeonAdmission;
  accepted: string | null;
}

/** Expand only an accepted prefix read from this owner's private ledger.
 * The resulting decisions can be fed straight back to the existing finish outbox. */
function recoverCommands(history: History): (RankedDungeonInput | RankedAccountAction)[] | null {
  if (history.accepted === null) return [];
  const parsed = prepareRankedDungeonReplay(history.accepted, history.admission, history.admission.playerId);
  if (!parsed.ok) return null;
  const last = parsed.replay.inputs.at(-1);
  if (!isAccountAction(last)) return null;
  const commands: (RankedDungeonInput | RankedAccountAction)[] = [];
  for (const group of parsed.replay.inputs) {
    if (group.type === 'walk') {
      for (const destination of group.cells) commands.push({ type: 'walk', destination });
    } else if (group.type === 'combat') {
      for (const decision of group.decisions) {
        if (decision.type === 'reload') {
          if (decision.atCommand === undefined) return null;
          commands.push({ type: 'reload', atCommand: decision.atCommand });
        } else commands.push({ type: 'combat', decision });
      }
    } else commands.push(group);
  }
  return commands;
}

// One API owns the database and all verification jobs. Share this guard across
// request handles. If the API stops, no outstanding worker can publish a write.
const verifying = new WeakMap<DatabaseSync, Set<string>>();

/** The caller verifies the bearer. Session and ownership are rechecked on every read, including under the writer lock. */
export function profileShopLedger(db: DatabaseSync, session: VerifiedSession, runId: string, now: () => number = Date.now,
  verify?: typeof verifyRankedShopRequest) {
  const pending = verifying.get(db) ?? new Set<string>();
  verifying.set(db, pending);
  function lookup(): History | null {
    if (!Number.isSafeInteger(session.expiresAt) || session.expiresAt <= now()) return null;
    const row = db.prepare(`SELECT p.id AS playerId, a.seed, a.created_at AS createdAt, j.opening, j.accepted_prefix AS accepted,
      r.opens_at AS opensAt, r.closes_at AS closesAt, r.finish_by AS finishBy, r.id, r.encounter_policy AS encounterPolicy,
      r.replay_version AS replayVersion, r.rules_version AS rulesVersion, r.rng_version AS rngVersion,
      r.content_version AS contentVersion, r.scoring_version AS scoringVersion, r.material_loot AS materialLoot, r.gathering
      FROM ranked_shop_journals j JOIN ranked_attempts a ON a.run_id = j.run_id JOIN rulesets r ON r.id = a.ruleset_id
      JOIN player_profiles p ON p.id = a.player_id WHERE a.run_id = ? AND p.issuer = ? AND p.subject = ?
      AND p.deleted_at IS NULL AND a.status = 'open' AND r.finish_by > ?
      AND NOT EXISTS (SELECT 1 FROM revoked_provider_sessions WHERE issuer = ? AND session_id = ?)
      AND NOT EXISTS (SELECT 1 FROM ranked_finish_jobs WHERE run_id = a.run_id)`)
      .get(runId, session.issuer, session.subject, now(), session.issuer, session.sessionId);
    if (!row) return null;
    const { playerId, seed, createdAt, opening, accepted, ...ruleset } = row;
    const shopOpening = readIssuedOpening(ruleset.id, JSON.parse(opening as string));
    const admission = { playerId, runId, rulesetId: ruleset.id, seed, createdAt, status: 'open', ruleset, shopOpening };
    if (!shopOpening || typeof playerId !== 'string' || !matchesIssuedDungeon(admission, playerId, rankedShopRuleset(ruleset.id))) return null;
    return { admission, accepted: accepted as string | null };
  }

  // Any operation after a trade must contain the already accepted history verbatim.
  function extendsHistory(history: History, text: string, finish: boolean) {
    const { admission, accepted } = history;
    const parsed = prepareRankedDungeonReplay(text, admission, admission.playerId);
    if (!parsed.ok) return false;
    const prior = accepted === null ? null : prepareRankedDungeonReplay(accepted, admission, admission.playerId);
    if (prior !== null && !prior.ok) return false;
    const inputs = parsed.replay.inputs, previous = prior?.replay.inputs ?? [];
    // A recovered prefix is expanded to decisions, then grouped by the outbox.
    // Refuse alternate group boundaries before they can strand a paid trade.
    if (inputs.some((group, i) => (group.type === 'walk' || group.type === 'combat') &&
        inputs[i - 1]?.type === group.type)) return false;
    // Ranked capture always records an exact reload position. Do not accept
    // an older, unpositioned marker that cannot be reconstructed on recovery.
    if (inputs.some(group => group.type === 'combat' &&
      group.decisions.some(decision => decision?.type === 'reload' && decision.atCommand === undefined))) return false;
    if (inputs.length < previous.length) return false;
    try {
      if (canonical(inputs.slice(0, previous.length)) !== canonical(previous)) return false;
    } catch { return false; }
    // A finish cannot introduce an uncommitted trade. An exchange can add exactly one at the end.
    const suffix = inputs.slice(previous.length);
    return finish ? !suffix.some(isAccountAction)
      : isAccountAction(suffix.at(-1)) && !suffix.slice(0, -1).some(isAccountAction);
  }

  return {
    get busy() { return pending.has(runId) && !!lookup(); },
    recover() {
      if (pending.has(runId)) return null;
      const current = lookup();
      if (!current) return null;
      const commands = recoverCommands(current);
      if (!commands) return null;
      return { admission: current.admission, commands, balance: shopBalance(inventory(db, current.admission.playerId)) };
    },
    /** Check inside finish admission before the existing immutable queue insert. */
    acceptsFinish(text: string) {
      const current = lookup();
      return !pending.has(runId) && !!current && extendsHistory(current, text, true);
    },
    async exchange(text: string) {
      const current = lookup();
      if (pending.has(runId)) return { ok: false, reason: 'unavailable' } as const;
      if (!current || !extendsHistory(current, text, false)) return { ok: false, reason: 'changed' } as const;
      const playerId = current.admission.playerId;
      const authorized = () => lookup()?.admission.playerId === playerId;
      const storage: ShopOwner['storage'] = {
        source: 'profile', owner: playerId,
        async load() {
          return authorized() ? { ok: true, from: 'profile', inventory: inventory(db, playerId) }
            : { ok: false, reason: 'unavailable' };
        },
        async mutate(update: (value: AccountInventory) => AccountInventory) {
          return transaction(db, () => {
            const latest = lookup();
            if (!latest || latest.admission.playerId !== playerId || latest.accepted !== current.accepted)
              return { ok: false, reason: 'changed' } as const;
            const before = inventory(db, playerId), after = update(before);
            if (before === after) return { ok: true } as const;
            const envelope = encodeAccountInventory(after);
            if (!envelope) return { ok: false, reason: 'invalid' } as const;
            db.prepare(`INSERT INTO profile_inventories(player_id, envelope) VALUES (?, ?)
              ON CONFLICT(player_id) DO UPDATE SET envelope = excluded.envelope`).run(playerId, envelope);
            const saved = db.prepare('UPDATE ranked_shop_journals SET accepted_prefix = ? WHERE run_id = ?').run(text, runId);
            if (saved.changes !== 1) throw Error('Trade receipt write failed');
            return { ok: true } as const;
          });
        },
      };
      // Until verification commits or fails, the old prefix cannot prove that
      // a v6 workshop order did not consume the last inventory slot.
      if (current.admission.rulesetId === rankedDungeonV6.id) pending.add(runId);
      try {
        return await commitProfileTrade({ playerId, authorized, storage }, () => lookup()?.admission ?? null, text, now, verify);
      } finally { pending.delete(runId); }
    },
  };
}

/** Private composition root. Production runtime never opts in implicitly. */
export function createProfileShopStore(db: DatabaseSync, verify?: typeof verifyRankedShopRequest): AttemptShops {
  installProfileShopLedger(db);
  return {
    expire(now: number) {
      db.prepare(`UPDATE ranked_shop_journals SET accepted_prefix = NULL WHERE accepted_prefix IS NOT NULL AND run_id IN (
        SELECT a.run_id FROM ranked_attempts a JOIN rulesets r ON r.id = a.ruleset_id
        LEFT JOIN ranked_finish_jobs j ON j.run_id = a.run_id
        WHERE a.status <> 'open' OR r.finish_by <= ? OR j.status IN ('verified','rejected'))`).run(now);
    },
    pin: (runId: string) => pinShopOpening(db, runId),
    opening(runId: string) {
      const row = db.prepare('SELECT opening, ruleset_id FROM ranked_shop_journals JOIN ranked_attempts USING(run_id) WHERE run_id = ?').get(runId);
      return row ? readIssuedOpening(row.ruleset_id, JSON.parse(row.opening as string)) : null;
    },
    forSession: (session: VerifiedSession, runId: string) => profileShopLedger(db, session, runId, Date.now, verify),
  };
}
