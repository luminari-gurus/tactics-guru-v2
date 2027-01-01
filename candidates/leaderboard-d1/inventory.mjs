import { isMaterialId } from '../../src/content/craftingMaterials.ts';
import { decodeAccountInventory, emptyAccountInventory, encodeAccountInventory, spendMaterials } from '../../src/domain/accountInventory.ts';
import { hashJson } from '../../src/domain/contentIdentity.ts';
import { hasShape, isDenseArray } from '../../src/domain/validation.ts';
import { identityDigest, validSession } from './identity.mjs';
import { revoked } from './lifecycle.mjs';

export function isSpend(input, owner) {
  return hasShape(input, ['type', 'owner', 'id', 'expected', 'costs']) && input.type === 'spend' &&
    input.owner === owner && typeof input.id === 'string' && typeof input.expected === 'string' &&
    /^sha256:[a-f0-9]{64}$/.test(input.expected) && isDenseArray(input.costs, 256) && input.costs.every(cost =>
      hasShape(cost, ['materialId', 'quantity']) && isMaterialId(cost.materialId) &&
      Number.isSafeInteger(cost.quantity) && cost.quantity > 0 && cost.quantity <= 99);
}

const denied = { ok: false, reason: 'denied' };
const conflict = { ok: false, reason: 'conflict' };
const invalid = { ok: false, reason: 'invalid' };
const unavailable = { ok: false, reason: 'unavailable' };
const active = `p.id = ? AND p.identity_digest = ? AND p.deleted_at IS NULL AND NOT EXISTS (${revoked})
  AND unixepoch('subsec') * 1000 < ?`;

function decode(row) {
  if (row.envelope === null) return emptyAccountInventory();
  const decoded = decodeAccountInventory(row.envelope);
  if (!decoded.ok) throw Error('Unreadable inventory');
  return decoded.inventory;
}

// The caller resolves the profile from this session. The body cannot select a row.
export async function inventory(db, { trustedPlayerId }, session, spend) {
  if (!validSession(session)) return denied;
  if (spend && (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(spend.id) || !spend.costs.length)) return invalid;
  const operation = spend ? 'spend:' + spend.id : null;
  const fingerprint = spend && hashJson([spend.expected, spend.costs]);
  try {
    const owner = [trustedPlayerId, await identityDigest(session), session.issuer, session.sessionId, session.expiresAt];
    const snapshot = db.prepare(`SELECT i.envelope, r.player_id, r.fingerprint FROM player_profiles p
      LEFT JOIN profile_inventories i ON i.player_id = p.id
      LEFT JOIN profile_inventory_receipts r ON r.operation = ? WHERE ${active}`).bind(operation, ...owner);
    function reply(row, repeated) {
      if (!row) return denied;
      if (spend && (row.player_id !== trustedPlayerId || row.fingerprint !== fingerprint)) return conflict;
      const envelope = encodeAccountInventory(decode(row));
      return envelope ? { ok: true, envelope, repeated } : unavailable;
    }
    const row = await snapshot.first();
    if (!row || !spend || row.player_id !== null) return reply(row, !!spend);
    const current = decode(row);
    if (hashJson(current) !== spend.expected) return conflict;
    const next = spendMaterials(current, spend.costs);
    if (!next.ok) return conflict;
    const envelope = encodeAccountInventory(next.inventory);
    if (!envelope) return invalid;

    // A debit always requires an existing nonempty balance. Only the CAS winner
    // stamps this private nonce. Its receipt and debit commit or roll back together.
    const nonce = crypto.randomUUID();
    const [write, , read] = await db.batch([
      db.prepare(`UPDATE profile_inventories SET envelope = ?, last_write = ?
        WHERE player_id = ? AND envelope = ?
        AND EXISTS (SELECT 1 FROM player_profiles p WHERE ${active})
        AND NOT EXISTS (SELECT 1 FROM profile_inventory_receipts WHERE operation = ?)`)
        .bind(envelope, nonce, trustedPlayerId, row.envelope, ...owner, operation),
      db.prepare(`INSERT INTO profile_inventory_receipts(operation, player_id, fingerprint)
        SELECT ?, player_id, ? FROM profile_inventories WHERE player_id = ? AND last_write = ?`)
        .bind(operation, fingerprint, trustedPlayerId, nonce),
      snapshot,
    ]);
    return reply(read.results[0], write.meta.changes === 0);
  } catch {
    return unavailable;
  }
}
