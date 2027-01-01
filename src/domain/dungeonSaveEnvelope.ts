import { WORKSHOPS } from '../content/recipes';
import { rankedDungeonV5, rankedDungeonV6 } from './rankedDungeonVersions';
import { HERO_PROGRESSION } from '../content/progression';
import { dungeonIdentity, previousDungeonIdentity } from '../content/dungeon';
import { previousItemCatalog } from '../content/items';
import { canonical, hashCanonical, hashJson } from './contentIdentity';
import { DUNGEON_GATHERING, DUNGEON_GEAR_RARITY, DUNGEON_MATERIAL_LOOT, DUNGEON_VICTORY_RECOVERY, SURVIVOR_VICTORY_RECOVERY, localDungeonRules, readDungeon, type DungeonResult, type DungeonState } from './dungeon';
import { reveal, WALL_SIGHT_VERSION } from './exploration';
import { hasShape, isDenseArray } from './validation';
export const DUNGEON_SAVE_MAX_BYTES = 1024 * 1024;
const DUNGEON_SAVE_FORMAT = 10;
const DRAUGHT_DUNGEON_SAVE_FORMAT = 11;
const COUNTER_DUNGEON_SAVE_FORMAT = 12;
const STATS_DUNGEON_SAVE_FORMAT = 13;
const WALL_SIGHT_COUNTER_SAVE_FORMAT = 16;
export const WALL_SIGHT_STATS_SAVE_FORMAT = 17;
const WALL_SIGHT_DUNGEON_SAVE_FORMAT = 14;
const WALL_SIGHT_DRAUGHT_SAVE_FORMAT = 15;
const ENCOUNTER_ENTRY_SAVE_FORMAT = 18;
const GROUND_LOOT_SAVE_FORMAT = 19;
const VICTORY_RECOVERY_SAVE_FORMAT = 20;
/** Format 20 plus biome crafting materials on loot records (#890). */
export const MATERIAL_LOOT_SAVE_FORMAT = 21;
/** Format 21 plus gathering nodes on every floor (#890). */
export const GATHERING_SAVE_FORMAT = 22;
/** Format 20 plus rules that only local dungeons use, with or without materials and gear rarity. The identity names each rule in the payload. Format 23 is never admitted. */
export const LOCAL_RULES_SAVE_FORMAT = 24;
export const hasWallSight = (state: DungeonState) => state.floors.some(floor => floor.exploration.sightVersion !== undefined);
export const hasGroundLoot = (state: DungeonState) => state.floors.some(floor => floor.loot !== undefined);
const CURRENT_IDENTITY = hashJson({ dungeonIdentity, progression: HERO_PROGRESSION });
const PREVIOUS_IDENTITY = hashJson({ dungeonIdentity: previousDungeonIdentity, progression: HERO_PROGRESSION });
const FINAL_REWARD_IDENTITY = hashJson({ dungeonIdentity, progression: HERO_PROGRESSION, rewardsPerFloor: 3 });
const ENCOUNTER_ENTRY_IDENTITY = hashJson({ dungeonIdentity, progression: HERO_PROGRESSION, rewardsPerFloor: 3, encounterEntry: 'origin-contact-v1' });
const GROUND_LOOT_IDENTITY = hashJson({ dungeonIdentity, progression: HERO_PROGRESSION, rewardsPerFloor: 3,
  encounterEntry: 'origin-contact-v1', loot: 'one-seeded-item-in-completion-order-v1' });
const recoveryIdentities = {
  [SURVIVOR_VICTORY_RECOVERY]: hashJson({ dungeon: GROUND_LOOT_IDENTITY, victoryRecovery: SURVIVOR_VICTORY_RECOVERY }),
  [DUNGEON_VICTORY_RECOVERY]: hashJson({ dungeon: GROUND_LOOT_IDENTITY, victoryRecovery: DUNGEON_VICTORY_RECOVERY }),
};
const localRulesIdentity = (rules: object, s: DungeonState) => hashJson({ dungeon: recoveryIdentities[DUNGEON_VICTORY_RECOVERY], rules,
  ...(s.materialLoot && { materialLoot: DUNGEON_MATERIAL_LOOT }), ...(s.gathering && { gathering: DUNGEON_GATHERING }),
  ...(s.gearRarity && { gearRarity: DUNGEON_GEAR_RARITY }) });
/** Ranked v3 has crafting without victory recovery, so its material identities chain on ground loot directly. */
const NO_RECOVERY = 'none';
type CraftingRecovery = keyof typeof recoveryIdentities | typeof NO_RECOVERY;
const craftingBases: Record<CraftingRecovery, string> = { ...recoveryIdentities, [NO_RECOVERY]: GROUND_LOOT_IDENTITY };
const materialLootIdentities = Object.fromEntries(Object.entries(craftingBases)
  .map(([recovery, identity]) => [recovery, hashJson({ dungeon: identity, materialLoot: DUNGEON_MATERIAL_LOOT })])) as typeof craftingBases;
const gatheringIdentities = Object.fromEntries(Object.entries(materialLootIdentities)
  .map(([recovery, identity]) => [recovery, hashJson({ dungeon: identity, gathering: DUNGEON_GATHERING })])) as typeof craftingBases;
/** Canonical format-22 identity, also used to pin disposable successor fixtures. */
export const dungeonGatheringSaveIdentity = (recovery: DungeonState['victoryRecovery']) => gatheringIdentities[recovery ?? NO_RECOVERY];

/** Explicit world identity. The account itself never lives in this slot. */
export const PROFILE_STASH_FORMAT = 25;
const profileIdentity = hashJson({ base: dungeonGatheringSaveIdentity(undefined), ruleset: rankedDungeonV5,
  gearRarity: DUNGEON_GEAR_RARITY });

const workshopIdentity = hashJson({ base: dungeonGatheringSaveIdentity(undefined), ruleset: rankedDungeonV6,
  gearRarity: DUNGEON_GEAR_RARITY, workshops: WORKSHOPS });
export function requiresFinalRewardSupport(state: DungeonState): boolean {
  return (state.phase === 'reward' && state.floors[state.depth - 1].completed >= 3) ||
    state.ownership.equipment.some(({ instanceId }) => /:reward:[23]:option:[01]$/.test(instanceId));
}
/** No DOM dependency in the authoritative save reader. Lone surrogates count as replacement characters. */
export function utf8Bytes(text: string) {
  // oxlint-disable-next-line no-control-regex -- intentional ASCII fast-path check
  if (!/[^\x00-\x7f]/.test(text)) return text.length;
  let n = 0;
  for (const char of text) { const c = char.codePointAt(0)!; n += c < 128 ? 1 : c < 2048 ? 2 : c < 65536 ? 3 : 4; }
  return n;
}
export function encodeDungeonWithState(input: unknown): { ok: true; text: string; state: DungeonState } | { ok: false; reason: string } {
  const checked = readDungeon(input);
  if (!checked.ok) return checked;
  const { state } = checked;
  const draughts = state.activeBattle?.draughts;
  const groundLoot = hasGroundLoot(state);
  const rules = localDungeonRules(state);
  // F23 is not an admitted local slot format; never strip the rating into F22.
  if (state.gearRarity !== undefined && !rules && !state.profileStash) return { ok: false, reason: 'incompatible' };
  const format = state.profileStash ? PROFILE_STASH_FORMAT : rules ? LOCAL_RULES_SAVE_FORMAT
    : state.gathering ? GATHERING_SAVE_FORMAT
    : state.materialLoot ? MATERIAL_LOOT_SAVE_FORMAT
    : state.victoryRecovery ? VICTORY_RECOVERY_SAVE_FORMAT
    : groundLoot ? GROUND_LOOT_SAVE_FORMAT
    : state.encounterEntry ? ENCOUNTER_ENTRY_SAVE_FORMAT
    : state.stats ? (hasWallSight(state) ? WALL_SIGHT_STATS_SAVE_FORMAT : STATS_DUNGEON_SAVE_FORMAT)
    : hasWallSight(state) ? (draughts ? WALL_SIGHT_DRAUGHT_SAVE_FORMAT : WALL_SIGHT_DUNGEON_SAVE_FORMAT)
    : draughts ? DRAUGHT_DUNGEON_SAVE_FORMAT : DUNGEON_SAVE_FORMAT;
  const identity = state.profileStash === rankedDungeonV6.id ? workshopIdentity : state.profileStash ? profileIdentity : rules ? localRulesIdentity(rules, state)
    : state.gathering ? dungeonGatheringSaveIdentity(state.victoryRecovery)
    : state.materialLoot ? materialLootIdentities[state.victoryRecovery ?? NO_RECOVERY]
    : state.victoryRecovery ? recoveryIdentities[state.victoryRecovery]
    : groundLoot ? GROUND_LOOT_IDENTITY
    : state.encounterEntry ? ENCOUNTER_ENTRY_IDENTITY
    : requiresFinalRewardSupport(state) ? FINAL_REWARD_IDENTITY : CURRENT_IDENTITY;
  const body = { kind: 'tactics-guru:dungeon', format, identity, payload: state };
  // "digest" sorts before all body keys. Reuse the exact bytes that were hashed.
  const serialized = canonical(body);
  const text = '{"digest":' + JSON.stringify(hashCanonical(serialized)) + ',' + serialized.slice(1);
  return utf8Bytes(text) > DUNGEON_SAVE_MAX_BYTES ? { ok: false, reason: 'tooLarge' } : { ok: true, text, state };
}
export function encodeDungeon(input: unknown): { ok: true; text: string } | { ok: false; reason: string } {
  const result = encodeDungeonWithState(input);
  return result.ok ? {ok:true,text:result.text} : result;
}
/** Store just the changes needed to undo the legacy projection in a current client. */
export function encodeDungeonRollback(state: DungeonState): { ok: true; text: string; checkpoint: string } | { ok: false; reason: string } {
  const addedCells = state.floors.map(floor => floor.exploration.sightVersion === undefined ? null :
    reveal(floor.position, floor.descriptor.size ?? 20, floor.descriptor.height).filter(cell => !floor.exploration.revealed.includes(cell)));
  const floors = state.floors.map((floor, index) => {
    const added = addedCells[index];
    if (added === null) return floor;
    const { sightVersion, ...exploration } = floor.exploration;
    const revealed = [...exploration.revealed, ...added].sort((a, b) => a - b);
    return { ...floor, exploration: { ...exploration, revealed } };
  });
  const legacy = encodeDungeon({ ...state, floors });
  if (!legacy.ok) return legacy;
  const body = { backup: hashJson(legacy.text), addedCells };
  return { ...legacy, checkpoint: canonical({ ...body, digest: hashJson(body) }) };
}

export function restoreDungeonRollback(text: string, legacy: DungeonState, checkpoint: string): DungeonState | null {
  if (checkpoint.length > DUNGEON_SAVE_MAX_BYTES || hasWallSight(legacy)) return null;
  try {
    const value: unknown = JSON.parse(checkpoint);
    if (!hasShape(value, ['backup','addedCells','digest']) || !isDenseArray(value.addedCells, legacy.floors.length) ||
        value.addedCells.length !== legacy.floors.length || value.backup !== hashJson(text) ||
        value.digest !== hashJson({ backup: value.backup, addedCells: value.addedCells })) return null;
    const addedCells = value.addedCells;
    const floors = legacy.floors.map((floor, index) => {
      const added = addedCells[index];
      if (added === null) return floor;
      const visible = reveal(floor.position, floor.descriptor.size ?? 20, floor.descriptor.height);
      if (!isDenseArray(added, visible.length) || !added.every(cell =>
        typeof cell === 'number' && visible.includes(cell) && floor.exploration.revealed.includes(cell))) throw Error('Invalid rollback cells');
      return { ...floor, exploration: { ...floor.exploration, sightVersion: WALL_SIGHT_VERSION,
        revealed: floor.exploration.revealed.filter(cell => !added.includes(cell)) } };
    });
    const read = readDungeon({ ...legacy, floors });
    return read.ok && hasWallSight(read.state) ? read.state : null;
  } catch { return null; }
}

export function decodeDungeon(text: string): DungeonResult {
  if (typeof text !== 'string' || text.length > DUNGEON_SAVE_MAX_BYTES || utf8Bytes(text) > DUNGEON_SAVE_MAX_BYTES) return { ok: false, reason: 'tooLarge' };
  try {
    const input: unknown = JSON.parse(text);
    if (!hasShape(input, ['kind','format','identity','payload','digest'])) return { ok: false, reason: 'invalidEnvelope' };
    if (input.format === PROFILE_STASH_FORMAT) {
      const { digest, ...body } = input;
      const board = input.identity === workshopIdentity ? rankedDungeonV6 : rankedDungeonV5;
      if (input.kind !== 'tactics-guru:dungeon' || input.identity !== (board === rankedDungeonV6 ? workshopIdentity : profileIdentity)) return { ok: false, reason: 'incompatible' };
      if (digest !== hashJson(body)) return { ok: false, reason: 'digest' };
      const result = readDungeon(input.payload);
      return result.ok && result.state.profileStash === board.id &&
        (input.payload as DungeonState).stats?.version === 2 ? result : { ok: false, reason: 'invalidState' };
    }
    if (input.format === 23) return { ok: false, reason: 'incompatible' };
    if (input.format === LOCAL_RULES_SAVE_FORMAT) {
      const { digest, ...body } = input;
      // The rule versions come from the payload's own fields, so check them before trusting any value in it.
      const rules = input.payload !== null && typeof input.payload === 'object' ? localDungeonRules(input.payload as DungeonState) : null;
      if (input.kind !== 'tactics-guru:dungeon' || !rules || input.identity !== localRulesIdentity(rules, input.payload as DungeonState)) return { ok: false, reason: 'incompatible' };
      if (digest !== hashJson(body)) return { ok: false, reason: 'digest' };
      const read = readDungeon(input.payload);
      return read.ok && read.state.stats && (input.payload as { stats: { version: unknown } }).stats.version !== 2
        ? { ok: false, reason: 'invalidState' } : read;
    }
    const previous = input.format === 9 && input.identity === PREVIOUS_IDENTITY;
    const encounterEntry = input.format === ENCOUNTER_ENTRY_SAVE_FORMAT && input.identity === ENCOUNTER_ENTRY_IDENTITY;
    const groundLoot = input.format === GROUND_LOOT_SAVE_FORMAT && input.identity === GROUND_LOOT_IDENTITY;
    const gathering = input.format === GATHERING_SAVE_FORMAT;
    const materialLoot = input.format === MATERIAL_LOOT_SAVE_FORMAT || gathering;
    const recoveryKey = input.format === VICTORY_RECOVERY_SAVE_FORMAT || materialLoot
      ? Object.entries(gathering ? gatheringIdentities : materialLoot ? materialLootIdentities : recoveryIdentities)
        .find(([, identity]) => identity === input.identity)?.[0]
      : undefined;
    // Known recovery-or-crafting identity; `recovery` is the victory rule it carries, if any.
    const recoveryFamily = recoveryKey !== undefined;
    const recovery = recoveryKey === NO_RECOVERY ? undefined : recoveryKey;
    // Earlier #370 previews wrote 12/13 with wall-sight floors and no stats.
    // Accept those payloads for recovery. New wall-sight writes use 14/15.
    const payloadStats = typeof input.payload === 'object' && input.payload !== null && 'stats' in input.payload;
    const counter = input.format === WALL_SIGHT_COUNTER_SAVE_FORMAT || payloadStats && input.format === COUNTER_DUNGEON_SAVE_FORMAT;
    const timed = input.format === WALL_SIGHT_STATS_SAVE_FORMAT || payloadStats && input.format === STATS_DUNGEON_SAVE_FORMAT;
    const stats = counter || timed;
    const previewWallSight = !payloadStats && (input.format === 12 || input.format === 13);
    const wallSight = input.format === WALL_SIGHT_COUNTER_SAVE_FORMAT || input.format === WALL_SIGHT_STATS_SAVE_FORMAT || previewWallSight || input.format === WALL_SIGHT_DUNGEON_SAVE_FORMAT || input.format === WALL_SIGHT_DRAUGHT_SAVE_FORMAT;
    const finalReward = input.identity === FINAL_REWARD_IDENTITY;
    const current = (input.format === DUNGEON_SAVE_FORMAT || input.format === DRAUGHT_DUNGEON_SAVE_FORMAT || stats || wallSight) &&
      (input.identity === CURRENT_IDENTITY || finalReward);
    if (input.kind !== 'tactics-guru:dungeon' || !(previous || current || encounterEntry || groundLoot || recoveryFamily)) return { ok: false, reason: 'incompatible' };
    const body = { kind: input.kind, format: input.format, identity: input.identity, payload: input.payload };
    if (input.digest !== hashJson(body)) return { ok: false, reason: 'digest' };
    const read = readDungeon(input.payload, previous ? previousItemCatalog : undefined);
    if (!read.ok) return read;
    // Older clients equate the party's cell with the encounter cell. New entry
    // semantics must never be passed off as one of those older formats.
    if (localDungeonRules(read.state) || recovery !== read.state.victoryRecovery || materialLoot !== (read.state.materialLoot !== undefined) ||
        gathering !== (read.state.gathering !== undefined) || read.state.gearRarity !== undefined ||
        !recoveryFamily && (groundLoot !== hasGroundLoot(read.state) || !groundLoot && encounterEntry !== (read.state.encounterEntry !== undefined)))
      return { ok: false, reason: 'incompatible' };
    if (encounterEntry || groundLoot || recoveryFamily) {
      const version = (input.payload as { stats?: { version: unknown } }).stats?.version;
      if (read.state.stats && version !== 2) return { ok: false, reason: 'invalidState' };
      return read;
    }
    const needsFinalReward = requiresFinalRewardSupport(read.state);
    if (finalReward && !needsFinalReward ||
        previous && (needsFinalReward || read.state.offer?.version === 2 || read.state.activeBattle?.draughts)) return { ok: false, reason: 'incompatible' };
    if (stats !== (read.state.stats !== undefined)) return { ok: false, reason: 'invalidState' };
    const statsVersion = (input.payload as { stats?: { version: unknown } }).stats?.version;
    if (counter && statsVersion !== 1 || timed && statsVersion !== 2) return { ok: false, reason: 'invalidState' };
    if (wallSight !== hasWallSight(read.state)) return { ok: false, reason: 'incompatible' };
    const draughts = Boolean(read.state.activeBattle?.draughts);
    if ((input.format === DRAUGHT_DUNGEON_SAVE_FORMAT && !draughts) ||
        (!stats && wallSight && draughts !== (input.format === WALL_SIGHT_DRAUGHT_SAVE_FORMAT || input.format === 13))) return { ok: false, reason: 'invalidState' };
    return read;
  } catch { return { ok: false, reason: 'invalidJson' }; }
}
