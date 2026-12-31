import { capturedOpening, readCapturedOpening } from '../domain/shopBalance';
import { type RankedAccountAction } from '../domain/rankedShop';
import { rankedShopRuleset } from '../domain/rankedDungeonVersions';
import { rankedInputLimits, type RankedDungeonAdmission, type RankedDungeonInput } from '../domain/rankedDungeonAdmission';
import { utf8Bytes } from '../domain/dungeonSaveEnvelope';
import type { RankedDungeonReplay } from '../domain/rankedDungeonReplay';
import { playerFeatPins as pins, type RankedFeatDecision, type RankedProductionFeatReplay } from '../domain/rankedDungeonProductionFeats';
export type CapturedInput = RankedDungeonInput | RankedFeatDecision | RankedAccountAction;

export const rankedFinishEvidenceAge = 7 * 24 * 60 * 60_000;
export type LocalRankedFinish = { readonly at: number } & (
  | { readonly status: 'pending'; readonly replay?: string }
  | { readonly status: 'verified' }
  | { readonly status: 'rejected'; readonly reason: string }
);

/** Translate accepted choices into the verifier's ordered groups. Enemy actions are derived. */
export function freezeRankedFinish(admission: RankedDungeonAdmission, inputs: Iterable<CapturedInput>): LocalRankedFinish {
  return encodeHistory(admission, inputs, true);
}

/** Send only the decisions through the proposed trade. The owner and opening
 * balance must be checked independently by the profile service. */
export function rankedShopRequest(admission: RankedDungeonAdmission, inputs: readonly CapturedInput[], trade: RankedAccountAction) {
  if (!rankedShopRuleset(admission.rulesetId) || inputs.length >= rankedInputLimits.inputs) return null;
  const request = encodeHistory(admission, [...inputs, trade], false);
  return request.status === 'pending' ? request.replay ?? null : null;
}

/** An earlier v5 capture kept the full opening. Check its exact bytes before
 * merging the accepted prefix. New uploads always use the bounded form. */
export function matchesFrozenShopFinish(admission: RankedDungeonAdmission, inputs: readonly CapturedInput[], text: string) {
  for (const inline of [false, true]) {
    const candidate = encodeHistory(admission, inputs, true, inline);
    if (candidate.status === 'pending' && candidate.replay === text) return true;
  }
  return false;
}

function encodeHistory(admission: RankedDungeonAdmission, inputs: Iterable<CapturedInput>, terminal: boolean, inline = false): LocalRankedFinish {
  type Group = RankedProductionFeatReplay['inputs'][number] | RankedAccountAction;
  type Decision = Extract<Group, { type: 'combat' }>['decisions'][number];
  let walk: number[] | undefined;
  let combat: Decision[] | undefined;
  const groups: Group[] = [];
  const shopOpening = rankedShopRuleset(admission.rulesetId) ? readCapturedOpening(admission.rulesetId, admission.shopOpening) : undefined;
  if (shopOpening === null) return { at: Date.now(), status: 'rejected', reason: 'invalidReplay' };
  for (const input of inputs) {
    if (input.type === 'walk') {
      combat = undefined;
      if (!walk) groups.push({ type: 'walk', cells: walk = [] });
      walk.push(input.destination);
    } else if (input.type === 'item' || input.type === 'feat' || input.type === 'trade' || input.type === 'gather') {
      if ((input.type === 'trade' || input.type === 'gather') && !shopOpening) return { at: Date.now(), status: 'rejected', reason: 'invalidReplay' };
      walk = combat = undefined;
      groups.push(input);
    } else {
      walk = undefined;
      if (!combat) groups.push({ type: 'combat', decisions: combat = [] });
      combat.push(input.type === 'combat' ? input.decision : input);
    }
  }
  // A loss caused entirely by enemy actions still has a final combat group.
  if (terminal && !combat) groups.push({ type: 'combat', decisions: [] });
  const { ruleset } = admission;
  const replay = JSON.stringify({ version: ruleset.replayVersion, versions: { rules: ruleset.rulesVersion,
    rng: ruleset.rngVersion, content: ruleset.contentVersion,
    ...(ruleset.id === pins.id && { mechanics: pins.mechanicsVersion, progression: pins.progressionVersion }) }, rulesetId: admission.rulesetId,
  encounterPolicy: ruleset.encounterPolicy, runId: admission.runId, seed: admission.seed, ...(shopOpening && { shopOpening: inline ? shopOpening : capturedOpening(shopOpening) }), inputs: groups } satisfies Omit<RankedDungeonReplay, 'inputs'> & { inputs: Group[] });
  const at = Date.now();
  return utf8Bytes(replay) <= rankedInputLimits.bytes
    ? { at, status: 'pending', replay } : { at, status: 'rejected', reason: 'resourceLimit' };
}

export function rankedFinishMessage(finish: LocalRankedFinish): string {
  if (finish.status === 'verified') return 'Ranked finish verified.';
  if (finish.status === 'pending') return finish.replay === undefined
    ? 'Ranked finish pending verification.' : 'Ranked finish pending upload.';
  if (finish.reason === 'finishWindowClosed') return 'Ranked finish rejected. The submission window has closed.';
  if (finish.reason === 'evidenceExpired') return 'Ranked finish rejected. The replay evidence expired.';
  if (finish.reason === 'attemptClosed') return 'Ranked finish rejected. The attempt was closed.';
  return 'Ranked finish rejected. The replay could not be accepted.';
}
