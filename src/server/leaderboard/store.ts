import { ProfileInventories } from './profileInventories.ts';
import type { AttemptShops } from './attemptShops';
import { rankedShopRuleset } from '../../domain/rankedDungeonVersions.ts';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { RankedDungeonAttempt } from '../../domain/rankedDungeon';
import { RankedFinishJobs } from './finishJobs.ts';
import { migrate, transaction } from './migrations.ts';
import { PilotMetrics, pilotByDatabase } from './pilotMetrics.ts';
import { RankedStandings } from './standings.ts';
import type { ProviderSession } from './session';

export interface Ruleset {
  readonly id: string;
  readonly encounterPolicy: string;
  readonly replayVersion: number;
  readonly rulesVersion: number;
  readonly rngVersion: number;
  readonly contentVersion: string;
  readonly scoringVersion: string;
  /** Crafting pins; absent for rulesets before ranked-dungeon-v3. */
  readonly materialLoot?: string;
  readonly gathering?: string;
  readonly opensAt: number;
  readonly closesAt: number;
  readonly finishBy: number;
}

export interface StoredAttempt extends RankedDungeonAttempt {
  readonly ruleset: Ruleset;
  readonly createdAt: number;
}

interface PlayerProfile {
  readonly id: string;
  readonly alias: string | null;
}

const rulesetFields = `r.id, r.encounter_policy AS encounterPolicy, r.replay_version AS replayVersion,
  r.rules_version AS rulesVersion, r.rng_version AS rngVersion, r.content_version AS contentVersion,
  r.scoring_version AS scoringVersion, r.material_loot AS materialLoot, r.gathering AS gathering,
  r.opens_at AS opensAt, r.closes_at AS closesAt, r.finish_by AS finishBy`;
/** SQLite returns NULL for unpinned crafting; rulesets omit those keys. */
function storedRuleset({ materialLoot, gathering, ...ruleset }: Ruleset): Ruleset {
  return { ...ruleset, ...(materialLoot == null ? {} : { materialLoot }), ...(gathering == null ? {} : { gathering }) };
}
const attemptFields = `SELECT a.run_id AS runId, a.player_id AS playerId, a.seed, a.ruleset_id AS rulesetId,
  a.status, a.created_at AS createdAt, ${rulesetFields}
  FROM ranked_attempts a JOIN rulesets r ON r.id = a.ruleset_id WHERE a.player_id = ?`;

function storedAttempt(row: unknown): StoredAttempt | undefined {
  if (row === undefined) return undefined;
  const { runId, playerId, seed, rulesetId, status, createdAt, ...ruleset } =
    row as Omit<StoredAttempt, 'ruleset'> & Ruleset;
  return { runId, playerId, seed, rulesetId, status, createdAt, ruleset: storedRuleset(ruleset) };
}

const deletedIssuer = 'deleted';
const identityDigest = (issuer: string, subject: string) =>
  createHash('sha256').update(JSON.stringify([issuer, subject])).digest('hex');

export interface PlayerDeletion {
  readonly digest: string;
  readonly deletedAt: number;
}

export class LeaderboardStore {
  private readonly db: DatabaseSync;
  readonly finishes: RankedFinishJobs;
  readonly standings: RankedStandings;
  readonly pilot: PilotMetrics;

  readonly inventories: ProfileInventories;
  readonly shops?: AttemptShops;
  constructor(filename: string, enableShops?: (db: DatabaseSync) => AttemptShops) {
    const db = new DatabaseSync(filename);
    try {
      db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
      migrate(db);
      if (db.prepare('PRAGMA journal_mode = WAL').get()?.journal_mode !== 'wal') {
        throw new Error('Leaderboard database requires SQLite WAL mode');
      }
      db.exec('PRAGMA synchronous = FULL;');
      this.db = db;
      this.inventories = new ProfileInventories(db);
      this.shops = enableShops?.(db);
      this.finishes = new RankedFinishJobs(db, this.getAttempt.bind(this));
      this.standings = new RankedStandings(db);
      this.pilot = new PilotMetrics(db);
      pilotByDatabase.set(db, this.pilot);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  /** Use issuer and subject from a verified provider session. */
  ensurePlayer(issuer: string, subject: string): string | undefined {
    if (!issuer || issuer === deletedIssuer || !subject) throw new TypeError('Player identity requires issuer and subject');
    return transaction(this.db, () => {
      if (this.isPlayerDeleted(issuer, subject)) return undefined;
      this.db.prepare(`INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (issuer, subject) DO NOTHING`).run(randomUUID(), issuer, subject, Date.now());
      return this.db.prepare('SELECT id FROM player_profiles WHERE issuer = ? AND subject = ?')
        .get(issuer, subject)!.id as string;
    });
  }

  getPlayer(issuer: string, subject: string): PlayerProfile | undefined {
    return this.db.prepare('SELECT id, alias FROM player_profiles WHERE issuer = ? AND subject = ? AND deleted_at IS NULL')
      .get(issuer, subject) as PlayerProfile | undefined;
  }

  setAlias(playerId: string, alias: string, key: string, now = Date.now()): PlayerProfile | undefined {
    return transaction(this.db, () => {
      const current = this.db.prepare('SELECT alias_key FROM player_profiles WHERE id = ? AND deleted_at IS NULL').get(playerId);
      if (!current || (current.alias_key !== key && this.standings.hasOtherPublicAlias(key, playerId, now))) return;
      return this.db.prepare(`UPDATE player_profiles SET alias = ?, alias_key = ? WHERE id = ? AND deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM player_profiles WHERE alias_key = ? AND id <> ?)
        RETURNING id, alias`).get(alias, key, playerId, key, playerId) as PlayerProfile | undefined;
    });
  }

  isPlayerDeleted(issuer: string, subject: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM deleted_player_identities WHERE digest = ?')
      .get(identityDigest(issuer, subject));
  }

  playerDeletions(): PlayerDeletion[] {
    return this.db.prepare('SELECT digest, deleted_at AS deletedAt FROM deleted_player_identities ORDER BY deleted_at, digest')
      .all() as unknown as PlayerDeletion[];
  }

  private rememberDeletion(marker: PlayerDeletion): void {
    this.db.prepare(`INSERT INTO deleted_player_identities (digest, deleted_at) VALUES (?, ?)
      ON CONFLICT (digest) DO NOTHING`).run(marker.digest, marker.deletedAt);
  }

  private scrubPlayer(playerId: string, marker: PlayerDeletion): void {
    this.db.prepare('UPDATE ranked_attempts SET run_alias = NULL WHERE player_id = ?').run(playerId);
    this.db.prepare(`UPDATE player_profiles SET deleted_at = ?, issuer = ?, subject = ?, alias = NULL, alias_key = NULL
      WHERE id = ?`).run(marker.deletedAt, deletedIssuer, marker.digest, playerId);
    this.db.prepare(`UPDATE ranked_attempts SET status = 'abandoned'
      WHERE player_id = ? AND status = 'open'`).run(playerId);
    this.finishes.deletePlayerEvidence(playerId);
  }

  deletePlayer(playerId: string): PlayerDeletion | undefined {
    return transaction(this.db, () => {
      const profile = this.db.prepare('SELECT issuer, subject, deleted_at FROM player_profiles WHERE id = ?').get(playerId);
      if (!profile) return;
      if (typeof profile.deleted_at === 'number') return { digest: profile.subject as string, deletedAt: profile.deleted_at };
      const marker = { digest: identityDigest(profile.issuer as string, profile.subject as string), deletedAt: Date.now() };
      this.rememberDeletion(marker);
      this.scrubPlayer(playerId, marker);
      return marker;
    });
  }

  restorePlayerDeletions(markers: readonly PlayerDeletion[]): void {
    transaction(this.db, () => {
      const digests = new Map(markers.map(marker => [marker.digest, marker]));
      for (const marker of digests.values()) this.rememberDeletion(marker);
      const profiles = this.db.prepare('SELECT id, issuer, subject FROM player_profiles WHERE deleted_at IS NULL')
        .all() as { id: string; issuer: string; subject: string }[];
      for (const { id, issuer, subject } of profiles) {
        const marker = digests.get(identityDigest(issuer, subject));
        if (marker) this.scrubPlayer(id, marker);
      }
    });
  }

  setDisqualified(runId: string, disqualified: boolean): boolean {
    return transaction(this.db, () => {
      if (!this.db.prepare('SELECT 1 FROM ranked_results WHERE run_id = ?').get(runId)) return false;
      if (disqualified) {
        this.db.prepare(`INSERT INTO ranked_disqualifications (run_id, disqualified_at) VALUES (?, ?)
          ON CONFLICT (run_id) DO NOTHING`).run(runId, Date.now());
      } else {
        this.db.prepare('DELETE FROM ranked_disqualifications WHERE run_id = ?').run(runId);
      }
      return true;
    });
  }

  isSessionRevoked({ issuer, sessionId }: ProviderSession): boolean {
    return !!this.db.prepare('SELECT 1 FROM revoked_provider_sessions WHERE issuer = ? AND session_id = ?')
      .get(issuer, sessionId);
  }

  revokeSession({ issuer, sessionId }: ProviderSession): boolean {
    return this.db.prepare(`INSERT INTO revoked_provider_sessions (issuer, session_id) VALUES (?, ?)
      ON CONFLICT (issuer, session_id) DO NOTHING`).run(issuer, sessionId).changes > 0;
  }

  sessionRevocations(): ProviderSession[] {
    return this.db.prepare(`SELECT issuer, session_id AS sessionId FROM revoked_provider_sessions
      ORDER BY issuer, session_id`).all() as unknown as ProviderSession[];
  }

  restoreSessionRevocations(sessions: readonly ProviderSession[]): void {
    transaction(this.db, () => {
      for (const session of sessions) this.revokeSession(session);
    });
  }

  publishRuleset(ruleset: Ruleset, predecessorId?: string): void {
    transaction(this.db, () => {
      const existing = this.db.prepare(`SELECT ${rulesetFields} FROM rulesets r WHERE id = ?`).get(ruleset.id);
      if (existing) {
        if (Object.keys(existing).some(key => existing[key] !== (ruleset[key as keyof Ruleset] ?? null))) {
          throw new Error('Published ruleset is immutable');
        }
        if (predecessorId && !this.db.prepare(`SELECT 1 FROM ranked_admission_rollovers
          WHERE predecessor_id = ? AND successor_id = ?`).get(predecessorId, ruleset.id)) {
          throw new Error('Cannot change a published admission rollover');
        }
        return;
      }
      if (predecessorId) {
        // A private pilot must never shorten an existing public season. With
        // shops disabled after a restart that would also strand normal starts.
        if (rankedShopRuleset(ruleset.id) && !rankedShopRuleset(predecessorId))
          throw Error('A private profile board cannot replace a public season');
        const predecessor = this.db.prepare(`SELECT 1 FROM rulesets r WHERE r.id = ?
          AND r.opens_at < ? AND ? < r.closes_at
          AND NOT EXISTS (SELECT 1 FROM ranked_admission_rollovers WHERE predecessor_id = r.id)`)
          .get(predecessorId, ruleset.opensAt, ruleset.opensAt);
        if (!predecessor) throw new Error('Invalid admission rollover predecessor or opening time');
        if (this.db.prepare('SELECT 1 FROM ranked_attempts WHERE ruleset_id = ? AND created_at >= ?')
          .get(predecessorId, ruleset.opensAt)) throw new Error('Admission rollover would precede an issued attempt');
      }
      // A recorded successor shortens admission only, never the predecessor's published pins.
      if (this.db.prepare(`SELECT 1 FROM rulesets r
        LEFT JOIN ranked_admission_rollovers rollover ON rollover.predecessor_id = r.id
        LEFT JOIN rulesets successor ON successor.id = rollover.successor_id
        WHERE r.id IS NOT ? AND r.opens_at < ? AND ? < COALESCE(successor.opens_at, r.closes_at)`)
        .get(predecessorId ?? null, ruleset.closesAt, ruleset.opensAt)) {
        throw new Error('Ruleset start windows cannot overlap');
      }
      this.db.prepare(`INSERT INTO rulesets (id, encounter_policy, replay_version, rules_version, rng_version,
        content_version, scoring_version, material_loot, gathering, opens_at, closes_at, finish_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        ruleset.id, ruleset.encounterPolicy, ruleset.replayVersion, ruleset.rulesVersion, ruleset.rngVersion,
        ruleset.contentVersion, ruleset.scoringVersion, ruleset.materialLoot ?? null, ruleset.gathering ?? null,
        ruleset.opensAt, ruleset.closesAt, ruleset.finishBy,
      );
      if (predecessorId) this.db.prepare(`INSERT INTO ranked_admission_rollovers (predecessor_id, successor_id)
        VALUES (?, ?)`).run(predecessorId, ruleset.id);
    });
  }

  startAttempt(playerId: string, startKey: string, clock: () => number = Date.now, admit = true): StoredAttempt | undefined {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(startKey)) throw new TypeError('Invalid start request key');
    return transaction(this.db, () => {
      const existing = this.getAttemptByStartKey(playerId, startKey);
      if (existing || !admit) return existing;
      const now = clock();
      const ruleset = this.db.prepare(`SELECT r.id FROM rulesets r
        LEFT JOIN ranked_admission_rollovers rollover ON rollover.predecessor_id = r.id
        LEFT JOIN rulesets successor ON successor.id = rollover.successor_id
        WHERE r.opens_at <= ? AND ? < COALESCE(successor.opens_at, r.closes_at)`).get(now, now);
      if (!ruleset || (rankedShopRuleset(ruleset.id) && !this.shops)) return undefined;
      const runId = randomUUID();
      this.db.prepare(`INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
        VALUES (?, ?, ?, ?, ?, 'open', ?, (SELECT alias FROM player_profiles WHERE id = ?))`)
        .run(runId, playerId, startKey, ruleset.id as string, randomInt(2 ** 32), now, playerId);
      if (rankedShopRuleset(ruleset.id)) this.shops!.pin(runId);
      return this.getAttemptByStartKey(playerId, startKey)!;
    });
  }

  private withOpening(row: unknown): StoredAttempt | undefined {
    const attempt = storedAttempt(row);
    if (!attempt || !rankedShopRuleset(attempt.rulesetId)) return attempt;
    const shopOpening = this.shops?.opening(attempt.runId);
    return shopOpening ? { ...attempt, shopOpening } : undefined;
  }

  getAttemptByStartKey(playerId: string, startKey: string): StoredAttempt | undefined {
    return this.withOpening(this.db.prepare(attemptFields + ' AND a.start_key = ?').get(playerId, startKey));
  }

  getAttempt(playerId: string, runId: string): StoredAttempt | undefined {
    return this.withOpening(this.db.prepare(attemptFields + ' AND a.run_id = ?').get(playerId, runId));
  }

  retireAttempt(playerId: string, runId: string, status: 'abandoned' | 'replaced'): StoredAttempt | undefined {
    return transaction(this.db, () => {
      this.db.prepare(`UPDATE ranked_attempts SET status = ?
        WHERE player_id = ? AND run_id = ? AND status = 'open'`).run(status, playerId, runId);
      const attempt = this.getAttempt(playerId, runId);
      if (attempt?.status !== status) return undefined;
      this.finishes.retire(runId);
      return attempt;
    });
  }

  /** Check eligibility at the first durable finish receipt, before queueing verification. */
  canFinish(playerId: string, runId: string, now = Date.now()): boolean {
    const attempt = this.getAttempt(playerId, runId);
    return !!attempt && attempt.status === 'open' && attempt.createdAt <= now && now < attempt.ruleset.finishBy;
  }

  counts() {
    return this.db.prepare(`SELECT (SELECT count(*) FROM player_profiles) AS profiles,
      (SELECT count(*) FROM rulesets) AS rulesets, (SELECT count(*) FROM ranked_attempts) AS attempts`).get();
  }
}
