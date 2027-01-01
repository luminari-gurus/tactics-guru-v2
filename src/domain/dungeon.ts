import { profileRuleset, rankedDungeonV6 } from './rankedDungeonVersions';
import { generatedBattlefieldMapId } from '../content/battlefieldTypes';
import { awardHero, progressHero, projectClassStats, readProgressHero } from './progression';
import { HERO_PROGRESSION } from '../content/progression';
import { freshArrivalExploration, freshExploration, readExploration, movableExploration, visit, poiCell, neighbors, type Exploration } from './exploration';
import { MATERIAL_SHOP } from './materialTrade';
import { WORKSHOPS, isStarterRecipe, type StarterRecipe } from '../content/recipes';
import { craftResult, grantCraft } from './crafting';
import { planShop, planWorkshop, freshSafeExploration, safeEncounterPois, vaultFloorGeometry } from './dungeonSpawn';
import { HERO_IDS } from '../content/constants';
import { dungeonContent, DUNGEON_TEMPLATE } from '../content/dungeon';
import type { ContentCatalog, HeroId, MapId, MapRecord } from '../content/types';
import type { ItemCatalog, ItemDef, ItemId, ItemOwnership } from '../content/itemTypes';
import { GEAR_RARITY_VERSION, type GearRarity } from '../content/gearRarity';
import { isKeptGear, isStashGear, type KeptGear } from './keptGear';
import { generateFrozenMap, type GeneratedMap } from '../map/generate';
import { applyBiome, BIOMES } from '../map/biomes';
import { DEFAULT_BEHAVIORS, stepMovement } from '../map/movement';
import { canonical, hashJson, rememberCanonicalEncoding } from './contentIdentity';
import { hasShape, isDenseArray } from './validation';
import { canLearnLesson, lessonsOnOffer, projectLessons, readLessons, type DungeonLesson } from './lessons';
import type { LessonId } from '../content/lessons';
import { DUNGEON_LOOT_TIERS, lootTierItem } from '../content/dungeonLootTiers';
import type { EncounterKind } from '../content/encounterKinds';
import type { BlessingId } from '../content/blessings';
import { classGearCatalog } from '../content/items';
import { blessingsOnOffer, payWithItem, projectBlessings, readBlessings } from './blessings';
import { emptyItemOwnership, readItemOwnership, changePreparation, projectOwnedCatalog, grantOwnedItem, refitParty, settleDraughts, wornMaxHp, type ItemCommand } from './items';
import { readRewardOffer, rewardOffer, type RewardOffer } from './rewards';
import type { RunHero } from './run';
import { resolveBattlefield, sameBattlefield, layoutSeed, type BattlefieldDescriptor } from './battlefield';
import { createBattle } from './turns';
import { hasHealGoblinCap, readBattleState } from './battle';
import type { BattleState } from './types';
import { CURRENT_DUNGEON_ENCOUNTER_POLICY, DUNGEON_ENCOUNTER_POLICY, supportsOptionalVault, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, isSeededEncounterPolicy, LEGACY_ENCOUNTER_POLICY, dungeonBiome, hasOptionalVault, legacyDungeonEncounter, selectDungeonEncounter, readDungeonEncounterSelection, VAULT_DUNGEON_SLOT,
  encounterBattleCatalog, projectDungeonEnemies, type EncounterSelection, type DungeonEncounterPolicy } from './dungeonEncounters';
import { readBattlefieldDescriptor } from './battlefield';
import { encounterHpLimit } from './effects';
import { draughtHealing, enterWithDraughts, matchesDraughtStock } from './draughts';
import { boundedStat, dungeonEncountersRemaining, freshRunStats, readRunStats, type RunStats } from './runStats';
import { nextUint32, seedRng } from './rng';
import { MATERIAL_LOOT_TABLE_VERSION, rollMaterialLoot } from './materialLoot';
import { GATHERING_VERSION, planGatheringNodes } from './gatheringNodes';
import { DISARM_ROLL, disarmRoll, EXPLORATION_SITES, planExplorationSites, TRAP_DAMAGE, type CacheSite, type ExplorationSite, type TrapSite } from './explorationSites';
import type { MaterialId } from '../content/craftingMaterials';
import { HEAL_GOBLIN_CAST_LIMIT, UINT32_RANGE } from './constants';

export interface FloorDescriptor {
  readonly depth: number; readonly seed: number; readonly template: typeof DUNGEON_TEMPLATE;
  readonly generator: 'rooms-v1' | 'sector-graph-v1' | 'arena-v1'; readonly size?: number; readonly height?: number; readonly biome: typeof BIOMES[number]['version']; readonly mapHash: string;
  readonly upstairs: number; readonly downstairs: number;
  readonly encounters: readonly { readonly selection: EncounterSelection; readonly battlefield: BattlefieldDescriptor | null }[];
}
export interface DungeonLoot {
  readonly id: string; readonly slot: number; readonly rewardIndex: number; readonly cell: number;
  readonly itemId: ItemId; readonly quantity: 1; readonly remaining: 0 | 1;
  /** Crafting materials on the same pile (#890). Present exactly when the dungeon has `materialLoot`. */
  readonly materials?: readonly DungeonMaterialPile[];
}
export interface DungeonMaterialPile { readonly materialId: MaterialId; readonly quantity: number; readonly remaining: number }
export interface DungeonGatherNode { readonly id: string; readonly cell: number; readonly materials: readonly DungeonMaterialPile[] }
/** Floors also carry deterministic gathering nodes. Requires `materialLoot` and a vault-capable encounter policy. */
export const DUNGEON_GATHERING = GATHERING_VERSION;
/** Equipment instances carry a gear rarity (#892). Found loot is always Common. Absent on older dungeons. */
export const DUNGEON_GEAR_RARITY = GEAR_RARITY_VERSION;
/** The tier of every item found in a dungeon (Brian, #892): Rare+ comes from crafting, not loot. */
export const FOUND_GEAR_RARITY: GearRarity = 'common';
/** Victories also drop biome crafting materials from this versioned table. Absent on older dungeons. */
export const DUNGEON_MATERIAL_LOOT = MATERIAL_LOOT_TABLE_VERSION;
export interface DungeonFloor {
  readonly descriptor: FloorDescriptor; readonly position: number; readonly completed: number; readonly exploration: Exploration;
  /** Depleted records remain authoritative so a revisit cannot recreate a reward. */
  readonly loot?: readonly DungeonLoot[];
  /** Gathering nodes (#890), present exactly when the dungeon has `gathering`. Harvested nodes stay with zero remaining. */
  readonly nodes?: readonly DungeonGatherNode[];
  /** Hidden exploration sites (#175) and whether the party scouted for them. Present exactly when the dungeon has `explorationSites`. */
  readonly sites?: readonly ExplorationSite[];
  readonly scouted?: boolean;
}
/** The interrupted cardinal step, captured before an encounter moves the party. */
export interface DungeonEncounterEntry { readonly origin: number; readonly contact: number; readonly slot: number }
export const SURVIVOR_VICTORY_RECOVERY = 'quarter-missing-hp-v1';
export const DUNGEON_VICTORY_RECOVERY = 'quarter-missing-hp-revive-at-one-v2';
export const DUNGEON_LESSONS = 'enemy-lessons-v1';
export const DUNGEON_BLESSINGS = 'guardian-blessings-v1';
/** Changing `classGearCatalog` needs a new version, because saved drops are checked against it. */
export const DUNGEON_CLASS_GEAR = 'class-gear-v1';
/** Changing `CLASS_STAT_GAINS` needs a new version, because saved battles are rebuilt from it. */
export const DUNGEON_CLASS_STATS = 'class-stats-v1';
export interface DungeonState {
  readonly stats?: RunStats;
  readonly victoryRecovery?: typeof SURVIVOR_VICTORY_RECOVERY | typeof DUNGEON_VICTORY_RECOVERY;
  readonly materialLoot?: typeof DUNGEON_MATERIAL_LOOT;
  readonly gathering?: typeof DUNGEON_GATHERING;
  /** Requires `gathering`. Every owned equipment instance then carries a rarity, and the party can use gear from the account stash. */
  readonly gearRarity?: typeof DUNGEON_GEAR_RARITY;
  /** A profile world can borrow only from the profile frozen by its issuer. */
  readonly profileStash?: NonNullable<ReturnType<typeof profileRuleset>>['id'];
  /** Tactics learned from cleared encounters (#641). Absent when the dungeon has no lessons. */
  readonly lessons?: readonly DungeonLesson[];
  /** Drops depend on the kind of encounter beaten (#174). Absent when every kind shares the same odds. */
  readonly lootTiers?: typeof DUNGEON_LOOT_TIERS;
  /** Blessings taken after beating guardians (#174). Absent when the dungeon offers none. */
  readonly blessings?: readonly BlessingId[];
  /** Equipment drops include class gear (#173). Absent when only the original items drop. */
  readonly classGear?: typeof DUNGEON_CLASS_GEAR;
  /** Floors hide exploration sites (#175). */
  readonly explorationSites?: typeof EXPLORATION_SITES;
  /** Heroes gain accuracy and Will with their class level (#185). Absent when only HP grows. */
  readonly classStats?: typeof DUNGEON_CLASS_STATS;
  /** Local shop policy. Ranked shops are authorized separately by the issued ruleset. */
  readonly shops?: typeof MATERIAL_SHOP;
  readonly workshops?: typeof WORKSHOPS;
  readonly crafts?: readonly StarterRecipe[];
  readonly encounterPolicy: DungeonEncounterPolicy;
  readonly id: string; readonly seed: number; readonly revision: number; readonly depth: number;
  readonly floors: readonly DungeonFloor[]; readonly party: readonly RunHero[]; readonly ownership: ItemOwnership;
  readonly phase: 'ready' | 'battle' | 'reward' | 'defeat'; readonly offer: RewardOffer | null;
  readonly activeBattle: BattleState | null; readonly battlefield: BattlefieldDescriptor | null;
  /** Absent on legacy occupied-cell encounters whose origin cannot be recovered. */
  readonly encounterEntry?: DungeonEncounterEntry;
}
export type DungeonResult = { readonly ok: true; readonly state: DungeonState } | { readonly ok: false; readonly reason: string };
type HeroRecovery = { heroId: RunHero['heroId']; hp: number; revived: boolean };
type DungeonBattleResult = DungeonResult & { readonly recovery?: readonly HeroRecovery[] };
const fail = (reason: string): DungeonResult => ({ ok: false, reason });
/** Versions of the rules only ordinary local dungeons use, or null. They need the current victory
 * recovery, so ranked and feat dungeons never read them. */
const LOCAL_RULES = { lessons: DUNGEON_LESSONS, lootTiers: DUNGEON_LOOT_TIERS, blessings: DUNGEON_BLESSINGS, classGear: DUNGEON_CLASS_GEAR,
  explorationSites: EXPLORATION_SITES, classStats: DUNGEON_CLASS_STATS, shops: MATERIAL_SHOP, workshops: WORKSHOPS } as const;
export function localDungeonRules(s: Pick<DungeonState, keyof typeof LOCAL_RULES>): Partial<typeof LOCAL_RULES> | null {
  const rules = Object.entries(LOCAL_RULES).filter(([field]) =>
    !(field === 'workshops' && 'profileStash' in s) && s[field as keyof typeof LOCAL_RULES]);
  return rules.length ? Object.fromEntries(rules) : null;
}
export const safeCount = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const seedOk = (v: unknown): v is number => safeCount(v) && v <= 0xffffffff;
type DungeonFloorView = Pick<DungeonState, 'depth' | 'floors'>;
// Partial worlds must forward `gearRarity`; the reader rejects unrated gear in a rarity-tracking dungeon.
type DungeonGroundView = DungeonFloorView & Pick<DungeonState, 'phase' | 'ownership' | 'gearRarity'>;
type DungeonRoamingView = DungeonGroundView & Pick<DungeonState, 'encounterPolicy'>;
type DungeonStepWorld = DungeonRoamingView & Pick<DungeonState, 'id' | 'revision' | 'stats'>;
const floorAtDepth = (s: DungeonFloorView) => s.floors[s.depth - 1];
export const currentFloor = (s: DungeonState) => floorAtDepth(s);
export const dungeonSlot = (s: DungeonState) => currentFloor(s).completed;
export type DungeonStairStatus = 'available' | 'floorOne' | 'encounters' | 'reward' | 'battle' | 'defeat';
/** Progression eligibility only; discovery and the player's position remain separate. */
export function dungeonStairStatus(s: DungeonState, direction: 'ascend' | 'descend'): DungeonStairStatus {
  return worldStairStatus(s,direction);
}
function worldStairStatus(s: DungeonFloorView & Pick<DungeonState,'phase'>, direction: 'ascend' | 'descend'): DungeonStairStatus {
  if (direction === 'ascend' && s.depth === 1) return 'floorOne';
  if (s.phase !== 'ready') return s.phase;
  const floor = floorAtDepth(s);
  return direction === 'descend' && dungeonEncountersRemaining(floor) > 0 ? 'encounters' : 'available';
}
export const clearedDungeonSlots = (f: DungeonFloor): readonly number[] =>
  f.exploration.version === 'exploration-v2' ? f.exploration.cleared! : Array.from({length:f.completed},(_,i)=>i);
const clearedCompositions = (floors: readonly DungeonFloor[]): ReadonlySet<string> => new Set(floors.flatMap(floor =>
  clearedDungeonSlots(floor).flatMap(slot => {
    const { selection } = floor.descriptor.encounters[slot];
    return 'compositionId' in selection ? [selection.compositionId] : [];
  })));
/** Lessons the party has earned and nobody has learned. */
export const availableLessons = (s: DungeonState) => s.lessons && s.phase === 'ready' ? lessonsOnOffer(s.lessons, clearedCompositions(s.floors)) : [];
const guardiansBeaten = (floors: readonly DungeonFloor[]): number => floors.filter(floor =>
  clearedDungeonSlots(floor).some(slot => floor.descriptor.encounters[slot].selection.kind === 'boss')).length;
/** Blessings the party may take now, one for each guardian beaten. */
export const availableBlessings = (s: DungeonState) => s.blessings && s.phase === 'ready'
  ? blessingsOnOffer(s.blessings, guardiansBeaten(s.floors), s.party.some(hero => hero.hp < hero.maxHp)) : [];
/** Heroes with their level, equipment, lessons and blessings applied to a baseline catalog. */
export const projectDungeonHeroes = (s: Pick<DungeonState, 'ownership' | 'party' | 'lessons' | 'blessings' | 'classStats'>, baseline: ContentCatalog): ContentCatalog =>
  projectBlessings(projectLessons(projectOwnedCatalog(s.ownership, s.party,
    s.classStats ? projectClassStats(s.party, baseline) : baseline, classGearCatalog), s.lessons), s.blessings);
export function dungeonContactAt(floor: DungeonFloor, destination: number, width: number) {
  const cleared = clearedDungeonSlots(floor);
  return floor.exploration.pois.find(poi => !cleared.includes(poi.encounterSlot) && poiCell(poi, width) === destination);
}
/** The encounter slot being fought or last won on the current floor, independent of completion order. */
export const activeDungeonSlot = (s: DungeonState): number => currentFloor(s).exploration.version === 'exploration-v2'
  ? currentFloor(s).exploration.active ?? currentFloor(s).completed : currentFloor(s).completed;
export function dungeonSeed(seed: number, depth: number, purpose: 'floor' | 'battle' | 'reward', slot = 0): number {
  if (!seedOk(seed) || !safeCount(depth, 1) || !safeCount(slot) || slot > VAULT_DUNGEON_SLOT) throw new RangeError('Invalid dungeon seed inputs');
  return Number.parseInt(hashJson({ seed, depth, purpose, slot, policy: 'dungeon-seeds-v1' }).slice(-8), 16);
}
// Saved movement validates the whole snapshot repeatedly. Cache only normalized,
// immutable facts that can be reused in the same validation context.
const MAX_DUNGEON_FLOORS = 8192;
const admittedEncounters = new Map<string, true>();
function admissionKey(seed: number, selection: EncounterSelection, battlefield: BattlefieldDescriptor) {
  return hashJson({ seed, selection, battlefield });
}
// Only normalized descriptors enter this cache. Historical encounters must still
// resolve their battlefield geometry the first time their floor becomes current.
const checkedDescriptors = new WeakMap<FloorDescriptor, { seed: number; policy: DungeonEncounterPolicy; current: boolean }>();
const checkedFloors = new WeakMap<DungeonFloor, { id: string; seed: number; policy: DungeonEncounterPolicy; current: boolean; materials: boolean; gathering: boolean; rules: string }>();
function freezeDungeonParts(value: object): void {
  if (checkedDescriptors.has(value as FloorDescriptor)) return;
  for (const part of Object.values(value)) {
    if (part !== null && typeof part === 'object') freezeDungeonParts(part);
  }
  Object.freeze(value);
}
function rememberAdmission(key: string) {
  admittedEncounters.delete(key); admittedEncounters.set(key, true);
  if (admittedEncounters.size > 128) admittedEncounters.delete(admittedEncounters.keys().next().value!);
}
// Register only maps frozen by FloorCache. Metadata is weakly held, never part
// of the hashed map or supplied by a save, and cannot outlive the owned geometry.
const floorGeometryFacts = new WeakMap<GeneratedMap, { value?: { mapHash: string; upstairs: number; downstairs: number } }>();
/** Only resolved geometry is evicted. Durable descriptors/completion never enter this cache. */
export class FloorCache {
  private maps = new Map<string, GeneratedMap>();
  constructor(private readonly capacity = 3) {}
  get size() { return this.maps.size; }
  resolve(seed: number, generator: FloorDescriptor['generator'] = 'rooms-v1', size = 20, height = size, hasVault = false): GeneratedMap {
    const key = `${seed}:${generator}:${size}:${height}:${hasVault}`;
    let map = this.maps.get(key);
    if (!map) {
      map = generateFrozenMap(seed, generator === 'rooms-v1' ? 'rooms' : generator === 'arena-v1' ? 'arena' : 'sector-graph', size, height);
      if (hasVault) map = vaultFloorGeometry(map);
      floorGeometryFacts.set(map, {});
    }
    this.maps.delete(key); this.maps.set(key, map);
    if (this.maps.size > this.capacity) this.maps.delete(this.maps.keys().next().value!);
    return map;
  }
}
export const floorSize = (depth: number) => 20 + 4 * Math.min(depth - 1, 4);
// Square floors reach the viewport width at depth five; subsequent floors extend vertically.
const extraFloorHeight = (depth: number) => depth > 5 ? floorSize(depth) + depth - 5 : undefined;
const sharedFloorCache = new FloorCache(256);
export const floorMap = (descriptor: FloorDescriptor, cache = sharedFloorCache) => cache.resolve(
  descriptor.seed, descriptor.generator, descriptor.size ?? 20, descriptor.height, descriptor.encounters.length > VAULT_DUNGEON_SLOT,
);
/** Prior saves contain no per-slot geometry. Keep their fixed facts cheap until battle entry. */
function legacyEncounterPlans(depth: number): FloorDescriptor['encounters'] {
  return [0,1,2].map(slot=>({selection:legacyDungeonEncounter(depth,slot),battlefield:null}));
}
function floorGeometry(seed: number, depth: number, biome: FloorDescriptor['biome'], hasVault: boolean, cache = sharedFloorCache, generator: FloorDescriptor['generator'] = depth === 1 ? 'rooms-v1' : dungeonSeed(seed, depth, 'floor') % 4 === 0 ? 'arena-v1' : 'sector-graph-v1', height?: number): Omit<FloorDescriptor, 'encounters'> {
  const floorSeed = dungeonSeed(seed, depth, 'floor'), size = generator === 'rooms-v1' ? 20 : floorSize(depth), map = cache.resolve(floorSeed, generator, size, height, hasVault);
  const cached = floorGeometryFacts.get(map);
  const facts = cached?.value ?? { mapHash: hashJson(map), upstairs: map.cells.indexOf(1), downstairs: map.cells.lastIndexOf(1) };
  if (cached) cached.value = facts;
  return { depth, seed: floorSeed, template: DUNGEON_TEMPLATE, generator, ...(generator === 'rooms-v1' ? {} : {size}), ...(height === undefined ? {} : {height}), biome,
    ...facts };
}
export function floorDescriptor(seed: number, depth: number, cache = new FloorCache(), policy: DungeonEncounterPolicy = DUNGEON_ENCOUNTER_POLICY,
  generator?: FloorDescriptor['generator']): FloorDescriptor {
  const legacy = policy === LEGACY_ENCOUNTER_POLICY;
  const hasVault = hasOptionalVault(seed, depth, policy);
  const slots = hasVault ? [0, 1, 2, VAULT_DUNGEON_SLOT] : [0, 1, 2];
  const encounters = legacy ? legacyEncounterPlans(depth) : slots.map(slot => {
    const selection = selectDungeonEncounter(seed, depth, slot, policy);
    const resolved = resolveBattlefield(selection.encounter, dungeonSeed(seed, depth, 'battle', slot), encounterBattleCatalog(selection));
    if (!resolved.ok) throw Error(`Invalid dungeon encounter pairing ${selection.mapId}: ${resolved.errors.map(error => error.detail).join('; ')}`);
    rememberAdmission(admissionKey(dungeonSeed(seed, depth, 'battle', slot), selection, resolved.descriptor));
    return { selection, battlefield: resolved.descriptor };
  });
  return { ...floorGeometry(seed, depth, legacy ? 'grassland-v1' : `${dungeonBiome(seed, depth, policy)}-v1`, hasVault, cache, generator, extraFloorHeight(depth)), encounters };
}
/** Injectable uint32 draw so app entropy and tests share the same previous-seed collision rule. */
export function newDungeonSeed(draw: () => number, previous?: number): number {
  const seed = draw() >>> 0;
  return seed === previous ? (seed + 1) >>> 0 : seed;
}
function createDungeon(id: string, seed: number, encounterPolicy: DungeonEncounterPolicy, tracking: boolean,
  startingLayout?: FloorDescriptor['generator']): DungeonState {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id) || !seedOk(seed)) throw new RangeError('Invalid dungeon identity');
  if (encounterPolicy !== LEGACY_ENCOUNTER_POLICY && !isSeededEncounterPolicy(encounterPolicy)) throw new RangeError('Invalid encounter policy');
  const descriptor = floorDescriptor(seed, 1, undefined, encounterPolicy, startingLayout);
  const explore = supportsOptionalVault(encounterPolicy) ? freshSafeExploration : freshExploration;
  return { id, seed, encounterPolicy, revision: 0, depth: 1, floors: [{ descriptor, position: descriptor.upstairs, completed: 0, exploration: explore(descriptor.seed, descriptor.upstairs, floorMap(descriptor), descriptor.encounters.length) }],
    party: HERO_IDS.map(heroId => progressHero(heroId, 0, dungeonContent.catalog.heroes[heroId].stats.maxHp, dungeonContent.catalog)),
    ownership: emptyItemOwnership(), phase: 'ready', offer: null, activeBattle: null, battlefield: null,
    ...(tracking ? { stats: freshRunStats() } : {}) };
}
export function freshDungeon(id: string, seed: number, encounterPolicy: DungeonEncounterPolicy = DUNGEON_ENCOUNTER_POLICY, tracking = false): DungeonState {
  return createDungeon(id, seed, encounterPolicy, tracking);
}

/** The initial state of a ranked attempt under its pinned ruleset; replay and the client share it. */
export function freshRankedDungeon(id: string, seed: number, ruleset: { readonly id?: string; readonly encounterPolicy: DungeonEncounterPolicy;
  readonly materialLoot?: typeof DUNGEON_MATERIAL_LOOT; readonly gathering?: typeof DUNGEON_GATHERING }): DungeonState {
  const ranked = createDungeon(id, seed, ruleset.encounterPolicy, true);
  if (!ruleset.materialLoot) {
    if (ruleset.gathering) throw new RangeError('Gathering requires material loot');
    return ranked;
  }
  const crafting = { ...ranked, materialLoot: ruleset.materialLoot };
  if (!ruleset.gathering) return crafting;
  if (!supportsOptionalVault(ruleset.encounterPolicy)) throw new RangeError('Gathering requires a vault-capable policy');
  const gathering = withMaterials(ranked);
  const profile = profileRuleset(ruleset.id);
  return profile ? { ...gathering, gearRarity: DUNGEON_GEAR_RARITY, profileStash: profile.id,
    ...(profile === rankedDungeonV6 && { workshops: WORKSHOPS }) } : gathering;
}
/** Crafting materials and gathering nodes for a new dungeon. Add any exploration sites first. */
export const withMaterials = (s: DungeonState): DungeonState => ({ ...s, materialLoot: DUNGEON_MATERIAL_LOOT, gathering: DUNGEON_GATHERING,
  floors: s.floors.map(floor => ({ ...floor, nodes: dungeonGatherNodes(s.id, s.seed, floor.descriptor, floor.sites) })) });

export function freshLocalDungeon(id: string, seed: number, startingLayout?: FloorDescriptor['generator'],
  policy: typeof CURRENT_DUNGEON_ENCOUNTER_POLICY | typeof OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY = CURRENT_DUNGEON_ENCOUNTER_POLICY): DungeonState {
  // Feat dungeons start here with the older policy. Their saves do not know these rules.
  const local = { ...createDungeon(id, seed, policy, true, startingLayout), victoryRecovery: DUNGEON_VICTORY_RECOVERY } as const;
  return policy !== CURRENT_DUNGEON_ENCOUNTER_POLICY ? local
    : withExplorationSites({ ...local, lessons: [], lootTiers: DUNGEON_LOOT_TIERS, blessings: [], classGear: DUNGEON_CLASS_GEAR, classStats: DUNGEON_CLASS_STATS });
}
export function dungeonBoundary(s: DungeonState) {
  const slot = dungeonSlot(s), encounterId = `${s.id}:floor:${s.depth}:encounter:${slot}`;
  return { runId: s.id, revision: s.revision, itemRevision: s.revision, encounterId, boundaryId: `${encounterId}:${s.phase}` };
}
function dungeonRewardBoundary(s: DungeonState) {
  const reward = dungeonSlot(s) - 1;
  return { id: `${s.id}:floor:${s.depth}:reward:${reward}`, seed: dungeonSeed(s.seed, s.depth, 'reward', reward) };
}
export function dungeonOffer(s: DungeonState) {
  return rewardOffer(dungeonRewardBoundary(s), dungeonContent.items)!;
}
const equipmentIds = Object.values(classGearCatalog).filter(item => item.kind === 'equipment').map(item => item.id).sort();
/** Seeded independently of battle RNG. */
export function dungeonLootReward(s: Pick<DungeonState, 'id' | 'seed' | 'depth' | 'classGear'>, rewardIndex: number, slot: number, cell: number, tier?: EncounterKind): DungeonLoot {
  const items = Object.keys(dungeonContent.items).sort() as ItemId[];
  const draw = nextUint32(seedRng(dungeonSeed(s.seed, s.depth, 'reward', rewardIndex)));
  let itemId = tier ? lootTierItem(tier, Math.floor(draw.value * 100 / UINT32_RANGE)) : items[Math.floor(draw.value * items.length / UINT32_RANGE)];
  // The first draw keeps the odds of equipment. A second one picks which piece.
  if (s.classGear && classGearCatalog[itemId].kind === 'equipment')
    itemId = equipmentIds[Math.floor(nextUint32(draw.rng).value * equipmentIds.length / UINT32_RANGE)];
  return { id: `${s.id}:floor:${s.depth}:reward:${rewardIndex}:loot`, slot, rewardIndex, cell, itemId, quantity: 1, remaining: 1 };
}
/** A floor's cells, and the ones nothing may be placed on: both stairs and every starting encounter cell. */
function placementGround(descriptor: FloorDescriptor) {
  const map = floorMap(descriptor);
  const encounters = safeEncounterPois(descriptor.seed, descriptor.upstairs, map, descriptor.encounters.length);
  return { cells: map.cells, reserved: new Set([descriptor.upstairs, descriptor.downstairs, ...encounters.map(poi => poiCell(poi, map.width))]) };
}
const serviceLocations = new WeakMap<FloorDescriptor, { reservations: string; shop: number | null; workshop?: number | null }>();
/** Shared placement for local games and versioned replay. No mutable positions or quantities enter the draw. */
export const shopLocation = (floor: DungeonFloor) => serviceLocation(floor, 'shop');
export const workshopLocation = (floor: DungeonFloor) => serviceLocation(floor, 'workshop');
function serviceLocation(floor: DungeonFloor, kind: 'shop' | 'workshop'): number | null {
  const fixed = [...floor.sites ?? [], ...floor.nodes ?? []].map(site => site.cell);
  const reservations = fixed.join(',');
  const cached = serviceLocations.get(floor.descriptor);
  if (cached?.reservations === reservations && cached[kind] !== undefined) return cached[kind];
  const { reserved } = placementGround(floor.descriptor);
  for (const cell of fixed) reserved.add(cell);
  const map = floorMap(floor.descriptor), { upstairs } = floor.descriptor;
  const shop = planShop(map, upstairs, reserved);
  if (kind === 'shop') {
    serviceLocations.set(floor.descriptor, { reservations, shop });
    return shop;
  }
  if (shop !== null) reserved.add(shop);
  const workshop = planWorkshop(map, upstairs, reserved);
  serviceLocations.set(floor.descriptor, { reservations, shop, workshop });
  return workshop;
}
export function atShop(state: DungeonState): boolean {
  return state.phase === 'ready' && currentFloor(state).position === shopLocation(currentFloor(state));
}
export function atWorkshop(state: DungeonState): boolean {
  return state.workshops === WORKSHOPS && state.phase === 'ready' &&
    currentFloor(state).position === workshopLocation(currentFloor(state));
}

/** Recovering a paid order can deliver it away from the workshop, but never start one there. */
export function craftDungeon(state: DungeonState, recipeId: StarterRecipe, paid = false): DungeonResult {
  if (!isStarterRecipe(recipeId) || state.workshops !== WORKSHOPS || state.phase !== 'ready' ||
      state.activeBattle || (!paid && !atWorkshop(state))) return fail('wrongContext');
  const ownership = grantCraft(state, recipeId, paid);
  return ownership ? advance(state, { ownership, crafts: [...state.crafts ?? [], recipeId] }) : fail('capacity');
}
const freshSites = (id: string, seed: number, descriptor: FloorDescriptor) => ({ scouted: false,
  sites: planExplorationSites({ id, seed, depth: descriptor.depth, ...placementGround(descriptor) }) });
/** Hide exploration sites on the first floor of a new dungeon. Later floors get theirs on arrival. */
const withExplorationSites = (s: DungeonState): DungeonState => ({ ...s, explorationSites: EXPLORATION_SITES,
  floors: s.floors.map(floor => ({ ...floor, ...freshSites(s.id, s.seed, floor.descriptor) })) });
/** Sites the party knows about: all of them after scouting, otherwise those it has stood on or next to. */
export function discoveredSites(floor: DungeonFloor): readonly ExplorationSite[] {
  if (floor.scouted) return floor.sites!;
  const map = floorMap(floor.descriptor), visited = new Set(floor.exploration.visited);
  return (floor.sites ?? []).filter(({ cell }) => visited.has(cell) || neighbors(cell, map.width, map.height).some(next => visited.has(next)));
}
export const armedTrapAt = (floor: DungeonFloor, cell: number): TrapSite | undefined =>
  floor.sites?.find((site): site is TrapSite => site.cell === cell && site.status === 'armed');
/** Any living Ranger can disarm. */
export const canDisarmTraps = (s: Pick<DungeonState, 'party'>): boolean => s.party.some(hero => hero.heroId === 'ranger' && hero.hp > 0);
/** Armed traps next to the party. They are always discovered, because the party is beside them. */
export function trapsInReach(s: DungeonState): readonly TrapSite[] {
  const floor = currentFloor(s), map = floorMap(floor.descriptor);
  return s.phase === 'ready' ? neighbors(floor.position, map.width, map.height).flatMap(cell => armedTrapAt(floor, cell) ?? []) : [];
}
/** Finish a trap. A sprung one hurts every living hero but never defeats one. */
function resolveTrap(s: DungeonState, trap: TrapSite, status: 'disarmed' | 'sprung'): DungeonState {
  const floors = [...s.floors], floor = currentFloor(s);
  floors[s.depth - 1] = { ...floor, sites: floor.sites!.map(site => site.id === trap.id ? { ...trap, status } : site) };
  return { ...s, floors, party: status === 'disarmed' ? s.party
    : s.party.map(hero => hero.hp > 0 ? { ...hero, hp: Math.max(1, hero.hp - TRAP_DAMAGE) } : hero) };
}
/**
 * Deterministic gathering nodes for a floor, all unharvested. Never on either stair or an initial encounter cell.
 * Exploration sites keep their cells too. Only vault-capable policies (whose encounters come from `safeEncounterPois`)
 * support gathering.
 */
export function dungeonGatherNodes(id: string, seed: number, descriptor: FloorDescriptor, sites: readonly ExplorationSite[] = []): DungeonGatherNode[] {
  const biome = BIOMES.find(entry => entry.version === descriptor.biome);
  if (!biome) throw new RangeError('Unknown floor biome');
  const { cells, reserved } = placementGround(descriptor);
  for (const site of sites) reserved.add(site.cell);
  return planGatheringNodes({ seed, depth: descriptor.depth, biome: biome.id, cells, reserved }).map(node => ({
    id: `${id}:floor:${descriptor.depth}:node:${node.index}`, cell: node.cell,
    materials: node.materials.map(drop => ({ ...drop, remaining: drop.quantity })) }));
}
/** The seeded material drops for one victory on a floor, all still on the pile. Never reads battle RNG. */
export function dungeonMaterialLoot(s: Pick<DungeonState, 'seed'> & { readonly depth: number }, descriptor: Pick<FloorDescriptor, 'biome'>, rewardIndex: number): DungeonMaterialPile[] {
  const biome = BIOMES.find(entry => entry.version === descriptor.biome);
  if (!biome) throw new RangeError('Unknown floor biome');
  return rollMaterialLoot({ seed: s.seed, depth: s.depth, rewardIndex, biome: biome.id }).map(drop => ({ ...drop, remaining: drop.quantity }));
}
/** A ground pile or node offering crafting materials, in a fixed order. */
export type DungeonMaterialSource = Pick<DungeonLoot, 'id' | 'cell' | 'materials'>;
export function dungeonMaterialSourcesHere(s: DungeonState): readonly DungeonMaterialSource[] {
  if (!s.materialLoot || s.phase !== 'ready') return [];
  const floor = currentFloor(s);
  return [...floor.loot ?? [], ...(s.gathering === DUNGEON_GATHERING ? floor.nodes ?? [] : [])]
    .filter(source => source.cell === floor.position && source.materials?.some(pile => pile.remaining > 0));
}
export interface DungeonMaterialClaim {
  readonly lootId: string;
  /** The pile's materials the claim was offered from; a changed pile makes the claim stale. */
  readonly before: readonly DungeonMaterialPile[];
  /** Units the account did not take (over the 99 cap); they stay on the pile. */
  readonly refused: readonly { readonly materialId: MaterialId; readonly quantity: number }[];
}
/**
 * Record the account-accepted portion of offers here, without moving or advancing
 * revision. A changed, off-cell or duplicate offer refuses the whole settlement.
 */
export function settleDungeonMaterialPickup(s: DungeonState, claims: readonly DungeonMaterialClaim[]): DungeonResult {
  if (!s.materialLoot || s.phase !== 'ready') return fail('invalidLoot');
  const floor = currentFloor(s), offered = new Map(dungeonMaterialSourcesHere(s).map(source => [source.id, source]));
  const updates = new Map<string, DungeonMaterialPile[]>();
  for (const claim of claims) {
    const source = offered.get(claim.lootId), before = source?.materials;
    if (!before || updates.has(claim.lootId) || canonical(before) !== canonical(claim.before)) return fail('staleLoot');
    const refused = new Map(claim.refused.map(({ materialId, quantity }) => [materialId, quantity]));
    if (refused.size !== claim.refused.length || [...refused].some(([id, quantity]) =>
      !Number.isSafeInteger(quantity) || quantity < 0 || !before.some(pile => pile.materialId === id && quantity <= pile.remaining)))
      return fail('invalidLoot');
    updates.set(claim.lootId, before.map(pile => ({ ...pile, remaining: refused.get(pile.materialId) ?? 0 })));
  }
  const update = <T extends DungeonMaterialSource>(entry: T): T => {
    const materials = updates.get(entry.id);
    return materials ? { ...entry, materials } : entry;
  };
  const floors = [...s.floors];
  floors[s.depth - 1] = { ...floor, ...(floor.loot && { loot: floor.loot.map(update) }), ...(floor.nodes && { nodes: floor.nodes.map(update) }) };
  return readDungeon({ ...s, floors });
}
/** Found equipment is Common in rarity-tracking dungeons; consumables and older dungeons stay unrated. */
const foundRarity = (s: Pick<DungeonGroundView, 'gearRarity'>, def: ItemDef) =>
  s.gearRarity && def.kind === 'equipment' ? FOUND_GEAR_RARITY : undefined;
function projectedLootPickup(s: DungeonGroundView, cell: number) {
  const floor = floorAtDepth(s), cleared = clearedDungeonSlots(floor);
  let ownership = s.ownership;
  const collected = new Set<string>();
  if (s.phase !== 'ready' || floor.exploration.pois.some(poi => !cleared.includes(poi.encounterSlot) && poiCell(poi, floor.descriptor.size ?? 20) === cell))
    return { ownership, collected };
  // The reader stores records in completion order. Each fitting record is an
  // independent grant, so a full stack cannot prevent a different item fitting.
  const caches = (floor.sites ?? []).filter((site): site is CacheSite => site.status === 'open');
  for (const loot of [...(floor.loot ?? []).filter(record => record.remaining), ...caches]) if (loot.cell === cell) {
    const def = classGearCatalog[loot.itemId];
    const granted = grantOwnedItem(ownership, def, loot.id, foundRarity(s, def));
    if (granted) { ownership = granted; collected.add(loot.id); }
  }
  return { ownership, collected };
}
/** Capacity preview uses the exact pickup rules and never changes state or RNG. */
export function collectableDungeonLoot(s: DungeonState, cell: number): number {
  return projectedLootPickup(s, cell).collected.size;
}
/** Part of an accepted move/preparation transition; never adds a revision or enemy tick. */
function pickupDungeonLoot<T extends DungeonGroundView>(s: T): T {
  const floor = floorAtDepth(s), pickup = projectedLootPickup(s, floor.position);
  if (!pickup.collected.size) return s;
  const floors = [...s.floors];
  floors[s.depth - 1] = { ...floor,
    ...(floor.loot && { loot: floor.loot.map(loot => pickup.collected.has(loot.id) ? { ...loot, remaining: 0 } : loot) }),
    ...(floor.sites && { sites: floor.sites.map(site => pickup.collected.has(site.id) ? { ...site, status: 'taken' } as CacheSite : site) }) };
  return { ...s, floors, ownership: pickup.ownership };
}
/** Rebuild the encounter origin using the active save's rules, or current rules for a new entry. */
export function dungeonBattle(s: DungeonState) {
  return buildDungeonBattle(s, !s.activeBattle || hasHealGoblinCap(s.activeBattle.units));
}
type DungeonEncounterGeometrySource = Pick<DungeonState, 'seed' | 'depth'> & {
  readonly slot: number;
  readonly plan: FloorDescriptor['encounters'][number];
  readonly party: readonly Pick<RunHero, 'heroId' | 'hp' | 'maxHp'>[];
};

// Every accepted battle command rebuilds its encounter, and only one battle is active at a time.
// The catalog is derived from the selection, so seed and selection cover every generator input.
let lastBattlefield: { readonly key: string; readonly resolved: ReturnType<typeof resolveBattlefield> & { ok: true } } | undefined;

/** Query a previously validated floor plan. This does not enter a battle or admit a save. */
export function resolveDungeonEncounterGeometry({seed,depth,slot,plan,party}: DungeonEncounterGeometrySource) {
  const living = new Set(party.filter(h => h.hp > 0).map(h => h.heroId));
  const partyStrength = party.reduce((total, hero) => total + (hero.hp > 0 ? (1 + hero.hp / hero.maxHp) / 2 : 0), 0);
  const authored = plan.selection.policy === LEGACY_ENCOUNTER_POLICY ? dungeonContent.catalog : encounterBattleCatalog(plan.selection);
  const battleSeed = dungeonSeed(seed, depth, 'battle', slot);
  const key = canonical({ seed: battleSeed, selection: plan.selection });
  const resolved = lastBattlefield?.key === key ? lastBattlefield.resolved : resolveBattlefield(plan.selection.encounter, battleSeed, authored);
  if (resolved.ok) lastBattlefield = { key, resolved };
  if (!resolved.ok || (plan.battlefield === null ? plan.selection.policy !== LEGACY_ENCOUNTER_POLICY : !sameBattlefield(plan.battlefield, resolved.descriptor))) return null;
  const baseline = plan.selection.policy === LEGACY_ENCOUNTER_POLICY ? authored
    : projectDungeonEnemies(depth, plan.selection.kind, authored, plan.selection.scalingPolicy, partyStrength);
  const map: MapRecord = { ...resolved.map, spawns: resolved.map.spawns.filter(p => p.side === 'enemies' || living.has(p.unitId)) };
  return { seed:battleSeed, map, baseline, battlefield:resolved.descriptor, selection:plan.selection } as const;
}

function buildDungeonBattle(s: DungeonState, cappedHealing: boolean) {
  const slot = activeDungeonSlot(s);
  const plan = currentFloor(s).descriptor.encounters[slot];
  if (!plan) return null;
  const geometry = resolveDungeonEncounterGeometry({seed:s.seed,depth:s.depth,slot,plan,party:s.party});
  if (!geometry) return null;
  const { map, baseline, battlefield, selection } = geometry;
  const projected = projectDungeonHeroes(s, baseline);
  const catalog: ContentCatalog = { ...projected, maps: { ...projected.maps, [map.id]: map } };
  const state = initializeDungeonBattle(map.id, geometry.seed, catalog, s.party, s.ownership, cappedHealing);
  return state ? { state, catalog, battlefield, selection } : null;
}

/** Common seeded entry, with the already issued encounter catalog and persisted HP/stock. */
export function initializeDungeonBattle(mapId: MapId, seed: number, catalog: ContentCatalog,
  party: readonly Pick<RunHero, 'heroId' | 'hp'>[], ownership: ItemOwnership, cappedHealing: boolean) {
  const created = createBattle(mapId, seed, catalog);
  if (!created.ok) return null;
  const units = created.state.units.map(unit => {
    if (unit.side === 'player') return { ...unit, hp: party.find(hero => hero.heroId === unit.defId)!.hp };
    if (cappedHealing && unit.defId === 'goblin_shaman') return { ...unit, healGoblinRemaining: HEAL_GOBLIN_CAST_LIMIT };
    return unit;
  });
  const checked = readBattleState({ ...created.state, ...enterWithDraughts(ownership, classGearCatalog), units }, catalog);
  return checked.ok ? checked.state : null;
}
/** Validate unknown save data before it can reach generation or battle construction. */
export function readDungeon(input: unknown, items: ItemCatalog = dungeonContent.items): DungeonResult {
  try { return readDungeonValue(input, items); } catch { return fail("invalidState"); }
}
/** Internal world checks for separately versioned party and combat projections.
 * The published reader above always uses its own hero and battle validators. */
interface DungeonProjection {
  party: DungeonState['party'];
  battle(state: DungeonState): ReturnType<typeof buildDungeonBattle>;
}
export function readDungeonValue(input: unknown, items: ItemCatalog, projection?: DungeonProjection): DungeonResult {
  const tracked = typeof input === 'object' && input !== null && Object.hasOwn(input, 'stats');
  const entered = typeof input === 'object' && input !== null && Object.hasOwn(input, 'encounterEntry');
  const recovery = typeof input === 'object' && input !== null && Object.hasOwn(input, 'victoryRecovery');
  const materialLoot = typeof input === 'object' && input !== null && Object.hasOwn(input, 'materialLoot');
  const gathering = typeof input === 'object' && input !== null && Object.hasOwn(input, 'gathering');
  const crafted = typeof input === 'object' && input !== null && Object.hasOwn(input, 'crafts');
  const profile = typeof input === 'object' && input !== null && Object.hasOwn(input, 'profileStash');
  const workshopBoard = profile && (input as DungeonState).profileStash === rankedDungeonV6.id;
  const gearRarity = typeof input === 'object' && input !== null && Object.hasOwn(input, 'gearRarity');
  // Presence only. Each rule's own value is checked below.
  const rules = typeof input === 'object' && input !== null ? localDungeonRules(input as DungeonState) : null;
  if (!hasShape(input, ['id','seed','revision','depth','floors','party','ownership','phase','offer','activeBattle','battlefield', 'encounterPolicy',
    ...(tracked ? ['stats'] : []), ...(entered ? ['encounterEntry'] : []), ...(recovery ? ['victoryRecovery'] : []), ...(materialLoot ? ['materialLoot'] : []),
    ...(gathering ? ['gathering'] : []), ...(gearRarity ? ['gearRarity'] : []), ...(profile ? ['profileStash'] : []), ...(workshopBoard ? ['workshops'] : []), ...(crafted ? ['crafts'] : []), ...Object.keys(rules ?? {})]) ||
    rules?.lootTiers && input.lootTiers !== DUNGEON_LOOT_TIERS || rules?.classGear && input.classGear !== DUNGEON_CLASS_GEAR ||
    rules?.classStats && input.classStats !== DUNGEON_CLASS_STATS ||
    (rules?.workshops || workshopBoard) && (input.workshops !== WORKSHOPS || !gearRarity) ||
    rules?.shops && (input.shops !== MATERIAL_SHOP || !gathering) ||
    rules?.explorationSites && (input.explorationSites !== EXPLORATION_SITES || !supportsOptionalVault(input.encounterPolicy as DungeonEncounterPolicy)) ||
    rules && (input.victoryRecovery !== DUNGEON_VICTORY_RECOVERY || !isSeededEncounterPolicy(input.encounterPolicy)) ||
    profile && (!profileRuleset(input.profileStash) || input.encounterPolicy !== rankedDungeonV6.encounterPolicy ||
      !tracked || !gearRarity || recovery || !!rules) ||
    gearRarity && (input.gearRarity !== DUNGEON_GEAR_RARITY || !gathering || (!recovery && !profile)) ||
    gathering && (input.gathering !== DUNGEON_GATHERING || !materialLoot || !isSeededEncounterPolicy(input.encounterPolicy) ||
      !supportsOptionalVault(input.encounterPolicy)) ||
    recovery && input.victoryRecovery !== SURVIVOR_VICTORY_RECOVERY && input.victoryRecovery !== DUNGEON_VICTORY_RECOVERY ||
    // Material drops need contact entry and ground loot: seeded policies only. Ranked v3 has no victory recovery.
    materialLoot && (input.materialLoot !== DUNGEON_MATERIAL_LOOT || !isSeededEncounterPolicy(input.encounterPolicy)) ||
    typeof input.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(input.id) || !seedOk(input.seed) || !safeCount(input.revision) || !safeCount(input.depth, 1) ||
    !isDenseArray(input.floors, MAX_DUNGEON_FLOORS) || !input.floors.length || input.depth > input.floors.length || !isDenseArray(input.party, 3) || input.party.length !== 3) return fail('invalidState');
  const crafts = crafted ? input.crafts : [];
  if (!isDenseArray(crafts, input.revision) || !crafts.every(isStarterRecipe) ||
      crafted && (!rules?.workshops && !workshopBoard || !crafts.length)) return fail('invalidState');
  const stats = tracked ? readRunStats(input.stats) : null;
  if (tracked && !stats) return fail('invalidState');
  const policy = input.encounterPolicy;
  if (policy !== LEGACY_ENCOUNTER_POLICY && !isSeededEncounterPolicy(policy)) return fail('invalidPolicy');
  const ruleKey = JSON.stringify(rules), ownable = rules?.classGear || profile ? classGearCatalog : items;
  const floors: DungeonFloor[] = [];
  for (let i = 0; i < input.floors.length; i++) {
    const f = input.floors[i];
    const current = i + 1 === input.depth;
    const floorContext = items === dungeonContent.items ? checkedFloors.get(f as DungeonFloor) : undefined;
    if (floorContext?.id === input.id && floorContext.seed === input.seed && floorContext.policy === policy &&
        floorContext.current === current && floorContext.materials === materialLoot && floorContext.gathering === gathering && floorContext.rules === ruleKey) {
      const floor = f as DungeonFloor;
      if (floor.descriptor.depth !== i + 1 || i < input.floors.length - 1 && dungeonEncountersRemaining(floor) > 0) return fail('invalidFloor');
      if (policy !== LEGACY_ENCOUNTER_POLICY && i > 0 && floor.descriptor.biome === floors[i - 1].descriptor.biome) return fail('invalidBiomeProgression');
      floors.push(floor);
      continue;
    }
    const hasVault = hasOptionalVault(input.seed, i + 1, policy);
    const count = hasVault ? 4 : 3;
    const looted = f !== null && typeof f === 'object' && Object.hasOwn(f, 'loot');
    if (!hasShape(f, ['descriptor','position','completed','exploration', ...(looted ? ['loot'] : []), ...(gathering ? ['nodes'] : []), ...(rules?.explorationSites ? ['sites','scouted'] : [])]) || !hasShape(f.descriptor, f.descriptor && typeof f.descriptor === 'object' && 'size' in f.descriptor ? ['depth','seed','template','generator','size', ...('height' in f.descriptor ? ['height'] : []),'biome','mapHash','upstairs','downstairs','encounters'] : ['depth','seed','template','generator','biome','mapHash','upstairs','downstairs','encounters']) ||
      !safeCount(f.completed) || f.completed > count || !safeCount(f.position) ||
      f.descriptor.depth !== i + 1 || f.descriptor.template !== DUNGEON_TEMPLATE ||
      !(f.descriptor.generator === 'rooms-v1' && f.descriptor.size === undefined || (f.descriptor.generator === 'sector-graph-v1' || f.descriptor.generator === 'arena-v1') && f.descriptor.size === floorSize(i + 1) && (f.descriptor.height === undefined || f.descriptor.height === extraFloorHeight(i + 1))) || typeof f.descriptor.mapHash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(f.descriptor.mapHash) ||
      !safeCount(f.descriptor.upstairs) || !safeCount(f.descriptor.downstairs) || f.descriptor.upstairs >= f.descriptor.downstairs) return fail('invalidFloor');
    const cached = checkedDescriptors.get(f.descriptor as unknown as FloorDescriptor);
    if (cached?.seed !== input.seed && f.descriptor.seed !== dungeonSeed(input.seed, i + 1, 'floor')) return fail('invalidFloor');
    const width = Number(f.descriptor.size ?? 20);
    const area = width * Number(f.descriptor.height ?? width);
    if (f.position >= area || f.descriptor.downstairs >= area) return fail('invalidFloor');
    const biomeVersion = f.descriptor.biome;
    const biome = BIOMES.find(biome => biome.version === biomeVersion);
    if (!biome || policy === LEGACY_ENCOUNTER_POLICY && biome.id !== 'grassland' ||
      policy === DUNGEON_ENCOUNTER_POLICY && biome.id !== 'forest' && biome.id !== 'desert') return fail('invalidFloor');
    let descriptor: FloorDescriptor;
    if (cached?.seed === input.seed && cached.policy === policy && (cached.current || i + 1 !== input.depth)) {
      descriptor = f.descriptor as unknown as FloorDescriptor;
    } else {
      if (!isDenseArray(f.descriptor.encounters, count) || f.descriptor.encounters.length !== count) return fail('invalidSelection');
      const encounters: FloorDescriptor['encounters'][number][] = [];
      for (const [slot, plan] of f.descriptor.encounters.entries()) {
        if (!hasShape(plan, ['selection', 'battlefield'])) return fail('invalidSelection');
        const selection = readDungeonEncounterSelection(plan.selection, i + 1, slot, biome.id, policy);
        if (!selection) return fail('invalidSelection');
        if (plan.battlefield === null) {
          if (policy !== LEGACY_ENCOUNTER_POLICY) return fail('invalidSelection');
          encounters.push({selection,battlefield:null});
        } else {
          if (!readBattlefieldDescriptor(plan.battlefield)) return fail('invalidSelection');
          const seed = dungeonSeed(input.seed, i + 1, 'battle', slot), source=selection.encounter.source;
          if(plan.battlefield.encounterId!==selection.encounter.id || plan.battlefield.kind!==source.kind) return fail('invalidSelection');
          if(source.kind==='authored') {
            if(plan.battlefield.mapId!==source.mapId)return fail('invalidSelection');
          } else if(plan.battlefield.kind!=='generated' || plan.battlefield.layoutSeed!==layoutSeed(seed,selection.encounter.id) ||
            plan.battlefield.biome!==source.biome || plan.battlefield.generatorVersion!==source.generatorVersion ||
            plan.battlefield.profileVersion!==source.profileVersion ||
            plan.battlefield.mapId!==generatedBattlefieldMapId(selection.encounter.id, source.profileVersion)) return fail('invalidSelection');
          // Historical facts keep their saved hash. Resolve graph geometry when that floor
          // becomes current, including candidate travel before it can be saved/published.
          if(i+1===input.depth) {
            const key=admissionKey(seed,selection,plan.battlefield);
            if (!admittedEncounters.has(key)) {
              const resolved = resolveBattlefield(selection.encounter, seed, policy === LEGACY_ENCOUNTER_POLICY ? dungeonContent.catalog : encounterBattleCatalog(selection));
              if (!resolved.ok || !sameBattlefield(plan.battlefield, resolved.descriptor)) return fail('invalidSelection');
            }
            rememberAdmission(key);
          }
          encounters.push({ selection, battlefield: { ...plan.battlefield } });
        }
      }
      descriptor = { ...f.descriptor, encounters } as unknown as FloorDescriptor;
      if (i + 1 === input.depth) {
        const { encounters, ...geometry } = descriptor;
        if (canonical(geometry) !== canonical(floorGeometry(input.seed, input.depth, descriptor.biome, hasVault, undefined, descriptor.generator, geometry.height))) return fail('invalidFloor');
      }
      freezeDungeonParts(descriptor);
      rememberCanonicalEncoding(descriptor);
      checkedDescriptors.set(descriptor, { seed: input.seed, policy, current: i + 1 === input.depth });
    }
    if (policy !== LEGACY_ENCOUNTER_POLICY && i > 0 && descriptor.biome === floors[i - 1].descriptor.biome) return fail('invalidBiomeProgression');
    const map = floorMap(descriptor);
    const fixedPois = hasVault ? safeEncounterPois(descriptor.seed, descriptor.upstairs, map, count) : undefined;
    const exploration = readExploration(f.exploration, descriptor.seed, f.position, map, count, fixedPois);
    if (!exploration || (exploration.version === 'exploration-v2'
      ? exploration.cleared!.length !== f.completed
      : supportsOptionalVault(policy))) return fail('invalidExploration');
    if (exploration.version === 'exploration-v2' && i + 1 !== input.depth && exploration.active !== null) return fail('invalidExploration');
    let loot: DungeonLoot[] | undefined;
    if (looted) {
      if (!isDenseArray(f.loot, count) || exploration.version !== 'exploration-v2') return fail('invalidLoot');
      loot = [];
      for (const record of f.loot) {
        if (!hasShape(record, ['id','slot','rewardIndex','cell','itemId','quantity','remaining', ...(materialLoot ? ['materials'] : [])]) ||
            !safeCount(record.slot) || !exploration.cleared!.includes(record.slot) ||
            !safeCount(record.rewardIndex) || record.rewardIndex >= f.completed ||
            loot.some(previous => previous.slot === record.slot || previous.rewardIndex >= (record.rewardIndex as number)) ||
            !safeCount(record.cell) || !map.cells[record.cell] || record.cell !== poiCell(exploration.pois[record.slot], map.width) ||
            (record.remaining !== 0 && record.remaining !== 1)) return fail('invalidLoot');
        const expected = dungeonLootReward({ id: input.id, seed: input.seed, depth: i + 1, classGear: rules?.classGear }, record.rewardIndex, record.slot, record.cell,
          rules?.lootTiers ? descriptor.encounters[record.slot].selection.kind : undefined);
        if (record.id !== expected.id || record.itemId !== expected.itemId || record.quantity !== 1 || !Object.hasOwn(ownable, expected.itemId)) return fail('invalidLoot');
        if (!materialLoot) { loot.push({ ...expected, remaining: record.remaining }); continue; }
        const rolled = dungeonMaterialLoot({ seed: input.seed, depth: i + 1 }, descriptor, record.rewardIndex);
        if (!isDenseArray(record.materials, rolled.length) || record.materials.length !== rolled.length) return fail('invalidLoot');
        const materials: DungeonMaterialPile[] = [];
        for (let m = 0; m < rolled.length; m++) {
          const pile = record.materials[m];
          if (!hasShape(pile, ['materialId','quantity','remaining']) || pile.materialId !== rolled[m].materialId || pile.quantity !== rolled[m].quantity ||
              !safeCount(pile.remaining) || pile.remaining > rolled[m].quantity) return fail('invalidLoot');
          materials.push({ ...rolled[m], remaining: pile.remaining });
        }
        loot.push({ ...expected, remaining: record.remaining, materials });
      }
    }
    // Every material-enabled clear is a contact victory. Unique cleared slots
    // and strictly increasing in-range ordinals require exactly one row per
    // completion, including fully collected rows.
    if (materialLoot && (loot?.length ?? 0) !== f.completed) return fail('invalidLoot');
    const plannedSites = rules?.explorationSites ? freshSites(input.id, input.seed, descriptor).sites : [];
    let nodes: DungeonGatherNode[] | undefined;
    if (gathering) {
      const planned = dungeonGatherNodes(input.id, input.seed, descriptor, plannedSites);
      if (!isDenseArray(f.nodes, planned.length) || f.nodes.length !== planned.length) return fail('invalidNodes');
      nodes = [];
      for (let n = 0; n < planned.length; n++) {
        const node = f.nodes[n], expected = planned[n];
        if (!hasShape(node, ['id','cell','materials']) || node.id !== expected.id || node.cell !== expected.cell ||
            !isDenseArray(node.materials, expected.materials.length) || node.materials.length !== expected.materials.length) return fail('invalidNodes');
        const materials: DungeonMaterialPile[] = [];
        for (let m = 0; m < expected.materials.length; m++) {
          const pile = node.materials[m], want = expected.materials[m];
          if (!hasShape(pile, ['materialId','quantity','remaining']) || pile.materialId !== want.materialId || pile.quantity !== want.quantity ||
              !safeCount(pile.remaining) || pile.remaining > want.quantity) return fail('invalidNodes');
          materials.push({ ...want, remaining: pile.remaining });
        }
        nodes.push({ ...expected, materials });
      }
    }
    let sites: Pick<DungeonFloor, 'sites' | 'scouted'> | undefined;
    if (rules?.explorationSites) {
      const seed = input.seed, planned = plannedSites, rows = f.sites;
      if (typeof f.scouted !== 'boolean' || !isDenseArray(rows, planned.length) || rows.length !== planned.length || !planned.every((site, n) => {
        const row = rows[n];
        if (!hasShape(row, Object.keys(site)) || canonical({ ...row, status: site.status }) !== canonical(site)) return false;
        const entered = exploration.visited.includes(site.cell);
        if (site.kind === 'cache') return row.status === 'open' || row.status === 'taken' && entered;
        if (row.status === 'armed') return !entered;
        if (row.status === 'sprung' && entered) return true;
        // Otherwise only a Ranger beside the trap could have resolved it, with the fixed roll.
        if (!neighbors(site.cell, map.width, map.height).some(cell => exploration.visited.includes(cell))) return false;
        return row.status === (disarmRoll(seed, descriptor.depth, site) >= DISARM_ROLL ? 'disarmed' : 'sprung');
      })) return fail('invalidSites');
      sites = { scouted: f.scouted, sites: rows.map(row => ({ ...row as ExplorationSite })) };
    }
    const floor = { descriptor, position: f.position, completed: f.completed, exploration, ...(loot ? { loot } : {}), ...(nodes ? { nodes } : {}), ...sites } as DungeonFloor;
    if (i < input.floors.length - 1 && dungeonEncountersRemaining(floor) > 0) return fail('invalidFloor');
    if (items === dungeonContent.items) {
      freezeDungeonParts(floor);
      rememberCanonicalEncoding(floor);
      checkedFloors.set(floor, { id: input.id, seed: input.seed, policy, current, materials: materialLoot, gathering, rules: ruleKey });
    }
    floors.push(floor);
  }
  const lessons = rules?.lessons ? readLessons(input.lessons, clearedCompositions(floors)) : undefined;
  if (lessons === null) return fail('invalidLessons');
  const blessings = rules?.blessings ? readBlessings(input.blessings, guardiansBeaten(floors)) : undefined;
  if (blessings === null) return fail('invalidBlessings');
  const siteItems = new Map(floors.flatMap(floor => (floor.sites ?? []).flatMap(site => site.status === 'taken' ? [[site.id, site.itemId] as const] : [])));
  const craftIndex = (id: string) => {
    const prefix = input.id + ':craft:';
    const index = Number(id.slice(prefix.length));
    return id === prefix + index && Number.isSafeInteger(index) && index >= 0 && index < crafts.length ? index : null;
  };
  const owned = readItemOwnership(input.ownership, input.id, ownable, id => {
    if (craftIndex(id) !== null || siteItems.has(id) || gearRarity && isStashGear(input.id as string, id)) return true;
    const ground = new RegExp(`^${input.id}:floor:([1-9][0-9]*):reward:[0-3]:loot$`).exec(id);
    if (ground) {
      const record = floors[Number(ground[1]) - 1]?.loot?.find(loot => loot.id === id);
      return record?.remaining === 0;
    }
    const m = new RegExp(`^${input.id}:floor:([1-9][0-9]*):reward:([0-3]):option:[01]$`).exec(id);
    if (!m || !safeCount(Number(m[1]), 1) || Number(m[1]) > floors.length) return false;
    const floor = floors[Number(m[1]) - 1];
    return floor.completed > Number(m[2]) && !floor.loot?.some(loot => loot.rewardIndex === Number(m[2])) &&
      !(input.depth === Number(m[1]) && input.phase === 'reward' && floor.completed === Number(m[2]) + 1);
  }, gearRarity ? 'required' : 'absent');
  if (!owned.ok) return owned;
  const choices = new Set<string>();
  for (const equipment of owned.ownership.equipment) {
    // A legacy reward gave one item, so its two options cannot both be owned.
    const [reward, option] = equipment.instanceId.split(':option:');
    if (option !== undefined) {
      if (choices.has(reward)) return fail('invalidOwnership');
      choices.add(reward);
    }
    const index = craftIndex(equipment.instanceId);
    if (index !== null) {
      const result = craftResult(input.seed, crafts[index], index);
      if (result.itemId !== equipment.itemId || result.rarity !== equipment.rarity) return fail('invalidOwnership');
      continue;
    }
    // Found gear is Common. Stash gear is Rare or better.
    if (gearRarity && (isStashGear(input.id, equipment.instanceId) ? !isKeptGear(equipment) : equipment.rarity !== FOUND_GEAR_RARITY))
      return fail('invalidOwnership');
    // Legacy reward choices always use the original catalog, even in a class-gear run.
    if (rules?.classGear && equipment.instanceId.includes(':option:') && !Object.hasOwn(dungeonContent.items, equipment.itemId))
      return fail('invalidOwnership');
    const source = new RegExp(`^${input.id}:floor:([1-9][0-9]*):reward:[0-3]:loot$`).exec(equipment.instanceId);
    const ground = source && floors[Number(source[1]) - 1]?.loot?.find(loot => loot.id === equipment.instanceId);
    const found = ground?.itemId ?? siteItems.get(equipment.instanceId);
    if (found && found !== equipment.itemId) return fail('invalidOwnership');
  }
  const party: RunHero[] = [];
  for (let i = 0; i < 3; i++) {
    const h = input.party[i], heroId = HERO_IDS[i];
    const checked = projection ? projection.party[i] : readProgressHero(h, heroId, dungeonContent.catalog,
      wornMaxHp(heroId, owned.ownership, ownable));
    if (!checked) return fail('invalidParty');
    party.push(checked);
  }
  if (!['ready','battle','reward','defeat'].includes(input.phase as string)) return fail('invalidPhase');
  const state = { ...input, ...(stats ? { stats } : {}), ...(lessons ? { lessons } : {}), ...(blessings ? { blessings } : {}), encounterPolicy: policy, floors, party, ownership: owned.ownership } as unknown as DungeonState;
  const slot = dungeonSlot(state), alive = party.some(h => h.hp > 0);
  if ((state.phase === 'defeat') === alive || state.phase === 'battle' && slot === currentFloor(state).descriptor.encounters.length ||
    materialLoot && (state.phase === 'reward' || state.phase === 'battle' && !entered) ||
    state.phase === 'reward' && (slot < 1 || currentFloor(state).loot?.some(loot => loot.rewardIndex === slot - 1)) ||
    state.phase !== 'reward' && state.offer !== null) return fail('invalidPhase');
  const offer = state.phase === 'reward' ? readRewardOffer(state.offer, dungeonRewardBoundary(state), items) : null;
  if (offer && !offer.ok) return fail('invalidPhase');
  const exp = currentFloor(state).exploration;
  const active = exp.version === 'exploration-v2' ? exp.active : state.phase === 'battle' ? slot : state.phase === 'reward' ? slot - 1 : null;
  if (exp.version === 'exploration-v2' && ((state.phase === 'battle' || state.phase === 'reward') !== (active !== null))) return fail('invalidEncounterPosition');
  const entry = input.encounterEntry;
  if (entered) {
    const floor = currentFloor(state), map = floorMap(floor.descriptor);
    if (!hasShape(entry, ['origin','contact','slot']) || !safeCount(entry.origin) || !safeCount(entry.contact) || !safeCount(entry.slot) ||
        (state.phase !== 'battle' && state.phase !== 'reward') || exp.version !== 'exploration-v2' || entry.slot !== active ||
        floor.position !== entry.origin || !map.cells[entry.origin] || !map.cells[entry.contact] ||
        !neighbors(entry.origin, map.width, map.height).includes(entry.contact) ||
        entry.contact !== poiCell(exp.pois[entry.slot], map.width)) return fail('invalidEncounterPosition');
  }
  if ((state.phase === 'battle' || state.phase === 'reward') && (active === null || active === undefined ||
      (!entered && currentFloor(state).position !== poiCell(exp.pois[active], currentFloor(state).descriptor.size ?? 20)) || exp.version === 'exploration-v2' &&
      (state.phase === 'battle' ? exp.cleared!.includes(active) : !exp.cleared!.includes(active)))) return fail('invalidEncounterPosition');
  const admitted = entered ? { ...state, encounterEntry: { ...state.encounterEntry! } } : state;
  if (state.phase === 'battle') {
    // The snapshot is still untrusted. Resolve its catalog before reading any of its units.
    const battle = projection ? projection.battle(admitted) : buildDungeonBattle(state, false);
    const read = battle && readBattleState(state.activeBattle, battle.catalog);
    if (!battle || !read?.ok || !matchesDraughtStock(read.state.draughts, state.ownership, ownable) || !sameBattlefield(state.battlefield, battle.battlefield) ||
      read.state.seed !== battle.state.seed || read.state.mapId !== battle.state.mapId ||
      read.state.units.some(u => u.side === 'player' && u.hp > encounterHpLimit(u,party.find(h => h.heroId === u.defId)!.hp,battle.catalog,
        draughtHealing(read.state.draughts,u.defId)))) return fail('invalidBattle');
    return { ok: true, state: { ...admitted, activeBattle: read.state, battlefield: battle.battlefield } };
  }
  if (state.activeBattle !== null || state.battlefield !== null) return fail('invalidBattle');
  return { ok: true, state: { ...admitted, offer: offer?.offer ?? null } };
}
type DungeonAdvance = (state: DungeonState, patch: Partial<DungeonState>) => DungeonResult;
function advance(s: DungeonState, patch: Partial<DungeonState>): DungeonResult {
  if (s.revision === Number.MAX_SAFE_INTEGER) return fail('resourceLimit');
  return readDungeon({ ...s, ...patch, revision: s.revision + 1 });
}
type DungeonStairWorld = DungeonFloorView & Pick<DungeonState, 'seed' | 'encounterPolicy' | 'phase' | 'revision'> & Partial<Pick<DungeonState, 'id' | 'gathering' | 'explorationSites'>>;
type DungeonStairArrival =
  | { readonly ok: true; readonly patch: DungeonFloorView }
  | { readonly ok: false; readonly reason: 'invalidCommand' | 'staleBoundary' | 'lockedStairs' | 'remoteStairs' | 'resourceLimit' };

/** Plan arrival from an already validated world on the source stair. Does not admit, tick or save it. */
export function planDungeonStairArrival(s: DungeonStairWorld, direction: 'ascend' | 'descend', revision: number): DungeonStairArrival {
  if (direction !== 'ascend' && direction !== 'descend') return { ok: false, reason: 'invalidCommand' };
  if (revision !== s.revision) return { ok: false, reason: 'staleBoundary' };
  if (worldStairStatus(s, direction) !== 'available') return { ok: false, reason: 'lockedStairs' };
  const current = floorAtDepth(s);
  const leaving = direction === 'descend' ? current.descriptor.downstairs : current.descriptor.upstairs;
  if (current.position !== leaving) return { ok: false, reason: 'remoteStairs' };
  const depth = s.depth + (direction === 'descend' ? 1 : -1);
  if (!safeCount(depth, 1) || depth > MAX_DUNGEON_FLOORS) return { ok: false, reason: 'resourceLimit' };
  let floors = [...s.floors];
  floors[s.depth - 1] = { ...current, position: leaving };
  if (depth > floors.length) {
    const descriptor = floorDescriptor(s.seed, depth, undefined, s.encounterPolicy);
    const explore = supportsOptionalVault(s.encounterPolicy) ? freshSafeExploration : freshArrivalExploration;
    if ((s.gathering || s.explorationSites) && s.id === undefined) return { ok: false, reason: 'invalidCommand' };
    const hidden = s.explorationSites && freshSites(s.id!, s.seed, descriptor);
    const nodes = s.gathering ? { nodes: dungeonGatherNodes(s.id!, s.seed, descriptor, hidden?.sites) } : {};
    floors = [...floors, { descriptor, position: descriptor.upstairs, completed: 0, exploration: explore(descriptor.seed, descriptor.upstairs, floorMap(descriptor), descriptor.encounters.length), ...nodes,
      ...hidden }];
  }
  return { ok: true, patch: { depth, floors } };
}
/** Pure candidate travel. The application must persist/read back before publishing it. */
export function travelDungeon(s: DungeonState, direction: 'ascend' | 'descend', revision: number): DungeonResult {
  const plan = planDungeonStairArrival(s, direction, revision);
  return plan.ok ? advance(s, plan.patch) : plan;
}
export function startDungeonBattle(s: DungeonState, destination?: number): DungeonResult {
  if (s.phase !== 'ready') return fail('wrongPhase');
  if (s.materialLoot && destination === undefined) return fail('remoteEncounter');
  const f = currentFloor(s), map = floorMap(f.descriptor);
  // The no-destination path only resumes a legacy occupied-cell boundary. It
  // cannot recover an origin and must not manufacture an interrupted movement.
  const contact = destination ?? f.position;
  if (destination !== undefined && (!safeCount(destination) || !map.cells[destination] ||
      !neighbors(f.position, map.width, map.height).includes(destination))) return fail('blockedStep');
  const poi = dungeonContactAt(f, contact, map.width);
  if (!poi) return fail('remoteEncounter');
  const exploration = movableExploration(f.exploration, f.descriptor.seed, f.completed, s.phase);
  const floors = [...s.floors];
  floors[s.depth-1] = {...f, exploration:{...exploration,active:poi.encounterSlot}};
  const staged = {...s,floors, ...(destination !== undefined ? { encounterEntry: { origin: f.position, contact, slot: poi.encounterSlot } } : {})};
  const battle = dungeonBattle(staged);
  return battle ? advance(staged, { phase: 'battle', activeBattle: battle.state, battlefield: battle.battlefield }) : fail('invalidBattle');
}
export function preservesHealingLimits(previous: BattleState, next: BattleState): boolean {
  for (const [index, unit] of previous.units.entries()) {
    const before = unit.healGoblinRemaining;
    const after = next.units[index].healGoblinRemaining;
    if (before !== after && (before === undefined || after === undefined || after > before)) return false;
  }
  return true;
}

/** Only the session owning this active battle may call this accepted-state boundary. */
export function acceptDungeonBattle(s: DungeonState, battle: BattleState): DungeonBattleResult {
  if (s.phase !== 'battle' || !s.activeBattle) return fail('staleBoundary');
  const checked = readDungeon({ ...s, activeBattle: battle });
  if (!checked.ok) return checked;
  if (!preservesHealingLimits(s.activeBattle, checked.state.activeBattle!)) return fail('invalidBattle');
  if (battle.outcome === 'ongoing') {
    // In battle, revision is an independent safe counter. The complete snapshot
    // above is already admitted. Settlement below still validates its new phase.
    const { state } = checked;
    if (state.revision === Number.MAX_SAFE_INTEGER) return fail('resourceLimit');
    return { ok: true, state: { ...state, revision: state.revision + 1 } };
  }
  const ownership = settleDraughts(s.ownership, battle.draughts);
  if (!ownership) return fail('invalidBattle');
  const party = s.party.map(h => ({ ...h, hp: battle.units.find(u => u.side === 'player' && u.defId === h.heroId)?.hp ?? 0 }));
  const f = currentFloor(s), selected = activeDungeonSlot(s);
  if (battle.outcome === 'playerLoss') {
    return settleLostDungeonEncounter(s, party, ownership);
  }
  const awarded = party.map(h => awardHero(h, HERO_PROGRESSION.awards[f.descriptor.encounters[selected].selection.kind], dungeonContent.catalog));
  const recovery: HeroRecovery[] = [];
  const recovered = s.victoryRecovery ? awarded.map(hero => {
    const revived = hero.hp === 0;
    if (hero.hp === hero.maxHp || (revived && s.victoryRecovery !== DUNGEON_VICTORY_RECOVERY)) return hero;
    const hp = revived ? 1 : Math.ceil((hero.maxHp - hero.hp) / 4);
    recovery.push({ heroId: hero.heroId, hp, revived });
    return { ...hero, hp: hero.hp + hp };
  }) : awarded;
  const result = settleWonDungeonEncounter(s, battle, recovered, ownership);
  return result.ok && recovery.length ? { ...result, recovery } : result;
}

/** Shared world cleanup after an adjudicated defeat. */
export function settleLostDungeonEncounter(s: DungeonState, party: DungeonState['party'], ownership: ItemOwnership): DungeonResult {
  return settleLostDungeonEncounterWith(s, party, ownership, advance);
}
export function settleLostDungeonEncounterWith(s: DungeonState, party: DungeonState['party'], ownership: ItemOwnership, advance: DungeonAdvance): DungeonResult {
  const f = currentFloor(s);
  const floors = [...s.floors], exploration = movableExploration(f.exploration, f.descriptor.seed, f.completed, s.phase);
  floors[s.depth-1] = {...f,exploration:{...exploration,active:null}};
  const { encounterEntry: _, ...settled } = s;
  return advance(settled, { floors, party, ownership, phase: 'defeat', activeBattle: null, battlefield: null });
}

function completedDungeonFloor(floor: DungeonFloor, slot: number, mode: 'contact' | 'reward'): DungeonFloor {
  const exploration = movableExploration(floor.exploration, floor.descriptor.seed, floor.completed, 'battle');
  return { ...floor, completed: floor.completed + 1,
    exploration: { ...exploration, cleared: [...exploration.cleared!, slot].sort((a, b) => a - b), active: mode === 'reward' ? slot : null } };
}
/** Project world effects of an already adjudicated contact victory. The caller verifies the contact and outcome. */
export function planDungeonContactVictory(s: DungeonFloorView & Pick<DungeonState, 'id' | 'seed' | 'materialLoot' | 'lootTiers' | 'classGear'>,
  entry: Pick<DungeonEncounterEntry, 'contact' | 'slot'>): Pick<DungeonFloorView, 'floors'> {
  const floors = [...s.floors], floor = floorAtDepth(s);
  const completed = completedDungeonFloor(floor, entry.slot, 'contact');
  const item = dungeonLootReward(s, floor.completed, entry.slot, entry.contact,
    s.lootTiers && floor.descriptor.encounters[entry.slot].selection.kind);
  const loot = s.materialLoot ? { ...item, materials: dungeonMaterialLoot(s, floor.descriptor, floor.completed) } : item;
  floors[s.depth - 1] = { ...completed, loot: [...(floor.loot ?? []), loot] };
  return { floors };
}

/** Settle the shared world/loot after adjudication; callers own the battle result and party rules. */
export function settleWonDungeonEncounter(s: DungeonState, winner: BattleState, party: DungeonState['party'], ownership: ItemOwnership): DungeonResult {
  return settleWonDungeonEncounterWith(s, winner, party, ownership, advance);
}
export function settleWonDungeonEncounterWith(s: DungeonState, winner: BattleState, party: DungeonState['party'], ownership: ItemOwnership, advance: DungeonAdvance): DungeonResult {
  if (s.phase !== 'battle' || !s.activeBattle || winner.outcome !== 'playerWin' ||
      winner.seed !== s.activeBattle.seed || winner.mapId !== s.activeBattle.mapId) return fail('staleBoundary');
  const selected = activeDungeonSlot(s);
  const patch = { party, ownership, activeBattle: null, battlefield: null };
  if (s.encounterEntry) {
    const world = planDungeonContactVictory(s, { contact: s.encounterEntry.contact, slot: selected });
    const { encounterEntry: _, ...settled } = s;
    return advance(settled, { ...world, ...patch, phase: 'ready', offer: null });
  }
  const floors = [...s.floors];
  floors[s.depth - 1] = completedDungeonFloor(currentFloor(s), selected, 'reward');
  return advance(s, { floors, ...patch, phase: 'reward', offer: dungeonOffer({ ...s, floors }) });
}
export type DungeonItemCommand = ItemCommand | (ReturnType<typeof dungeonBoundary> & (
  { readonly type: 'discardEquipment'; readonly instanceId: string } |
  /** The caller has checked that the account stash holds this piece. */
  { readonly type: 'takeFromStash'; readonly gear: KeptGear } |
  { readonly type: 'declineReward'; readonly offerId: string } |
  { readonly type: 'learnLesson'; readonly lessonId: LessonId; readonly heroId: HeroId } |
  /** `payment` is a consumable's item ID or an unworn equipment instance ID. */
  { readonly type: 'takeBlessing'; readonly blessingId: BlessingId; readonly payment: string } |
  { readonly type: 'scoutFloor' } |
  { readonly type: 'disarmTrap'; readonly siteId: string }
));
export function dungeonItem(s: DungeonState, command: DungeonItemCommand): DungeonResult {
  return dungeonItemWith(s, command, advance);
}
export function dungeonItemWith(s: DungeonState, command: DungeonItemCommand, advance: DungeonAdvance): DungeonResult {
  const keys = ['type','runId','revision','itemRevision','encounterId','boundaryId'];
  if (!hasShape(command, keys) && !hasShape(command, [...keys,'instanceId']) && !hasShape(command, [...keys,'offerId','itemId']) && !hasShape(command, [...keys,'offerId']) && !hasShape(command, [...keys,'itemId','heroId']) && !hasShape(command, [...keys,'lessonId','heroId']) && !hasShape(command, [...keys,'blessingId','payment']) && !hasShape(command, [...keys,'siteId']) && !hasShape(command, [...keys,'gear']) && !hasShape(command, [...keys,'instanceId','heroId','slot'])) return fail('invalidCommand');
  const b = dungeonBoundary(s);
  if (Object.entries(b).some(([key, value]) => command[key as keyof typeof b] !== value)) return fail('staleBoundary');
  if (s.phase !== 'ready' && s.phase !== 'reward') return fail('wrongContext');
  if (command.type === 'learnLesson') {
    if (!hasShape(command, [...keys,'lessonId','heroId'])) return fail('invalidCommand');
    if (!s.lessons || s.phase !== 'ready' || !s.party.some(hero => hero.heroId === command.heroId && hero.hp > 0) ||
        !canLearnLesson(command.lessonId, command.heroId, s.lessons, clearedCompositions(s.floors))) return fail('unavailableLesson');
    return advance(s, { lessons: [...s.lessons, { id: command.lessonId, heroId: command.heroId }] });
  }
  if (command.type === 'takeBlessing') {
    if (!hasShape(command, [...keys,'blessingId','payment'])) return fail('invalidCommand');
    const blessing = availableBlessings(s).find(({ id }) => id === command.blessingId);
    if (!blessing) return fail('unavailableBlessing');
    // The stash keeps borrowed gear, so trading it away would cost nothing.
    if (s.gearRarity && s.ownership.equipment.some(({ instanceId }) => instanceId === command.payment && isStashGear(s.id, instanceId))) return fail('notOwned');
    const ownership = payWithItem(s.ownership, command.payment);
    if (!ownership) return fail('notOwned');
    const party = blessing.stat ? s.party : s.party.map(hero => ({ ...hero, hp: hero.maxHp }));
    return advance(pickupDungeonLoot({ ...s, ownership, party, blessings: [...s.blessings!, blessing.id] }), {});
  }
  if (command.type === 'scoutFloor') {
    const floor = currentFloor(s);
    if (!hasShape(command, keys)) return fail('invalidCommand');
    if (s.phase !== 'ready' || floor.scouted !== false) return fail('alreadyScouted');
    const floors = [...s.floors];
    floors[s.depth - 1] = { ...floor, scouted: true };
    return advance(s, { floors });
  }
  if (command.type === 'disarmTrap') {
    if (!hasShape(command, [...keys,'siteId'])) return fail('invalidCommand');
    const trap = trapsInReach(s).find(({ id }) => id === command.siteId);
    if (!trap || !canDisarmTraps(s)) return fail('unavailableTrap');
    return advance(resolveTrap(s, trap, disarmRoll(s.seed, s.depth, trap) >= DISARM_ROLL ? 'disarmed' : 'sprung'), {});
  }
  if (command.type === 'takeFromStash') {
    if (!hasShape(command, [...keys,'gear']) || !isKeptGear(command.gear)) return fail('invalidCommand');
    const { itemId, instanceId, rarity } = command.gear;
    if (!s.gearRarity || s.phase !== 'ready' || !isStashGear(s.id, instanceId)) return fail('wrongContext');
    const ownership = grantOwnedItem(s.ownership, classGearCatalog[itemId], instanceId, rarity);
    return ownership ? advance(s, { ownership }) : fail('capacity');
  }
  if (command.type === 'discardEquipment') {
    if (!hasShape(command, [...keys,'instanceId'])) return fail('invalidCommand');
    if (!s.ownership.equipment.some(item => item.instanceId === command.instanceId)) return fail('notOwned');
    const ownership = { ...s.ownership,
      equipment: s.ownership.equipment.filter(item => item.instanceId !== command.instanceId),
      assignments: s.ownership.assignments.filter(assignment => assignment.instanceId !== command.instanceId),
    };
    return advance(pickupDungeonLoot({ ...s, ownership, party: refitParty(s.party, s.ownership, ownership, classGearCatalog) }), {});
  }
  if (command.type === 'claimReward' || command.type === 'declineReward') {
    if (!hasShape(command, command.type === 'claimReward' ? [...keys,'offerId','itemId'] : [...keys,'offerId'])) return fail('invalidCommand');
    if (s.phase !== 'reward' || !s.offer || command.offerId !== s.offer.id) return fail('invalidOffer');
    let ownership = s.ownership;
    if (command.type === 'claimReward') {
      const ordinal = s.offer.options.findIndex(o => o.itemId === command.itemId);
      if (ordinal < 0) return fail('invalidItem');
      const def = dungeonContent.items[command.itemId];
      const granted = grantOwnedItem(ownership, def, `${s.offer.id}:option:${ordinal}`, foundRarity(s, def));
      if (!granted) return fail('capacity');
      ownership = granted;
    }
    const floors = [...s.floors], f = currentFloor(s);
    if (f.exploration.version === 'exploration-v2') floors[s.depth-1] = {...f,exploration:{...f.exploration,active:null}};
    const { encounterEntry: _, ...settled } = s;
    return advance(settled, { floors, ownership, phase: 'ready', offer: null });
  }
  const result = changePreparation(s.ownership, s.party, { ...command }, dungeonContent.catalog, classGearCatalog);
  return result.ok ? advance(pickupDungeonLoot({ ...s, ownership: result.ownership, party: result.party }), {}) : result;
}

export type ExplorationMode = 'standard' | 'tutorial';
export interface ExplorationCommand { readonly id: string; readonly depth: number; readonly revision: number; readonly destination: number }
type DungeonStepPatch = Pick<DungeonStepWorld, 'floors' | 'ownership' | 'stats'>;
type DungeonStepPlan =
  | { readonly ok: false; readonly reason: 'invalidCommand' | 'staleBoundary' | 'wrongPhase' | 'blockedStep' | 'guardianLocked' }
  | { readonly ok: true; readonly kind: 'contact'; readonly entry: DungeonEncounterEntry }
  | { readonly ok: true; readonly kind: 'walk'; readonly patch: DungeonStepPatch }
  | { readonly ok: true; readonly kind: 'stairs'; readonly direction: 'ascend' | 'descend'; readonly patch: DungeonStepPatch };

/** Query one step on an already validated world. No party, revision or battle is adopted here. */
export function planDungeonReadyStep(s: DungeonStepWorld, command: ExplorationCommand, mode: ExplorationMode = 'standard'): DungeonStepPlan {
  if (!hasShape(command, ['id','depth','revision','destination'])) return {ok:false,reason:'invalidCommand'};
  if (command.id !== s.id || command.depth !== s.depth || command.revision !== s.revision) return {ok:false,reason:'staleBoundary'};
  if (s.phase !== 'ready') return {ok:false,reason:'wrongPhase'};
  const f = floorAtDepth(s), map = floorMap(f.descriptor);
  if (!neighbors(f.position, map.width, map.height).includes(command.destination) || !map.cells[command.destination]) return {ok:false,reason:'blockedStep'};
  const contact = dungeonContactAt(f, command.destination, map.width);
  if (mode === 'tutorial' && contact?.encounterSlot === 2 && !clearedDungeonSlots(f).includes(0))
    return {ok:false,reason:'guardianLocked'};
  if (contact) return {ok:true,kind:'contact',entry:{origin:f.position,contact:command.destination,slot:contact.encounterSlot}};
  const floors = [...s.floors];
  floors[s.depth-1] = { ...f, position: command.destination, exploration: visit(f.exploration, command.destination, map) };
  let candidate: DungeonRoamingView & Pick<DungeonState,'stats'> = {
    floors, depth:s.depth, phase:s.phase, ownership:s.ownership, encounterPolicy:s.encounterPolicy,
    ...(s.gearRarity ? { gearRarity: s.gearRarity } : {}),
    ...(s.stats ? { stats: { ...s.stats, movesTaken: boundedStat(s.stats.movesTaken + 1) } } : {}) };
  candidate = pickupDungeonLoot(candidate);
  if (mode !== 'tutorial') candidate = moveDungeonEnemies(candidate, f.position);
  const patch = {floors:candidate.floors,ownership:candidate.ownership,...(candidate.stats ? {stats:candidate.stats} : {})};
  // Only accepted movement enters stairs; arrival, rendering and restore never travel.
  if (command.destination === f.descriptor.upstairs && worldStairStatus(candidate, 'ascend') === 'available')
    return {ok:true,kind:'stairs',direction:'ascend',patch};
  if (command.destination === f.descriptor.downstairs && worldStairStatus(candidate, 'descend') === 'available')
    return {ok:true,kind:'stairs',direction:'descend',patch};
  return {ok:true,kind:'walk',patch};
}

export function stepDungeon(s: DungeonState, command: ExplorationCommand, mode: ExplorationMode = 'standard'): DungeonResult {
  const planned = planDungeonReadyStep(s,command,mode);
  if (!planned.ok) return planned;
  if (planned.kind==='contact') return startDungeonBattle(s,planned.entry.contact);
  const candidate = { ...s, ...planned.patch };
  if (planned.kind==='stairs') return travelDungeon(candidate,planned.direction,s.revision);
  const trap = armedTrapAt(currentFloor(s), command.destination);
  return advance(trap ? resolveTrap(candidate, trap, 'sprung') : candidate,{});
}

/** Advance active enemies as part of a planned ordinary step. */
function moveDungeonEnemies<T extends DungeonRoamingView>(s: T, previousPlayer: number): T {
  const f = floorAtDepth(s), cleared = clearedDungeonSlots(f);
  if (dungeonEncountersRemaining(f) === 0) return s;
  const exploration = movableExploration(f.exploration, f.descriptor.seed, f.completed, s.phase);
  const map = applyBiome(floorMap(f.descriptor), BIOMES.find(biome => biome.version === f.descriptor.biome)!.id);
  const player = {id:'player' as const,kind:'player' as const,x:f.position % map.width,y:Math.floor(f.position / map.width)};
  // A cardinal approach commits the encounter to contact range. Otherwise a
  // same-speed wanderer/pursuer can step diagonally away on every approach.
  // Reserve held cells as well: inactive markers are ignored by stepMovement's
  // occupancy check (normally they represent cleared encounters).
  // Chasers can detect beyond the physical buffer. Pause pursuit during the
  // first accepted step on a fresh floor; the persisted cadence expires it.
  const firstSafeStep = supportsOptionalVault(s.encounterPolicy) && exploration.movement!.step === 0;
  const adjacent = neighbors(f.position, map.width, map.height);
  const held = exploration.pois.filter(p => !cleared.includes(p.encounterSlot) &&
    (adjacent.includes(poiCell(p, map.width)) ||
      firstSafeStep && DEFAULT_BEHAVIORS.some(behavior => behavior.id === p.id && behavior.kind !== 'passive')));
  // The overworld only steps its three roaming IDs. A live vault still
  // occupies its cell, while a cleared vault leaves the tile traversable.
  const stationary = exploration.pois.filter(p => cleared.includes(p.encounterSlot) || held.includes(p)).map(p => p.id);
  const moved = stepMovement({world:{map,placementVersion:'markers-v1',markers:[player,...exploration.pois]},behaviors:DEFAULT_BEHAVIORS,
    rng:exploration.movement!.rng,step:exploration.movement!.step}, stationary,
    [...held.map(p => poiCell(p, map.width)), ...(s.depth > 1 ? [f.descriptor.upstairs] : [])], previousPlayer);
  const pois = exploration.pois.map((p,i)=>({...p,x:moved.world.markers[i+1].x,y:moved.world.markers[i+1].y}));
  const floors = [...s.floors];
  floors[s.depth-1] = {...f,exploration:{...exploration,pois,movement:{rng:moved.rng,step:moved.step}}};
  return {...s,floors};
}
