import { HERO_PROGRESSION } from '../content/progression';
import { dungeonIdentity, previousDungeonIdentity } from '../content/dungeon';
import { previousItemCatalog } from '../content/items';
import { canonical, hashCanonical, hashJson } from './contentIdentity';
import { DUNGEON_GATHERING, DUNGEON_GEAR_RARITY, DUNGEON_MATERIAL_LOOT, DUNGEON_VICTORY_RECOVERY, SURVIVOR_VICTORY_RECOVERY, readDungeon, type DungeonResult, type DungeonState } from './dungeon';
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
/** Format 22 plus rated equipment instances (#892). */
export const GEAR_RARITY_SAVE_FORMAT = 23;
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
const materialLootIdentities = Object.fromEntries(Object.entries(recoveryIdentities)
  .map(([recovery, identity]) => [recovery, hashJson({ dungeon: identity, materialLoot: DUNGEON_MATERIAL_LOOT })])) as typeof recoveryIdentities;
const gatheringIdentities = Object.fromEntries(Object.entries(materialLootIdentities)
  .map(([recovery, identity]) => [recovery, hashJson({ dungeon: identity, gathering: DUNGEON_GATHERING })])) as typeof recoveryIdentities;
const gearRarityIdentities = Object.fromEntries(Object.entries(gatheringIdentities)
  .map(([recovery, identity]) => [recovery, hashJson({ dungeon: identity, gearRarity: DUNGEON_GEAR_RARITY })])) as typeof recoveryIdentities;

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
  const format = state.gearRarity ? GEAR_RARITY_SAVE_FORMAT
    : state.gathering ? GATHERING_SAVE_FORMAT
    : state.materialLoot ? MATERIAL_LOOT_SAVE_FORMAT
    : state.victoryRecovery ? VICTORY_RECOVERY_SAVE_FORMAT
    : groundLoot ? GROUND_LOOT_SAVE_FORMAT
    : state.encounterEntry ? ENCOUNTER_ENTRY_SAVE_FORMAT
    : state.stats ? (hasWallSight(state) ? WALL_SIGHT_STATS_SAVE_FORMAT : STATS_DUNGEON_SAVE_FORMAT)
    : hasWallSight(state) ? (draughts ? WALL_SIGHT_DRAUGHT_SAVE_FORMAT : WALL_SIGHT_DUNGEON_SAVE_FORMAT)
    : draughts ? DRAUGHT_DUNGEON_SAVE_FORMAT : DUNGEON_SAVE_FORMAT;
  // The reader guarantees materialLoot implies victoryRecovery.
  const identity = state.gearRarity ? gearRarityIdentities[state.victoryRecovery!]
    : state.gathering ? gatheringIdentities[state.victoryRecovery!]
    : state.materialLoot ? materialLootIdentities[state.victoryRecovery!]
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
    const previous = input.format === 9 && input.identity === PREVIOUS_IDENTITY;
    const encounterEntry = input.format === ENCOUNTER_ENTRY_SAVE_FORMAT && input.identity === ENCOUNTER_ENTRY_IDENTITY;
    const groundLoot = input.format === GROUND_LOOT_SAVE_FORMAT && input.identity === GROUND_LOOT_IDENTITY;
    const gearRarity = input.format === GEAR_RARITY_SAVE_FORMAT;
    const gathering = input.format === GATHERING_SAVE_FORMAT || gearRarity;
    const materialLoot = input.format === MATERIAL_LOOT_SAVE_FORMAT || gathering;
    const recovery = input.format === VICTORY_RECOVERY_SAVE_FORMAT || materialLoot
      ? Object.entries(gearRarity ? gearRarityIdentities : gathering ? gatheringIdentities : materialLoot ? materialLootIdentities : recoveryIdentities)
        .find(([, identity]) => identity === input.identity)?.[0]
      : undefined;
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
    if (input.kind !== 'tactics-guru:dungeon' || !(previous || current || encounterEntry || groundLoot || recovery)) return { ok: false, reason: 'incompatible' };
    const body = { kind: input.kind, format: input.format, identity: input.identity, payload: input.payload };
    if (input.digest !== hashJson(body)) return { ok: false, reason: 'digest' };
    const read = readDungeon(input.payload, previous ? previousItemCatalog : undefined);
    if (!read.ok) return read;
    // Older clients equate the party's cell with the encounter cell. New entry
    // semantics must never be passed off as one of those older formats.
    if (recovery !== read.state.victoryRecovery || materialLoot !== (read.state.materialLoot !== undefined) ||
        gathering !== (read.state.gathering !== undefined) || gearRarity !== (read.state.gearRarity !== undefined) ||
        !recovery && (groundLoot !== hasGroundLoot(read.state) || !groundLoot && encounterEntry !== (read.state.encounterEntry !== undefined)))
      return { ok: false, reason: 'incompatible' };
    if (encounterEntry || groundLoot || recovery) {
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
