import { canonical, hashCanonical, hashJson } from '../../src/domain/contentIdentity';
import { DUNGEON_GEAR_RARITY, readDungeon, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { DUNGEON_SAVE_MAX_BYTES, dungeonGatheringSaveIdentity, utf8Bytes } from '../../src/domain/dungeonSaveEnvelope';
import { hasShape } from '../../src/domain/validation';

export const GEAR_RARITY_SAVE_FORMAT = 23;
const KIND = 'tactics-guru:dungeon';

function identity(state: DungeonState) {
  return state.gearRarity === DUNGEON_GEAR_RARITY && state.victoryRecovery
    ? hashJson({ dungeon: dungeonGatheringSaveIdentity(state.victoryRecovery), gearRarity: DUNGEON_GEAR_RARITY })
    : null;
}
function serialize(state: DungeonState, pin: string) {
  const body = canonical({ kind: KIND, format: GEAR_RARITY_SAVE_FORMAT, identity: pin, payload: state });
  return '{"digest":' + JSON.stringify(hashCanonical(body)) + ',' + body.slice(1);
}

/** Disposable F23 proof only. The shipping codec has no import or authority here. */
export function encodeDungeonGearRarityTestOnly(input: unknown): { ok: true; text: string } | { ok: false; reason: string } {
  const checked = readDungeon(input);
  if (!checked.ok) return checked;
  const pin = identity(checked.state);
  if (!pin) return { ok: false, reason: 'incompatible' };
  const text = serialize(checked.state, pin);
  return utf8Bytes(text) > DUNGEON_SAVE_MAX_BYTES ? { ok: false, reason: 'tooLarge' } : { ok: true, text };
}

export function decodeDungeonGearRarityTestOnly(text: string): DungeonResult {
  if (typeof text !== 'string' || text.length > DUNGEON_SAVE_MAX_BYTES || utf8Bytes(text) > DUNGEON_SAVE_MAX_BYTES)
    return { ok: false, reason: 'tooLarge' };
  try {
    const input: unknown = JSON.parse(text);
    if (!hasShape(input, ['kind', 'format', 'identity', 'payload', 'digest'])) return { ok: false, reason: 'invalidEnvelope' };
    if (input.kind !== KIND || input.format !== GEAR_RARITY_SAVE_FORMAT) return { ok: false, reason: 'incompatible' };
    const { digest, ...body } = input;
    if (digest !== hashJson(body)) return { ok: false, reason: 'digest' };
    const checked = readDungeon(input.payload);
    if (!checked.ok) return checked;
    const pin = identity(checked.state);
    if (!pin || pin !== input.identity) return { ok: false, reason: 'incompatible' };
    return serialize(checked.state, pin) === text ? checked : { ok: false, reason: 'invalidEnvelope' };
  } catch { return { ok: false, reason: 'invalidJson' }; }
}
