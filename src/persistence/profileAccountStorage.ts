import { decodeAccountInventory, materialQuantity, readAccountInventory, spendMaterials, type AccountInventory,
  type MaterialAmount } from '../domain/accountInventory';
import { hashJson } from '../domain/contentIdentity';
import { isPlainRecord } from '../domain/validation';
import type { AccountLoad, AccountStorage, AccountWrite } from './accountStorage';

export type ProfileCommand =
  | { type: 'merge'; owner: string; id: string; snapshot: string }
  | { type: 'resume'; owner: string; transfers: { id: string; snapshot: string }[] }
  | { type: 'spend'; owner: string; id: string; expected: string; costs: readonly MaterialAmount[] };

export type InventoryRequest = (owner: string, command?: ProfileCommand) => Promise<unknown>;

export function readProfileReply(owner: string, input: unknown): AccountLoad {
  if (!isPlainRecord(input) || input.owner !== owner || input.ok !== true ||
      typeof input.repeated !== 'boolean' || typeof input.envelope !== 'string')
    return { ok: false, reason: 'unavailable' };
  const decoded = decodeAccountInventory(input.envelope);
  return decoded.ok ? { ...decoded, from: 'profile' } : { ok: false, reason: 'recoveryRequired' };
}

/** No device slots or fallback. The service applies trusted grants itself.
 * A browser updater can confirm an existing state or propose a material debit.
 * Rebuild the only allowed change and compare every field before sending it. */
export function createProfileAccountStorage(owner: string, current: () => boolean, request: InventoryRequest): AccountStorage {
  async function load(): Promise<AccountLoad> {
    try {
      if (current()) {
        const result = await request(owner);
        if (current()) return readProfileReply(owner, result);
      }
    } catch { /* Leave the profile untouched during outages. */ }
    return { ok: false, reason: 'unavailable' };
  }

  async function mutate(update: (input: AccountInventory) => AccountInventory): Promise<AccountWrite> {
    const loaded = await load();
    if (!loaded.ok) return loaded;
    const before = loaded.inventory, expected = hashJson(before);
    let proposed: AccountInventory | null;
    try { proposed = readAccountInventory(update(structuredClone(before))); }
    catch { return { ok: false, reason: 'invalid' }; }
    if (!current()) return { ok: false, reason: 'changed' };
    if (!proposed) return { ok: false, reason: 'invalid' };
    const desired = hashJson(proposed);
    if (expected === desired) return { ok: true };
    const costs = before.materials.map(({ materialId, quantity }) =>
      ({ materialId, quantity: quantity - materialQuantity(proposed!, materialId) })).filter(cost => cost.quantity > 0);
    const checked = spendMaterials(before, costs);
    if (!costs.length || !checked.ok || hashJson(checked.inventory) !== desired) return { ok: false, reason: 'invalid' };
    try {
      const input = await request(owner, { type: 'spend', owner, expected, id: crypto.randomUUID(), costs });
      const result = readProfileReply(owner, input);
      return result.ok && current() && hashJson(result.inventory) === desired ? { ok: true } : { ok: false, reason: 'uncertain' };
    } catch (error) {
      return { ok: false, reason: error instanceof Error && 'code' in error && error.code === 'inventory-conflict' ? 'changed' : 'uncertain' };
    }
  }

  return { source: 'profile', load, mutate, review: async () => null,
    recover: async () => ({ ok: false, reason: 'unavailable' }) };
}
