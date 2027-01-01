import { dungeonMaterialSourcesHere, type DungeonState } from '../domain/dungeon';
import { isStarterRecipe, type StarterRecipe } from '../content/recipes';
import { encodeDungeon } from '../domain/dungeonSaveEnvelope';
import { craftDungeon } from '../domain/dungeon';
import { isAccountAction, planRankedPickup, replayCraft, type RankedCraft } from '../domain/rankedShop';
import { canonical } from '../domain/contentIdentity';
import { capturedAdmission, isRankedDungeonAdmission, rankedInputLimits, type RankedDungeonAdmission } from '../domain/rankedDungeonAdmission';
import { rankedDungeonV6, rankedShopRuleset } from '../domain/rankedDungeonVersions';
import { readShopBalance } from '../domain/shopBalance';
import { tradeMaterial, type MaterialTrade, type TradeResult } from '../domain/materialTrade';
import { isDenseArray, isPlainRecord } from '../domain/validation';
import { freezeRankedFinish, matchesFrozenShopFinish, rankedShopRequest, type CapturedInput } from './rankedFinishOutbox';

export type ShopTransport = (owner: string, runId: string, proposal?: string) => Promise<unknown>;

/** The server alone journals account changes. Recover them before the next exchange
 * or finish, including a commit whose reply was lost. A different walk cannot be spliced in. */
function restore(admission: RankedDungeonAdmission, local: readonly CapturedInput[], data: unknown) {
  if (!rankedShopRuleset(admission.rulesetId) || !isPlainRecord(data) ||
      !isRankedDungeonAdmission(data.admission, admission.playerId) || canonical(capturedAdmission(data.admission)) !== canonical(capturedAdmission(admission)) ||
      !isDenseArray(data.commands, rankedInputLimits.inputs) || !data.commands.every(isPlainRecord)) return null;
  const balance = readShopBalance(data.balance);
  if (!balance) return null;
  const prefix = data.commands as unknown as CapturedInput[];
  const actions = prefix.filter(command => !isAccountAction(command));
  if (canonical(actions) !== canonical(local.slice(0, actions.length))) return null;
  const inputs = [...prefix, ...local.slice(actions.length)];
  return { balance, inputs };
}

export function rankedShopVisit(admission: RankedDungeonAdmission, local: readonly CapturedInput[],
  request: ShopTransport, owns: () => boolean) {
  const { playerId, runId } = admission;
  const fetch = async () => {
    if (!owns()) return null;
    const data = await request(playerId, runId);
    return owns() ? restore(admission, local, data) : null;
  };
  return {
    async load() {
      const ledger = await fetch();
      return ledger ? { ...ledger.balance, dungeons: [] } : null;
    },
    async craft(world: DungeonState, requested?: StarterRecipe) {
      if (world.profileStash !== rankedDungeonV6.id || admission.rulesetId !== world.profileStash || world.id !== runId)
        return null;
      const ledger = await fetch();
      if (!ledger) throw Error('Workshop history unavailable');
      const paid = ledger.inputs.filter((input): input is RankedCraft => input.type === 'craft');
      const received = world.crafts ?? [];
      if (received.some((id, i) => paid[i]?.recipeId !== id) || paid.some(order => !isStarterRecipe(order.recipeId)))
        throw Error('Inconsistent workshop history');
      const owed = paid[received.length];
      if (owed) {
        const next = craftDungeon(world, owed.recipeId, true);
        if (!next.ok) throw Error('Delivery pending');
        return { state: next.state, recipe: owed.recipeId, recovered: true };
      }
      if (!requested) return null;
      const action = { type: 'craft', recipeId: requested } as const;
      const plan = replayCraft(world, ledger.balance, action);
      if (!plan || !encodeDungeon(plan.world).ok) return null;
      const text = rankedShopRequest(admission, ledger.inputs, action);
      if (!text || !owns()) return null;
      const reply = await request(playerId, runId, text);
      if (!owns() || !isPlainRecord(reply) || reply.ok !== true ||
          canonical(readShopBalance(reply.balance)) !== canonical(plan.balance)) throw Error('Unconfirmed craft');
      return { state: plan.world, recipe: requested, recovered: false };
    },
    async collect(world: DungeonState) {
      const ledger = await fetch();
      if (!ledger || !world.profileStash) return null;
      // The service may have committed while the browser lost the reply or
      // failed its primary write. Settle the matching prior source just once.
      const sources = dungeonMaterialSourcesHere(world);
      const recovered = ledger.inputs.flatMap(input => input.type === 'gather' ? input.claims : [])
        .filter(claim => sources.some(source => source.id === claim.lootId && canonical(source.materials) === canonical(claim.before)));
      if (recovered.length) return { claims: recovered, accepted: [], refused: [], recovered: true };
      const plan = planRankedPickup(world, ledger.balance);
      if (!plan || !owns()) return null;
      if (plan.accepted.length) {
        const text = rankedShopRequest(admission, ledger.inputs, plan.action);
        if (!text) return null;
        const result = await request(playerId, runId, text);
        if (!owns() || !isPlainRecord(result) || result.ok !== true ||
            canonical(readShopBalance(result.balance)) !== canonical(plan.after)) return null;
      }
      return { claims: plan.action.claims, accepted: plan.accepted, refused: plan.refused, recovered: false };
    },
    async exchange(quote: MaterialTrade): Promise<TradeResult | { ok: false; reason: 'uncertain' }> {
      try {
        const ledger = await fetch();
        if (!ledger) return { ok: false, reason: 'changed' };
        const expected = tradeMaterial({ ...ledger.balance, dungeons: [] }, quote);
        if (!expected.ok) return expected;
        const text = rankedShopRequest(admission, ledger.inputs, { type: 'trade', quote });
        if (!text || !owns()) return { ok: false, reason: 'changed' };
        const result = await request(playerId, runId, text);
        if (owns() && isPlainRecord(result) && result.ok === true &&
            canonical(readShopBalance(result.balance)) === canonical({ materials: expected.inventory.materials, wallet: expected.inventory.wallet }))
          return expected;
      } catch { /* A dropped response can follow a committed trade. Never resubmit here. */ }
      return { ok: false, reason: 'uncertain' };
    },
  };
}

/** Merge the authoritative prefix with a local frozen finish without changing
 * the device's saved replay. Poll a previously submitted receipt separately. */
export function reconcileShopFinish(admission: RankedDungeonAdmission, replay: string, data: unknown) {
  const parsed: unknown = JSON.parse(replay);
  if (!isPlainRecord(parsed) || parsed.runId !== admission.runId || parsed.rulesetId !== admission.rulesetId ||
      !isDenseArray(parsed.inputs, rankedInputLimits.inputs)) return null;
  const local: CapturedInput[] = [];
  for (const group of parsed.inputs) {
    if (!isPlainRecord(group)) return null;
    if (group.type === 'walk' && isDenseArray(group.cells, rankedInputLimits.inputs)) {
      for (const cell of group.cells) {
        if (typeof cell !== 'number' || !Number.isSafeInteger(cell)) return null;
        local.push({ type: 'walk', destination: cell });
      }
    } else if (group.type === 'combat' && isDenseArray(group.decisions, rankedInputLimits.inputs)) {
      for (const decision of group.decisions) {
        if (!isPlainRecord(decision)) return null;
        local.push((decision.type === 'reload' ? decision : { type: 'combat', decision }) as CapturedInput);
      }
    } else if (group.type === 'item' && isPlainRecord(group.choice)) local.push(group as CapturedInput);
    else return null;
    if (local.length > rankedInputLimits.inputs) return null;
  }
  // Enforce exact original grouping, identity and version before adding receipts.
  if (!matchesFrozenShopFinish(admission, local, replay)) return null;
  const merged = restore(admission, local, data);
  if (!merged) return null;
  // A local finish may fit by itself but overflow when server trades are restored.
  // This is permanent. Preserve the reason so the outbox can stop retrying.
  if (merged.inputs.length > rankedInputLimits.inputs) return { status: 'rejected', reason: 'resourceLimit' } as const;
  return freezeRankedFinish(admission, merged.inputs);
}
