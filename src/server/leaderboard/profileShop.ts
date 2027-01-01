import { setImmediate as yieldToWorker } from 'node:timers/promises';
import { hashJson } from '../../domain/contentIdentity.ts';
import { applyInventoryEffect } from '../../domain/profileInventory.ts';
import { tradeMaterial } from '../../domain/materialTrade.ts';
import { verifyRankedShopRequest } from '../../domain/rankedDungeonReplay';
import { matchesIssuedDungeon, type RankedDungeonAdmission } from '../../domain/rankedDungeonAdmission.ts';
import { rankedShopRuleset } from '../../domain/rankedDungeonVersions.ts';
import { readShopBalance, shopBalance, type ShopBalance } from '../../domain/rankedShop.ts';
import type { AccountStorage } from '../../domain/accountStorageContract';

/** Issuer-side only. The profile adapter and ownership check come from the
 * authenticated service. Neither is deserialized from a browser command. */
export interface ShopOwner {
  readonly playerId: string;
  readonly storage: Pick<AccountStorage, 'source' | 'load' | 'mutate'> & { readonly owner: string };
  /** Check the current identity, revocation and deletion inside the account lock. */
  readonly authorized: () => boolean;
}

export async function captureShopOpening(owner: ShopOwner): Promise<ShopBalance | null> {
  if (owner.storage.source !== 'profile' || owner.storage.owner !== owner.playerId || !owner.playerId || !owner.authorized()) return null;
  try {
    const loaded = await owner.storage.load();
    if (!loaded.ok || loaded.from !== 'profile' || !owner.authorized()) return null;
    return readShopBalance(shopBalance(loaded.inventory));
  } catch { return null; }
}

type ShopCommit =
  | { ok: true; balance: ShopBalance }
  | { ok: false; reason: 'unavailable' | 'changed' | 'invalid' | 'uncertain' };

/**
 * Run in a trusted verifier context. Read the issued snapshot from the attempt
 * store, never a live account balance. Only the last command can cause a write.
 * Replaying older commands reconstructs the exact state required by that write.
 */
export async function commitProfileTrade(
  owner: ShopOwner, issued: () => RankedDungeonAdmission | null, text: string, now: () => number = Date.now,
  verify: typeof verifyRankedShopRequest = verifyRankedShopRequest,
): Promise<ShopCommit> {
  if (owner.storage.source !== 'profile' || owner.storage.owner !== owner.playerId || !owner.authorized()) return { ok: false, reason: 'unavailable' };
  const attempt = issued();
  if (!matchesIssuedDungeon(attempt, owner.playerId, rankedShopRuleset(attempt?.rulesetId)) ||
      attempt.createdAt < attempt.ruleset.opensAt || attempt.createdAt >= attempt.ruleset.closesAt ||
      attempt.ruleset.closesAt > attempt.ruleset.finishBy || attempt.createdAt > now() || now() >= attempt.ruleset.finishBy)
    return { ok: false, reason: 'invalid' };
  const identity = hashJson(attempt);
  const stillValid = () => {
    const latest = issued();
    return owner.authorized() && latest !== null && now() < latest.ruleset.finishBy && hashJson(latest) === identity;
  };
  let verified;
  try {
    verified = await verify(text, attempt, owner.playerId, async () => {
      await yieldToWorker();
      return stillValid();
    });
  } catch { return { ok: false, reason: 'unavailable' }; }
  if (!verified) return { ok: false, reason: 'invalid' };

  let committed = false;
  try {
    const result = await owner.storage.mutate(inventory => {
      committed = false;
      if (!stillValid() || hashJson(shopBalance(inventory)) !== hashJson(verified.before)) return inventory;
      if (verified.craft) {
        const next = applyInventoryEffect(inventory, { ...verified.craft, xp: 0, grant: [], learn: [], remove: [] });
        if (!next || hashJson(shopBalance(next)) !== hashJson(verified.after)) return inventory;
        committed = true;
        return next;
      }
      if (verified.pickup) {
        // Only quantities reconstructed from the server-generated floor are credited.
        committed = true;
        return { ...inventory, materials: verified.after.materials };
      }
      const trade = tradeMaterial(inventory, verified.quote);
      if (!trade.ok || hashJson(shopBalance(trade.inventory)) !== hashJson(verified.after)) return inventory;
      committed = true;
      // Work from the current profile so unrelated gear and pickup receipts survive.
      return trade.inventory;
    });
    if (!result.ok) return { ok: false, reason: result.reason === 'uncertain' ? 'uncertain' : 'unavailable' };
    return committed ? { ok: true, balance: verified.after } : { ok: false, reason: 'changed' };
  } catch {
    return { ok: false, reason: 'uncertain' };
  }
}
