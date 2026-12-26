import { CLASS_FEAT_CANDIDATE_VERSION, CLASS_FEAT_TIERS, classFeatCandidates } from '../content/classFeatCandidates';
import { HERO_IDS } from '../content/constants';
import { dungeonIdentity } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID } from './classFeatL10PlaytestProjection';
import { chooseQualifiedL10Candidate, L10_OFFER_CEILING, qualifiedL10Ids } from './classFeatL10Qualification';
import { CLASS_FEAT_MAX_XP, CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS,
  awardClassFeatXp, freshClassFeatLedger, type ClassFeatLedger } from './classFeatProgression';
import { RNG_VERSION, RULES_VERSION } from './constants';
import { hashJson } from './contentIdentity';
import { dungeonBattle, dungeonBoundary, dungeonItem, freshRankedDungeon, stepDungeon, type DungeonState } from './dungeon';
import { utf8Bytes } from './dungeonSaveEnvelope';
import { rankedDungeonProductionFeats as pins, type RankedFeatDecision, type RankedProductionFeatReplay } from './rankedDungeonProductionFeats';
import { advanceReplayCombat, rankedDungeonReplayLimits as limits, type RankedDungeonReplayProgress } from './rankedDungeonReplay';
import { hasShape, isDenseArray, isPlainRecord } from './validation';

const progression = hashJson({
  version: CLASS_FEAT_PROGRESSION_VERSION, thresholds: CLASS_FEAT_XP_THRESHOLDS, maxXp: CLASS_FEAT_MAX_XP,
  awards: HERO_PROGRESSION.awards, hpPerLevel: HERO_PROGRESSION.hpPerLevel, heroes: HERO_IDS,
  candidates: CLASS_FEAT_CANDIDATE_VERSION, ceiling: L10_OFFER_CEILING,
  tiers: CLASS_FEAT_TIERS.filter(tier => tier <= L10_OFFER_CEILING),
  options: classFeatCandidates.filter(candidate => qualifiedL10Ids.some(id => id === candidate.id))
    .map(({ id, heroId, tier }) => ({ id, heroId, tier })),
});

const built = {
  rules: RULES_VERSION, rng: RNG_VERSION, content: hashJson({ dungeonIdentity, progression: HERO_PROGRESSION }),
  mechanics: CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID, progression,
};
const expected = {
  rules: pins.rulesVersion, rng: pins.rngVersion, content: pins.contentVersion,
  mechanics: pins.mechanicsVersion, progression: pins.progressionVersion,
};

interface ReplayWindow {
  readonly runId: string;
  readonly seed: number;
  readonly createdAt: number;
  readonly opensAt: number;
  readonly closesAt: number;
  readonly finishBy: number;
}

function isDecision(value: unknown): value is RankedFeatDecision {
  return hasShape(value, ['type', 'heroId', 'earnedTier', 'candidateId']) && value.type === 'feat' &&
    HERO_IDS.some(id => id === value.heroId) && qualifiedL10Ids.some(id => id === value.candidateId) &&
    CLASS_FEAT_TIERS.some(tier => tier <= pins.offerThrough && tier === value.earnedTier);
}

/** Group framing only. The caller supplies the fictional run and clock independently of the recording. */
export function decodeProductionFeatReplay(text: string, window: ReplayWindow, now: number): RankedProductionFeatReplay | null {
  const { runId, seed, createdAt, opensAt, closesAt, finishBy } = window;
  if (![createdAt, opensAt, closesAt, finishBy, now].every(Number.isSafeInteger) ||
      !(opensAt <= createdAt && createdAt < closesAt && closesAt <= finishBy && createdAt <= now && now < finishBy) ||
      !/^[A-Za-z0-9-]{1,64}$/.test(runId) || !Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32 ||
      text.length > limits.bytes || utf8Bytes(text) > limits.bytes) return null;
  let data: unknown;
  try { data = JSON.parse(text); } catch { return null; }
  if (!hasShape(data, ['version', 'versions', 'rulesetId', 'encounterPolicy', 'runId', 'seed', 'inputs']) ||
      data.version !== pins.replayVersion || data.rulesetId !== pins.id || data.encounterPolicy !== pins.encounterPolicy ||
      data.runId !== runId || data.seed !== seed || !isDenseArray(data.inputs, limits.inputs)) return null;
  const versions = data.versions;
  if (!hasShape(versions, Object.keys(expected)) || Object.entries(expected).some(([key, pin]) =>
      versions[key] !== pin || built[key as keyof typeof built] !== pin)) return null;

  let count = 0;
  for (const group of data.inputs) {
    if (hasShape(group, ['type', 'cells']) && group.type === 'walk' && isDenseArray(group.cells) && group.cells.length)
      count += group.cells.length;
    else if (hasShape(group, ['type', 'decisions']) && group.type === 'combat' && isDenseArray(group.decisions))
      count += group.decisions.length;
    else if (isDecision(group) || (hasShape(group, ['type', 'choice']) && group.type === 'item' && isPlainRecord(group.choice)))
      count++;
    else return null;
    if (count > limits.inputs) return null;
  }
  return { version: pins.replayVersion, rulesetId: pins.id, encounterPolicy: pins.encounterPolicy,
    versions: { ...expected }, runId, seed, inputs: data.inputs as RankedProductionFeatReplay['inputs'] };
}

type Party = readonly ClassFeatLedger[];

/** Pure ledger transitions. Victory events are internal evidence from completed combat, never replay inputs. */
export function reduceProductionFeats(party: Party, event: RankedFeatDecision | {
  type: 'victory'; kind: keyof typeof HERO_PROGRESSION.awards; survivors: readonly ClassFeatLedger['heroId'][];
}): Party | null {
  if (event.type === 'victory') {
    const award = HERO_PROGRESSION.awards[event.kind];
    const next: ClassFeatLedger[] = [];
    for (const hero of party) {
      const result = awardClassFeatXp(hero, award, event.survivors.includes(hero.heroId));
      if (!result.ok) return null;
      next.push(result.ledger);
    }
    return next;
  }
  const { heroId, earnedTier, candidateId } = event;
  const hero = party.find(entry => entry.heroId === heroId);
  if (!hero) return null;
  const choice = chooseQualifiedL10Candidate(hero, { heroId, earnedTier, candidateId });
  return choice.ok ? party.map(entry => entry === hero ? choice.ledger : entry) : null;
}

/** Replay a prefix through complete combat groups. No score, save or feat effects. */
export function replayProductionFeats(text: string, window: ReplayWindow, now: number) {
  const replay = decodeProductionFeatReplay(text, window, now);
  if (!replay) return null;
  let party: Party = HERO_IDS.map(freshClassFeatLedger);
  const progress: RankedDungeonReplayProgress = {
    dungeon: freshRankedDungeon(replay.runId, replay.seed, pins),
    inputIndex: 0, decisionIndex: 0, battle: null, commands: 0, battles: [], reloads: [],
  };
  for (const [index, group] of replay.inputs.entries()) {
    const dungeon: DungeonState = progress.dungeon;
    if (dungeon.phase === 'defeat') return null;
    if (group.type === 'combat') {
      if (dungeon.phase !== 'battle' || !dungeon.activeBattle) return null;
      const source = dungeonBattle(dungeon);
      if (!source) return null;
      while (progress.inputIndex === index) {
        if (advanceReplayCombat(progress, source, group.decisions)) return null;
      }
      // V2 has no automatic revival. Read survivors before any subsequent item action.
      if (progress.dungeon.phase === 'ready') {
        const survivors = progress.dungeon.party.filter(hero => hero.hp > 0).map(hero => hero.heroId);
        const next = reduceProductionFeats(party, { type: 'victory', kind: source.selection.kind, survivors });
        if (!next) return null;
        party = next;
      }
      continue;
    }
    if (group.type === 'walk') {
      for (const destination of group.cells) {
        const { id, depth, revision } = progress.dungeon;
        if (!Number.isSafeInteger(destination)) return null;
        const step = stepDungeon(progress.dungeon, { id, depth, revision, destination });
        if (!step.ok || step.state.floors.length > limits.floors) return null;
        progress.dungeon = step.state;
      }
    } else if (group.type === 'item') {
      const boundary = dungeonBoundary(dungeon);
      if (Object.keys(boundary).some(key => Object.hasOwn(group.choice, key))) return null;
      const item = dungeonItem(dungeon, { ...group.choice, ...boundary });
      if (!item.ok) return null;
      progress.dungeon = item.state;
    } else {
      if (dungeon.phase !== 'ready') return null;
      const next = reduceProductionFeats(party, group);
      if (!next) return null;
      party = next;
    }
    progress.inputIndex++;
  }
  return { party, phase: progress.dungeon.phase, dungeon: progress.dungeon };
}
