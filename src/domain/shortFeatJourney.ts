import { HERO_IDS } from '../content/constants';
import { desertRunCatalog as catalog } from '../content/desertCatalog';
import { authoredRun as definition, battlefieldEncounters as encounters } from '../content/encounters';
import { itemCatalog as items } from '../content/items';
import { HERO_PROGRESSION, SHORT_RUN_KINDS } from '../content/progression';
import { prepareClassFeatL10BattleRecipe } from './classFeatBattle';
import { CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID, projectQualifiedL10Roster } from './classFeatL10PlaytestProjection';
import { issueShortFeatEncounter } from './classFeatL10PlaytestScope';
import { awardClassFeatXp, CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger, type ClassFeatLedger } from './classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from './classFeatSaveEnvelope';
import { canonical, hashCanonical, hashJson } from './contentIdentity';
import { initializeDungeonBattle } from './dungeon';
import { featJourney, type Rest } from './featJourney';
import { applyItemCommand, settleDraughts, type ItemCommand, type RunItems } from './items';
import { progressHero, type ProgressHero } from './progression';
import { createRewardOffer } from './rewards';
import { deriveRunSeed, runBoundaryId, transitionRun, type RunState } from './run';
import { freshRunSnapshot } from './runBattle';
import { resolveRunBattlefield, RUN_SAVE_MAX_CODE_UNITS, type RunSaveContext, type RunSnapshot } from './runSaveEnvelope';
import { decodeShortRunFeatSnapshot, encodeShortRunFeatSnapshot, type ShortRunFeatSnapshot } from './shortRunFeatEnvelope';
import { hasShape } from './validation';

const context: RunSaveContext = { catalog, definition, encounters, items };
const scope = (runId: string) => ({ runId, mode: 'short-run', policy: CLASS_FEAT_PROGRESSION_VERSION } as const);
const kind = 'tactics-guru:short-run-class-feats';
const pins = { cohort: 'opt-in-short-l2-v1', rules: CLASS_FEAT_PROGRESSION_VERSION, catalog: CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID };
type Action = { type: 'begin' } | { type: 'item'; command: ItemCommand };
export interface ShortFeatRest extends Rest {
  save: ShortRunFeatSnapshot;
  snapshot: RunSnapshot;
  roster: readonly ProgressHero[];
}
function wrap(id: string, snapshot: string) {
  const body = { kind, format: 2, pins, id, snapshot };
  const text = canonical({ ...body, digest: hashJson(body) });
  return text.length <= RUN_SAVE_MAX_CODE_UNITS ? text : null;
}
function save(source: RunItems, ledgers: readonly ClassFeatLedger[], revision: number) {
  const { run, ...inventory } = source;
  const { id, seed, encounterIndex } = run;
  const party = run.party.map(({ heroId, hp, xp }) => ({ heroId, hp, xp }));
  const component = encodeClassFeatSave(ledgers, { ...scope(id), revision, party: party.map(({ heroId, xp }) => ({ heroId, xp })) });
  if (!component.ok) return null;
  const snapshot = encodeShortRunFeatSnapshot({ seed, encounterIndex, revision, party, items: inventory,
    phase: run.phase === 'reward' ? 'reward' : 'preparation', featText: component.text }, scope(id), context);
  return snapshot && wrap(id, snapshot);
}

function readRest(text: string): ShortFeatRest | null {
  if (text.length > RUN_SAVE_MAX_CODE_UNITS) return null;
  const raw: unknown = JSON.parse(text);
  if (!hasShape(raw, ['kind','format','pins','id','snapshot','digest']) || typeof raw.id !== 'string' ||
      typeof raw.snapshot !== 'string' || wrap(raw.id, raw.snapshot) !== text) return null;
  const id = raw.id;
  const decoded = decodeShortRunFeatSnapshot(raw.snapshot, scope(id), context);
  if (!decoded) return null;
  const { seed, revision, party, encounterIndex, phase, featText } = decoded.snapshot;
  const component = decodeClassFeatSave(featText, { ...scope(id), revision, party: party.map(({ heroId, xp }) => ({ heroId, xp })) });
  if (!component.ok) return null;
  const roster = projectQualifiedL10Roster(component.ledgers, party, catalog);
  if (!roster) return null;
  // The existing reward and item validators use their own encounter counter
  // and automatic learned list. This view never grants actions or enters combat.
  const base = freshRunSnapshot(id, seed, context).items.run;
  const common = { ...base, encounterIndex, revision: encounterIndex * 2 + Number(phase === 'reward'),
    party: party.map(h => progressHero(h.heroId, h.xp, h.hp, catalog)) };
  const run: RunState = phase === 'reward' ? { ...common, phase,
    pendingReward: { id: id + ':reward:' + encounterIndex, seed: deriveRunSeed(seed, 'reward', encounterIndex) } }
    : { ...common, phase: 'battle', pendingReward: null };
  return { id, seed, revision, text, ended: false, save: decoded.snapshot, ledgers: component.ledgers, roster,
    snapshot: { items: { ...decoded.snapshot.items, run }, activeBattle: null, battlefield: null } };
}

export function shortItemBoundary({ run, itemRevision }: RunItems) {
  return { runId: run.id, revision: run.revision, encounterId: run.encounters[run.encounterIndex],
    boundaryId: runBoundaryId(run), itemRevision };
}

export function prepareShortFeatEncounter(text: string) {
  let rest;
  try { rest = readRest(text); } catch { return null; }
  if (!rest || rest.save.phase !== 'preparation') return null;
  const { id, revision, save: { party, encounterIndex: index, seed: runSeed }, ledgers, snapshot } = rest;
  const roster = projectQualifiedL10Roster(ledgers, party, catalog);
  const field = resolveRunBattlefield(snapshot.items, context);
  if (!roster || !field?.ok) return null;
  const seed = deriveRunSeed(runSeed, 'encounter', index);
  const map = { ...field.map, spawns: field.map.spawns.filter(spawn =>
    spawn.side === 'enemies' || party.some(hero => hero.heroId === spawn.unitId && hero.hp > 0)) };
  const base = { ...catalog, maps: { ...catalog.maps, [map.id]: map } };
  const { ownership } = snapshot.items;
  const prepared = prepareClassFeatL10BattleRecipe(roster,
    { ...scope(id), revision, party: party.map(({ heroId, xp }) => ({ heroId, xp })) },
    hashCanonical(text), base, { ownership, items }, pins);
  if (!prepared) return null;
  return {
    catalog: prepared.catalog, mapId: map.id, seed, index, battlefield: field.descriptor,
    finish() {
      prepared.bind();
      return initializeDungeonBattle(map.id, seed, prepared.catalog, roster, ownership, false);
    },
  };
}

export const shortFeatJourney = featJourney<ShortFeatRest, Action>({
  mode: 'short-run', limit: RUN_SAVE_MAX_CODE_UNITS,
  fresh(id, seed) {
    return save(freshRunSnapshot(id, seed, context).items, HERO_IDS.map(freshClassFeatLedger), 0);
  },
  readRest,
  pick(rest, ledgers) {
    return save(rest.snapshot.items, ledgers, rest.revision + 1);
  },
  prepare(rest, action) {
    if (action.type === 'begin') return rest.save.phase === 'preparation' ? { destination: null } : null;
    const state = rest.snapshot.items;
    const { runId, encounterId, boundaryId } = shortItemBoundary(state);
    const result = applyItemCommand(state, action.command, { runId, encounterId, boundaryId, activeBattle: false },
      definition, catalog, items);
    return result.ok ? save(result.state, rest.ledgers, rest.revision + 1) : null;
  },
  async enter(rest, destination) {
    return destination === null ? issueShortFeatEncounter(rest.text) : null;
  },
  // A completed run is a read-only replay. It cannot re-enter preparation.
  terminal(rest, final) {
    return final.outcome === 'playerLoss' || final.outcome === 'playerWin' && rest.save.encounterIndex === 2;
  },
  settle(rest, _, final, revision) {
    if (final.outcome !== 'playerWin') return null;
    const { run, ownership: before, itemRevision } = rest.snapshot.items;
    const ownership = settleDraughts(before, final.draughts);
    const { itemRevision: _counter, ...boundary } = shortItemBoundary(rest.snapshot.items);
    const party = run.party.map(hero => ({ ...hero,
      hp: final.units.find(u => u.side === 'player' && u.defId === hero.heroId)?.hp ?? 0 }));
    const result = transitionRun(run, { type: 'completeBattle', ...boundary, outcome: 'victory', party },
      definition, catalog, final.draughts);
    if (!ownership || !result.ok || result.state.phase !== 'reward') return null;
    const awards = rest.ledgers.map((ledger, i) => awardClassFeatXp(ledger,
      HERO_PROGRESSION.awards[SHORT_RUN_KINDS[run.encounterIndex]], party[i].hp > 0));
    if (!awards.every(a => a.ok)) return null;
    return save({ run: result.state, ownership, itemRevision, offer: createRewardOffer(result.state, items) },
      awards.map(a => a.ledger), revision);
  },
});
