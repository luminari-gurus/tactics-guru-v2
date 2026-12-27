import { CLASS_FEAT_CANDIDATE_VERSION, CLASS_FEAT_TIERS, classFeatCandidates } from '../content/classFeatCandidates';
import { HERO_IDS } from '../content/constants';
import { dungeonContent, dungeonIdentity } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID } from './classFeatL10PlaytestProjection';
import { L10_OFFER_CEILING, qualifiedL10Ids } from './classFeatL10Qualification';
import { CLASS_FEAT_MAX_XP, CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS,
  freshClassFeatLedger, type ClassFeatLedger } from './classFeatProgression';
import { RNG_VERSION, RULES_VERSION } from './constants';
import { hashJson } from './contentIdentity';
import { dungeonBoundary, dungeonItem, freshRankedDungeon, preservesHealingLimits, settleLostDungeonEncounter,
  settleWonDungeonEncounter, stepDungeon, type DungeonResult, type DungeonState } from './dungeon';
import { settleDraughts } from './items';
import { progressHero } from './progression';
import { reduceProductionFeats } from './rankedProductionLedger';
import { projectProductionEncounter, productionRoster } from './rankedProductionEncounter';
import { decodeDungeon, encodeDungeon, DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from './dungeonSaveEnvelope';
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

export { reduceProductionFeats } from './rankedProductionLedger';

// Only the ordinary world adapter carries automatic learned lists. Its contact
// snapshot supplies validated geometry and ownership, never combat actions.
function playCombat(progress: RankedDungeonReplayProgress, ledgers: Party, decisions: readonly unknown[]) {
  let entry = progress.dungeon;
  const projected = projectProductionEncounter(pins, entry, ledgers);
  if (!projected || !entry.encounterEntry) return null;
  let source = projected;
  progress.dungeon = { ...entry, party: source.roster, activeBattle: source.initial };
  const invalid = { ok: false, reason: 'invalidBattle' } as const;
  const accept = (state: DungeonState, battle: typeof source.initial): DungeonResult => {
    const checked = source.resume(battle);
    if (!checked || state.revision === Number.MAX_SAFE_INTEGER ||
        !preservesHealingLimits(state.activeBattle!, checked)) return invalid;
    if (checked.outcome === 'ongoing')
      return { ok: true, state: { ...state, revision: state.revision + 1, activeBattle: checked } };
    const ownership = settleDraughts(state.ownership, checked.draughts);
    if (!ownership) return invalid;
    if (checked.outcome === 'playerLoss')
      return settleLostDungeonEncounter(state, entry.party.map(hero => ({ ...hero, hp: 0 })), ownership);
    const won = source.victory(checked);
    if (!won) return invalid;
    // readDungeon enforces its original XP and HP bounds. Never clamp a
    // projected victory into the world or award a second time.
    const party = won.heroes.map(({ heroId, xp, hp }) => progressHero(heroId, xp, hp, dungeonContent.catalog));
    const settled = settleWonDungeonEncounter(state, checked, party, ownership);
    if (settled.ok) ledgers = won.party;
    return settled;
  };
  // Reconstruct only an internally replayed prefix. The ordinary codec covers
  // the entry. The active projected fight and picks have no disk format yet.
  const reconstruct = (state: DungeonState) => {
    const encoded = encodeDungeon(entry);
    if (!encoded.ok) return null;
    const restored = decodeDungeon(encoded.text);
    if (!restored.ok) return null;
    const text = JSON.stringify({ ledgers, battle: state.activeBattle, revision: state.revision, stats: state.stats });
    const bytes = utf8Bytes(encoded.text) + utf8Bytes(text);
    if (bytes > DUNGEON_SAVE_MAX_BYTES) return null;
    const snapshot = JSON.parse(text);
    const rebuilt = projectProductionEncounter(pins, restored.state, snapshot.ledgers);
    const activeBattle = rebuilt?.resume(snapshot.battle);
    if (!rebuilt || !activeBattle) return null;
    entry = restored.state;
    source = rebuilt;
    ledgers = snapshot.ledgers;
    return { bytes, state: { ...entry, revision: snapshot.revision, stats: snapshot.stats, party: source.roster, activeBattle } };
  };
  const index = progress.inputIndex;
  while (progress.inputIndex === index) {
    if (advanceReplayCombat(progress, { ...source, state: source.initial }, decisions, accept, reconstruct)) return null;
  }
  return ledgers;
}

/** Replay complete combat groups. No score, save or admission. */
export function replayProductionFeats(text: string, window: ReplayWindow, now: number) {
  const replay = decodeProductionFeatReplay(text, window, now);
  if (!replay) return null;
  let party: Party = HERO_IDS.map(freshClassFeatLedger);
  const progress: RankedDungeonReplayProgress = {
    dungeon: freshRankedDungeon(replay.runId, replay.seed, pins),
    inputIndex: 0, decisionIndex: 0, battle: null, commands: 0, battles: [], reloads: [],
  };
  for (const group of replay.inputs) {
    const dungeon: DungeonState = progress.dungeon;
    if (dungeon.phase === 'defeat') return null;
    if (group.type === 'combat') {
      if (dungeon.phase !== 'battle' || !dungeon.activeBattle) return null;
      const next = playCombat(progress, party, group.decisions);
      if (!next) return null;
      party = next;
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
      if (!next || !productionRoster(dungeon, next)) return null;
      party = next;
    }
    progress.inputIndex++;
  }
  const world = progress.dungeon;
  const roster = productionRoster(world, party);
  if (!roster) return null;
  const contact = world.phase === 'battle' ? projectProductionEncounter(pins, world, party) : null;
  if (world.phase === 'battle' && !contact) return null;
  return { party, phase: world.phase, reloads: progress.reloads, battles: progress.battles,
    dungeon: { ...world, party: roster, activeBattle: contact?.initial ?? null } };
}
