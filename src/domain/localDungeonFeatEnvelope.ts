import { HERO_IDS } from '../content/constants';
import { dungeonContent, dungeonIdentity } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import type { AbilityId, HeroId } from '../content/types';
import { CLASS_FEAT_CANDIDATE_VERSION } from '../content/classFeatCandidates';
import { CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS, classFeatLevel, freshClassFeatLedger } from './classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave, type ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { canonical, hashCanonical, hashJson } from './contentIdentity';
import { DUNGEON_VICTORY_RECOVERY, freshLocalDungeon, readDungeon, type DungeonState, type FloorDescriptor } from './dungeon';
import { CURRENT_DUNGEON_ENCOUNTER_POLICY } from './dungeonEncounters';
import { DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from './dungeonSaveEnvelope';
import { progressHero } from './progression';
import { hasShape, isDenseArray, isPlainRecord } from './validation';

// This kind is not accepted by the live save reader, game menu, storage, or ranked verifier.
const KIND = 'tactics-guru:local-dungeon-class-feats';
const FORMAT = 1;
const IDENTITY = hashJson({ dungeonIdentity, policy: CLASS_FEAT_PROGRESSION_VERSION,
  candidates: CLASS_FEAT_CANDIDATE_VERSION, levels: CLASS_FEAT_XP_THRESHOLDS, hpPerLevel: HERO_PROGRESSION.hpPerLevel,
  encounterPolicy: CURRENT_DUNGEON_ENCOUNTER_POLICY, recovery: DUNGEON_VICTORY_RECOVERY });
interface HeroRow { readonly heroId: HeroId; readonly xp: number; readonly hp: number }
interface ProjectedHero extends HeroRow {
  readonly level: number; readonly maxHp: number; readonly initialAbilities: readonly AbilityId[];
}
type RestWorld = Omit<DungeonState, 'party' | 'phase' | 'activeBattle' | 'battlefield'> & {
  readonly phase: 'ready' | 'reward'; readonly activeBattle: null; readonly battlefield: null;
};
export interface LocalDungeonFeatSnapshot {
  readonly world: RestWorld;
  readonly party: readonly HeroRow[];
  readonly featText: string;
}
export type LocalDungeonFeatScope = Pick<ClassFeatSaveContext, 'policy' | 'runId'> & { readonly mode: 'local-dungeon' };

function validScope(scope: unknown): scope is LocalDungeonFeatScope {
  return hasShape(scope, ['mode','policy','runId']) && scope.mode === 'local-dungeon' &&
    scope.policy === CLASS_FEAT_PROGRESSION_VERSION && typeof scope.runId === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(scope.runId);
}

/** Project only initial actions from the immutable baseline. Chosen IDs remain inert ledger entries. */
function projectHero(row: unknown, heroId: HeroId): ProjectedHero | null {
  if (!hasShape(row, ['heroId','xp','hp']) || row.heroId !== heroId || typeof row.xp !== 'number' || typeof row.hp !== 'number') return null;
  const level = classFeatLevel(row.xp);
  if (level === null) return null;
  const baseline = progressHero(heroId, 0, 0, dungeonContent.catalog);
  const maxHp = baseline.maxHp + (level - 1) * HERO_PROGRESSION.hpPerLevel[heroId];
  if (!Number.isSafeInteger(row.hp) || row.hp < 0 || row.hp > maxHp) return null;
  return { heroId, xp: row.xp, hp: row.hp, level, maxHp, initialAbilities: baseline.learned };
}

function contextFor(scope: LocalDungeonFeatScope, revision: number, heroes: readonly HeroRow[]): ClassFeatSaveContext {
  return { ...scope, revision, party: heroes.map(({ heroId, xp }) => ({ heroId, xp })) };
}

/** Construct only from a new local run, never from an existing/legacy save. */
export function freshLocalDungeonFeatSnapshot(runId: string, seed: number, layout?: FloorDescriptor['generator']): LocalDungeonFeatSnapshot {
  const { party: initial, ...world } = freshLocalDungeon(runId, seed, layout);
  const party = initial.map(({ heroId, hp }) => ({ heroId, hp, xp: 0 }));
  const scope = { mode: 'local-dungeon', policy: CLASS_FEAT_PROGRESSION_VERSION, runId } as const;
  const encoded = encodeClassFeatSave(HERO_IDS.map(freshClassFeatLedger), contextFor(scope, world.revision, party));
  if (!encoded.ok) throw new Error('Invalid fresh feat party');
  return { world: { ...world, phase: 'ready', activeBattle: null, battlefield: null }, party, featText: encoded.text };
}

function readSnapshot(value: unknown, scope: LocalDungeonFeatScope) {
  if (!hasShape(value, ['world','party','featText']) || !isDenseArray(value.party, HERO_IDS.length) ||
      value.party.length !== HERO_IDS.length || typeof value.featText !== 'string') return null;
  const world = value.world;
  // Do not lose hidden keys or invoke getters when spreading an in-memory world into the shared reader.
  if (!isPlainRecord(world) || !hasShape(world, Object.keys(world)) || Object.hasOwn(world, 'party') || world.id !== scope.runId ||
      world.encounterPolicy !== CURRENT_DUNGEON_ENCOUNTER_POLICY || world.victoryRecovery !== DUNGEON_VICTORY_RECOVERY ||
      !Object.hasOwn(world, 'stats') || !(world.phase === 'ready' || world.phase === 'reward') ||
      world.activeBattle !== null || world.battlefield !== null) return null;
  const heroes: ProjectedHero[] = [];
  for (const [i, row] of value.party.entries()) {
    const hero = projectHero(row, HERO_IDS[i]);
    if (!hero) return null;
    heroes.push(hero);
  }
  // At these two NON-combat boundaries the shared world validator needs only party liveness.
  // Never serialize this validation view, run a battle with it, or use it to supply XP/abilities.
  const liveness = heroes.map(h => progressHero(h.heroId, 0, h.hp > 0 ? 1 : 0, dungeonContent.catalog));
  const checked = readDungeon({ ...world, party: liveness });
  if (!checked.ok) return null;
  const { party: _discard, ...rest } = checked.state;
  const context = contextFor(scope, rest.revision, heroes);
  if (!decodeClassFeatSave(value.featText, context).ok) return null;
  const snapshot: LocalDungeonFeatSnapshot = { world: { ...rest, phase: world.phase, activeBattle: null, battlefield: null },
    party: heroes.map(({ heroId, xp, hp }) => ({ heroId, xp, hp })), featText: value.featText };
  return { snapshot, heroes };
}

function serialize(snapshot: LocalDungeonFeatSnapshot) {
  const body = canonical({ kind: KIND, format: FORMAT, identity: IDENTITY, payload: snapshot });
  return '{"digest":' + JSON.stringify(hashCanonical(body)) + ',' + body.slice(1);
}

/** Local integrity and structural validity only; admission/history and atomic storage belong to the caller. */
export function encodeLocalDungeonFeatSnapshot(value: unknown, scope: LocalDungeonFeatScope): string | null {
  if (!validScope(scope)) return null;
  const result = readSnapshot(value, scope);
  if (!result) return null;
  const text = serialize(result.snapshot);
  return utf8Bytes(text) <= DUNGEON_SAVE_MAX_BYTES ? text : null;
}

export function decodeLocalDungeonFeatSnapshot(text: unknown, scope: LocalDungeonFeatScope) {
  if (!validScope(scope) || typeof text !== 'string' || text.length > DUNGEON_SAVE_MAX_BYTES ||
      utf8Bytes(text) > DUNGEON_SAVE_MAX_BYTES) return null;
  try {
    const data: unknown = JSON.parse(text);
    if (!hasShape(data, ['kind','format','identity','payload','digest']) || data.kind !== KIND ||
        data.format !== FORMAT || data.identity !== IDENTITY || typeof data.digest !== 'string') return null;
    const result = readSnapshot(data.payload, scope);
    // Also rejects duplicate keys, normalized fields, and alternate spellings hidden behind a valid digest.
    return result && serialize(result.snapshot) === text ? result : null;
  } catch { return null; }
}
