import { CLASS_FEAT_CANDIDATE_VERSION } from '../content/classFeatCandidates';
import type { ItemId, ItemOwnership } from '../content/itemTypes';
import { HERO_IDS } from '../content/constants';
import { HERO_PROGRESSION, SHORT_RUN_KINDS } from '../content/progression';
import { contentVersion } from './battle';
import { projectClassFeatHero, type ClassFeatHeroRow, type ClassFeatProjectedHero } from './classFeatHeroProjection';
import { CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS } from './classFeatProgression';
import { decodeClassFeatSave, type ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { RNG_VERSION, RULES_VERSION, RULE_BOUNDS } from './constants';
import { canonical, hashJson } from './contentIdentity';
import { isIntegerIn } from './rng';
import { itemCatalogIdentity, REWARD_POLICY, rewardOffer } from './rewards';
import { deriveRunSeed, RUN_FORMAT_VERSION } from './run';
import { RUN_SAVE_MAX_CODE_UNITS, readRunSnapshot, type RunSaveContext, type RunSnapshot } from './runSaveEnvelope';
import { hasShape, isDenseArray } from './validation';

const KIND = 'tactics-guru:short-run-class-feats';
const FORMAT = 1;

export type ShortRunFeatScope = Pick<ClassFeatSaveContext, 'policy' | 'runId'> & { readonly mode: 'short-run' };
export interface ShortRunFeatSnapshot {
  readonly seed: number;
  /** Monotonic save revision, independent of encounter/reward boundary. */
  readonly revision: number;
  readonly encounterIndex: number;
  readonly phase: 'preparation' | 'reward';
  readonly items: Omit<RunSnapshot['items'], 'run'>;
  readonly stats?: RunSnapshot['stats'];
  readonly party: readonly ClassFeatHeroRow[];
  readonly featText: string;
}

function validScope(scope: unknown): scope is ShortRunFeatScope {
  return hasShape(scope, ['mode','policy','runId']) && scope.mode === 'short-run' &&
    scope.policy === CLASS_FEAT_PROGRESSION_VERSION && typeof scope.runId === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(scope.runId);
}

function versions(context: RunSaveContext) {
  return { rules: RULES_VERSION, rng: RNG_VERSION, content: contentVersion(context.catalog) };
}
function identity(context: RunSaveContext) {
  return hashJson({ versions: versions(context), items: itemCatalogIdentity(context.items),
    definition: context.definition, encounters: context.encounters, policy: CLASS_FEAT_PROGRESSION_VERSION,
    candidates: CLASS_FEAT_CANDIDATE_VERSION, levels: CLASS_FEAT_XP_THRESHOLDS, hpPerLevel: HERO_PROGRESSION.hpPerLevel,
    awards: SHORT_RUN_KINDS.map(kind => HERO_PROGRESSION.awards[kind]) });
}

function validPriorOwnership(ownership: ItemOwnership, runId: string, seed: number, encounterIndex: number, context: RunSaveContext) {
  const offers = Array.from({ length: encounterIndex }, (_, index) =>
    rewardOffer({ id: `${runId}:reward:${index}`, seed: deriveRunSeed(seed, 'reward', index) }, context.items));
  const claimed = new Set<number>();
  for (const equipment of ownership.equipment) {
    const [,, rewardIndex, , ordinal] = equipment.instanceId.split(':');
    const index = Number(rewardIndex);
    if (claimed.has(index) || offers[index]?.options[Number(ordinal)]?.itemId !== equipment.itemId) return false;
    claimed.add(index);
  }

  // Remaining stock must fit distinct acknowledged offers not already used for
  // equipment. Unused offers here can represent consumed items. There are at
  // most two acknowledged offers, so a small backtracking match is sufficient.
  const count = ownership.consumables.reduce((sum, stack) => sum + stack.quantity, 0);
  if (count > offers.length - claimed.size) return false;
  const remaining: ItemId[] = ownership.consumables.flatMap(({ itemId, quantity }) =>
    Array.from({ length: quantity }, () => itemId));
  function match(position: number): boolean {
    if (position === remaining.length) return true;
    return offers.some((offer, index) => {
      if (claimed.has(index) || !offer?.options.some(option => option.itemId === remaining[position])) return false;
      claimed.add(index);
      const matched = match(position + 1);
      claimed.delete(index);
      return matched;
    });
  }
  return match(0);
}

function readSnapshot(value: unknown, scope: ShortRunFeatScope, context: RunSaveContext) {
  const tracked = value !== null && typeof value === 'object' && Object.hasOwn(value, 'stats');
  if (!hasShape(value, ['seed','revision','encounterIndex','phase','items','party','featText', ...(tracked ? ['stats'] : [])]) ||
      !isIntegerIn(value.seed, RULE_BOUNDS.uint32) || !isIntegerIn(value.encounterIndex, { min: 0, max: SHORT_RUN_KINDS.length - 1 }) ||
      !(value.phase === 'preparation' || value.phase === 'reward') ||
      !hasShape(value.items, ['ownership','offer','itemRevision']) ||
      !isDenseArray(value.party, HERO_IDS.length) || value.party.length !== HERO_IDS.length || typeof value.featText !== 'string') return null;
  const { seed, encounterIndex, phase, revision } = value;
  const reward = phase === 'reward';
  if (reward && encounterIndex === SHORT_RUN_KINDS.length - 1) return null; // The boss ends the run.
  const boundaryRevision = encounterIndex * 2 + Number(reward);
  if (!isIntegerIn(revision, { min: boundaryRevision, max: Number.MAX_SAFE_INTEGER })) return null;
  // A hero can miss an XP award while defeated. The structural snapshot permits
  // exactly the sums of earned awards at this boundary, not an arbitrary XP total.
  let possibleXp = [0];
  for (const kind of SHORT_RUN_KINDS.slice(0, encounterIndex + Number(reward)))
    possibleXp = [...possibleXp, ...possibleXp.map(xp => xp + HERO_PROGRESSION.awards[kind])];
  const heroes: ClassFeatProjectedHero[] = [];
  for (const [i, row] of value.party.entries()) {
    const hero = projectClassFeatHero(row, HERO_IDS[i], context.catalog);
    if (!hero || !possibleXp.includes(hero.xp) ||
        (boundaryRevision === 0 && hero.hp !== hero.maxHp)) return null;
    heroes.push(hero);
  }
  const party = heroes.map(({ heroId, xp, hp }) => ({ heroId, xp, hp }));
  const ledgers = decodeClassFeatSave(value.featText, { ...scope, revision, party: party.map(({ heroId, xp }) => ({heroId, xp})) });
  if (!ledgers.ok || revision - boundaryRevision < ledgers.ledgers.reduce((sum, row) => sum + row.picks.length, 0)) return null;
  // The legacy reader understands seeded reward/inventory validation. Give it a
  // transient liveness view (full HP required at initial preparation), never
  // substituting its learned list, revision or HP into the new saved state.
  const liveness = heroes.map(h => ({ heroId: h.heroId, hp: boundaryRevision === 0 ? h.maxHp : Number(h.hp > 0),
    maxHp: context.catalog.heroes[h.heroId].stats.maxHp, xp: 0, level: 1, learned: h.initialAbilities }));
  const checked = readRunSnapshot({ items: { ...value.items, run: {
    id: scope.runId, format: RUN_FORMAT_VERSION, versions: versions(context), seed, encounters: [...context.definition.encounters],
    encounterIndex, revision: boundaryRevision, party: liveness, phase: reward ? 'reward' : 'battle',
    pendingReward: reward ? { id: `${scope.runId}:reward:${encounterIndex}`, seed: deriveRunSeed(seed, 'reward', encounterIndex) } : null,
  } }, activeBattle:null, battlefield:null, ...(tracked ? { stats: value.stats } : {}) }, context);
  if (!checked.ok) return null;
  const { run: _discard, ...items } = checked.state.items;
  // The shared reader also accepts a previous reward format for legacy saves.
  // A fresh tagged run belongs only to the current policy and seeded catalog.
  if (items.offer && items.offer.version !== REWARD_POLICY.version ||
      !validPriorOwnership(items.ownership, scope.runId, seed, encounterIndex, context)) return null;

  const snapshot: ShortRunFeatSnapshot = { seed, encounterIndex, phase, revision, items, party, featText: value.featText,
    ...(checked.state.stats ? { stats: checked.state.stats } : {}) };
  return { snapshot, heroes };
}

function serialize(snapshot: ShortRunFeatSnapshot, context: RunSaveContext) {
  const body = { kind: KIND, format: FORMAT, identity: identity(context), payload: snapshot };
  return canonical({ ...body, digest: hashJson(body) });
}

/** Resting snapshot only: no storage registration, migration, or attestation of battle history. */
export function encodeShortRunFeatSnapshot(value: unknown, scope: ShortRunFeatScope, context: RunSaveContext): string | null {
  if (!validScope(scope)) return null;
  const result = readSnapshot(value, scope, context);
  if (!result) return null;
  const text = serialize(result.snapshot, context);
  return text.length <= RUN_SAVE_MAX_CODE_UNITS ? text : null;
}
export function decodeShortRunFeatSnapshot(text: unknown, scope: ShortRunFeatScope, context: RunSaveContext) {
  if (!validScope(scope) || typeof text !== 'string' || text.length > RUN_SAVE_MAX_CODE_UNITS) return null;
  try {
    const data: unknown = JSON.parse(text);
    if (!hasShape(data, ['kind','format','identity','payload','digest']) || data.kind !== KIND || data.format !== FORMAT ||
        data.identity !== identity(context) || typeof data.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(data.digest)) return null;
    const result = readSnapshot(data.payload, scope, context);
    return result && serialize(result.snapshot, context) === text ? result : null;
  } catch { return null; }
}
