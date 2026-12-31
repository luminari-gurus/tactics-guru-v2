import { capturedOpening, readCapturedOpening, readIssuedOpening } from './shopBalance.ts';
import type { RankedDungeonAttempt } from './rankedDungeon';
import { playableDungeonRuleset, rankedDungeonRuleset, rankedShopRuleset, type rankedDungeonV3 } from './rankedDungeonVersions.ts';
import type { RankedDungeonReplayInput } from './rankedDungeonReplay';
import { isPlainRecord } from './validation.ts';

export interface RankedDungeonAdmission extends RankedDungeonAttempt {
  readonly createdAt: number;
  readonly ruleset: Readonly<{
    id: string;
    encounterPolicy: NonNullable<ReturnType<typeof rankedDungeonRuleset>>['encounterPolicy'];
    replayVersion: number;
    rulesVersion: number;
    rngVersion: number;
    contentVersion: string;
    scoringVersion: string;
    /** Present exactly for rulesets that pin crafting (ranked v3+). */
    materialLoot?: typeof rankedDungeonV3.materialLoot;
    gathering?: typeof rankedDungeonV3.gathering;
    opensAt: number;
    closesAt: number;
    finishBy: number;
  }>;
}

export type RankedDungeonInput =
  | { readonly type: 'walk'; readonly destination: number }
  | { readonly type: 'combat'; readonly decision: Exclude<Extract<RankedDungeonReplayInput, { type: 'combat' }>['decisions'][number], { type: 'reload' }> }
  | { readonly type: 'reload'; readonly atCommand: number }
  | Extract<RankedDungeonReplayInput, { type: 'item' }>;

export const rankedFloorLimit = 32;
export const rankedReloadLimit = 64;
export const rankedInputLimits = { chunk: 64, inputs: 8192, bytes: 256 * 1024 } as const;
export const rankedIdPattern = /^[a-f0-9-]{36}$/;

export function capturedAdmission(admission: RankedDungeonAdmission): RankedDungeonAdmission {
  return admission.shopOpening ? { ...admission, shopOpening: capturedOpening(admission.shopOpening) } : admission;
}

export function isRankedDungeonAdmission(data: unknown, owner: string): data is RankedDungeonAdmission {
  return validAdmission(data, owner, readIssuedOpening);
}

function validAdmission(data: unknown, owner: string, readOpening: typeof readIssuedOpening): data is RankedDungeonAdmission {
  if (!isPlainRecord(data)) return false;
  const board = rankedShopRuleset(data.rulesetId);
  if (board) return matchesIssuedDungeon(data, owner, board) &&
    !!readOpening(board.id, data.shopOpening) && data.ruleset.opensAt <= data.createdAt && data.createdAt < data.ruleset.closesAt &&
    data.ruleset.closesAt <= data.ruleset.finishBy;
  return data.shopOpening === undefined && matchesIssuedDungeon(data, owner, rankedDungeonRuleset(data.rulesetId));
}

export function isCapturedDungeonAdmission(data: unknown, owner: string): data is RankedDungeonAdmission {
  return isPlainRecord(data) && rankedShopRuleset(data.rulesetId)
    ? validAdmission(data, owner, readCapturedOpening) : isPlayableDungeonAdmission(data, owner);
}

export function isPlayableDungeonAdmission(data: unknown, owner: string): data is RankedDungeonAdmission {
  if (!isPlainRecord(data)) return false;
  if (rankedShopRuleset(data.rulesetId)) return isRankedDungeonAdmission(data, owner);
  if (data.shopOpening !== undefined || !matchesIssuedDungeon(data, owner, playableDungeonRuleset(data.rulesetId))) return false;
  if (rankedDungeonRuleset(data.rulesetId)) return true;
  const { opensAt, closesAt, finishBy } = data.ruleset;
  return opensAt <= data.createdAt && data.createdAt < closesAt && closesAt <= finishBy;
}

type IssuedPins = Omit<RankedDungeonAdmission['ruleset'], 'opensAt' | 'closesAt' | 'finishBy'>;

export function matchesIssuedDungeon(data: unknown, owner: string, ruleset: IssuedPins | undefined): data is RankedDungeonAdmission {
  if (!isPlainRecord(data) || !isPlainRecord(data.ruleset)) return false;
  const pins = data.ruleset;

  return !!ruleset && data.rulesetId === ruleset.id && data.playerId === owner && typeof data.runId === 'string'
    && rankedIdPattern.test(data.runId) && typeof data.seed === 'number'
    && Number.isInteger(data.seed) && data.seed >= 0 && data.seed < 2 ** 32
    && data.status === 'open' && Number.isSafeInteger(data.createdAt)
    && Object.entries(ruleset).every(([key, value]) => pins[key] === value)
    && ['materialLoot', 'gathering'].every(key => Object.hasOwn(ruleset, key) || pins[key] === undefined || pins[key] === null)
    && ['opensAt', 'closesAt', 'finishBy'].every(key => Number.isSafeInteger(pins[key]));
}
