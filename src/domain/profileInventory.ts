import { canonical } from './contentIdentity.ts';
import { grantMaterials, readAccountInventory, spendMaterials, type AccountInventory, type DungeonLedger,
  type MaterialAmount } from './accountInventory.ts';
import type { KeptGear } from './keptGear.ts';
import { isRecipeId, type RecipeId } from '../content/recipeIds.ts';
import { hasShape, isDenseArray } from './validation.ts';

/** Reconcile each source by the number of units already claimed. A total
 * would overstate an interrupted pickup seen by both copies. */
function mergeLedgers(left: readonly DungeonLedger[], right: readonly DungeonLedger[]) {
  const records = new Map<string, Record<string, number[]>>();
  for (const { id, taken } of [...left, ...right]) {
    const sources = records.get(id) ?? {};
    for (const [key, amounts] of Object.entries(taken)) {
      const prior = sources[key];
      if (prior && amounts.length !== prior.length) return null;
      sources[key] = amounts.map((count, i) => Math.max(prior?.[i] ?? 0, count));
    }
    // A local workshop order belongs to its device run. Retain only pickup receipts.
    if (Object.keys(sources).length) records.set(id, sources);
  }
  return Array.from(records, ([id, taken]) => ({ id, taken }));
}

function mergeGear(a: AccountInventory, b: readonly KeptGear[]) {
  const pieces = new Map((a.gear ?? []).map(item => [item.instanceId, item]));
  for (const item of b) {
    const prior = pieces.get(item.instanceId);
    if (prior && canonical(prior) !== canonical(item)) return null;
    pieces.set(item.instanceId, item);
  }
  return [...pieces.values()];
}

/** Pure merge. The server pairs this calculation with an immutable import receipt. */
export function mergeProfileInventory(profile: AccountInventory, guest: AccountInventory): AccountInventory | null {
  const current = readAccountInventory(profile), incoming = readAccountInventory(guest);
  if (!current || !incoming) return null;
  const grant = grantMaterials(current, incoming.materials);
  const gear = mergeGear(current, incoming.gear ?? []);
  const dungeons = mergeLedgers(current.dungeons, incoming.dungeons);
  if (!grant.ok || !gear || !dungeons) return null;
  const progress = current.progress || incoming.progress ? {
    xp: Math.max(current.progress?.xp ?? 0, incoming.progress?.xp ?? 0),
    recipes: [...new Set([...current.progress?.recipes ?? [], ...incoming.progress?.recipes ?? []])].sort(),
  } : undefined;
  const wallet = incoming.wallet ? {
    silver: (current.wallet?.silver ?? 0) + incoming.wallet.silver,
    revision: Math.max(current.wallet?.revision ?? 0, incoming.wallet.revision) + 1,
  } : current.wallet;
  return readAccountInventory({ ...grant.inventory, dungeons, ...(gear.length && { gear }),
    ...(progress && { progress }), ...(wallet && { wallet }) });
}

/** Only the trusted producer of an accepted action may construct this effect.
 * An HTTP client can never choose the grant, crafting XP or stash pieces. */
export interface InventoryEffect {
  readonly grant: readonly MaterialAmount[];
  readonly spend: readonly MaterialAmount[];
  readonly xp: number;
  readonly learn: readonly RecipeId[];
  readonly deposit: readonly KeptGear[];
  readonly remove: readonly string[];
}

export function applyInventoryEffect(current: AccountInventory, effect: InventoryEffect): AccountInventory | null {
  if (!hasShape(effect, ['grant', 'spend', 'xp', 'learn', 'deposit', 'remove']) ||
      !Number.isSafeInteger(effect.xp) || effect.xp < 0 || !isDenseArray(effect.learn) || !effect.learn.every(isRecipeId) ||
      !isDenseArray(effect.remove) || !isDenseArray(effect.deposit) ||
      new Set(effect.remove).size !== effect.remove.length ||
      effect.remove.some(id => !current.gear?.some(gear => gear.instanceId === id))) return null;
  const spent = spendMaterials(current, effect.spend);
  if (!spent.ok) return null;
  const granted = grantMaterials(spent.inventory, effect.grant);
  if (!granted.ok || granted.refused.length) return null;
  const valid = readAccountInventory({ ...granted.inventory, ...(effect.deposit.length && { gear: effect.deposit }) });
  if (!valid || effect.deposit.some(entry => effect.remove.includes(entry.instanceId))) return null;
  const pieces = mergeGear(granted.inventory, effect.deposit);
  if (!pieces) return null;
  const gear = pieces.filter(piece => !effect.remove.includes(piece.instanceId));
  const progress = current.progress || effect.learn.length || effect.xp ? {
    xp: (current.progress?.xp ?? 0) + effect.xp,
    recipes: [...new Set([...current.progress?.recipes ?? [], ...effect.learn])].sort(),
  } : undefined;
  const { gear: _, ...inventory } = granted.inventory;
  return readAccountInventory({ ...inventory, ...(gear.length && { gear }), ...(progress && { progress }) });
}
