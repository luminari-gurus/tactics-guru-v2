import type { DatabaseSync } from 'node:sqlite';
import { decodeAccountInventory, emptyAccountInventory, encodeAccountInventory, spendMaterials,
  type AccountInventory, type MaterialAmount } from '../../domain/accountInventory.ts';
import { mergeProfileInventory, applyInventoryEffect, type InventoryEffect } from '../../domain/profileInventory.ts';
import { hashJson } from '../../domain/contentIdentity.ts';
import { transaction } from './migrations.ts';
import type { VerifiedSession } from './session.ts';

export function storedInventory(db: DatabaseSync, playerId: string): AccountInventory {
  const row = db.prepare('SELECT envelope FROM profile_inventories WHERE player_id = ?').get(playerId);
  if (!row) return emptyAccountInventory();
  const decoded = decodeAccountInventory(row.envelope as string);
  if (!decoded.ok) throw Error('Cannot read the profile inventory');
  return decoded.inventory;
}

type InventoryReply = { ok: true; envelope: string; repeated: boolean } |
  { ok: false; reason: 'denied' | 'conflict' | 'invalid' | 'unavailable' };

const transferId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
type Change = (current: AccountInventory) => AccountInventory | null;

export class ProfileInventories {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  private owns(player: string, session?: VerifiedSession) {
    if (!session) return !!this.db.prepare('SELECT 1 FROM player_profiles WHERE id = ? AND deleted_at IS NULL').get(player);
    return session.expiresAt > Date.now() && !!this.db.prepare(`SELECT 1 FROM player_profiles
      WHERE id = ? AND issuer = ? AND subject = ? AND deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM revoked_provider_sessions WHERE issuer = ? AND session_id = ?)`)
      .get(player, session.issuer, session.subject, session.issuer, session.sessionId);
  }

  read(player: string, session: VerifiedSession): InventoryReply {
    try {
      if (!session || !this.owns(player, session)) return { ok: false, reason: 'denied' };
      const envelope = encodeAccountInventory(storedInventory(this.db, player));
      return envelope ? { ok: true, envelope, repeated: false } : { ok: false, reason: 'unavailable' };
    } catch { return { ok: false, reason: 'unavailable' }; }
  }

  /** The explicit import boundary accepts a validated guest snapshot, never a replacement profile.
   * Each verified login admits at most one new import. Retrying an older receipt remains safe. */
  merge(player: string, session: VerifiedSession, id: string, text: string): InventoryReply {
    return this.importGuest(player, session, [{ id, snapshot: text }]);
  }

  /** A return after an offline sign-out can include both a parked transfer
   * and a new guest generation. Validate the entire batch before writing it. */
  importGuest(player: string, session: VerifiedSession, items: readonly { id: string; snapshot: string }[]): InventoryReply {
    if (!session || !items.length || items.length > 32 || new Set(items.map(item => item.id)).size !== items.length)
      return { ok: false, reason: 'invalid' };
    const transfers = [];
    for (const { id, snapshot } of items) {
      const incoming = decodeAccountInventory(snapshot);
      if (!transferId.test(id) || !incoming.ok) return { ok: false, reason: 'invalid' };
      transfers.push({ operation: 'guest:' + id, fingerprint: hashJson(incoming.inventory),
        change: (current: AccountInventory) => mergeProfileInventory(current, incoming.inventory) });
    }
    return this.write(player, transfers, session, hashJson([session.issuer, session.sessionId]));
  }

  /** Browsers can only surrender owned materials against a reviewed version.
   * All credits, gear and progression changes require trusted gameplay evidence. */
  spend(player: string, session: VerifiedSession, id: string, expected: string, costs: readonly MaterialAmount[]): InventoryReply {
    if (!session || !transferId.test(id) || !Array.isArray(costs) || !costs.length) return { ok: false, reason: 'invalid' };
    return this.commit(player, 'spend:' + id, hashJson([expected, costs]), current => {
      if (hashJson(current) !== expected) return null;
      const result = spendMaterials(current, costs);
      return result.ok ? result.inventory : null;
    }, session);
  }

  /** Private producer interface. The event ID must be stable across worker retries. */
  applyVerified(player: string, event: string, effect: InventoryEffect): InventoryReply {
    if (!/^[a-zA-Z0-9:_-]{1,200}$/.test(event)) return { ok: false, reason: 'invalid' };
    return this.commit(player, 'earned:' + player + ':' + event, hashJson(effect), current => applyInventoryEffect(current, effect));
  }

  private commit(player: string, operation: string, fingerprint: string, change: Change,
    session?: VerifiedSession): InventoryReply {
    return this.write(player, [{ operation, fingerprint, change }], session);
  }

  private write(player: string, changes: readonly { operation: string; fingerprint: string; change: Change }[],
    session?: VerifiedSession, login?: string): InventoryReply {
    try {
      return transaction(this.db, (): InventoryReply => {
        if (!this.owns(player, session)) return { ok: false, reason: 'denied' };
        const fresh = [];
        let next = storedInventory(this.db, player);
        for (const { operation, fingerprint, change } of changes) {
          const receipt = this.db.prepare('SELECT player_id, fingerprint FROM profile_inventory_receipts WHERE operation = ?').get(operation);
          if (receipt) {
            if (receipt.player_id !== player || receipt.fingerprint !== fingerprint) return { ok: false, reason: 'conflict' };
            continue;
          }
          const updated = change(next);
          if (!updated) return { ok: false, reason: 'conflict' };
          next = updated;
          fresh.push({ operation, fingerprint });
        }
        if (fresh.length && login && this.db.prepare('SELECT 1 FROM profile_inventory_receipts WHERE login = ?').get(login))
          return { ok: false, reason: 'conflict' };
        const envelope = encodeAccountInventory(next);
        if (!envelope) return { ok: false, reason: 'invalid' };
        if (fresh.length) {
          this.db.prepare(`INSERT INTO profile_inventories(player_id, envelope) VALUES (?, ?)
            ON CONFLICT(player_id) DO UPDATE SET envelope = excluded.envelope`).run(player, envelope);
          const insert = this.db.prepare('INSERT INTO profile_inventory_receipts(operation, player_id, fingerprint, login) VALUES (?, ?, ?, ?)');
          fresh.forEach(({ operation, fingerprint }, i) => insert.run(operation, player, fingerprint, i === 0 ? login ?? null : null));
        }
        return { ok: true, envelope, repeated: !fresh.length };
      });
    } catch { return { ok: false, reason: 'unavailable' }; }
  }
}
