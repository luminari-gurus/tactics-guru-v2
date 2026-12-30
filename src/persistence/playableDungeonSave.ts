import { playerFeatPins } from '../domain/rankedDungeonProductionFeats';
import type { DungeonResult, DungeonState } from '../domain/dungeon';
import { decodeDungeon as decodeLegacy, encodeDungeonWithState as encodeLegacy } from '../domain/dungeonSaveEnvelope';
import { decodeProductionWorld, encodeProductionWorld, productionLedgers } from '../domain/rankedProductionSave';

// Keep each format's strict decoder independent. Neither codec grants ranked ownership.
export function decodeDungeon(text: string): DungeonResult {
  const legacy = decodeLegacy(text);
  if (legacy.ok) return legacy;
  const projected = decodeProductionWorld(text, playerFeatPins);
  return projected ? { ok: true, state: projected.state } : legacy;
}

export function encodeDungeonWithState(state: DungeonState) {
  const party = productionLedgers(state);
  if (!party) return encodeLegacy(state);
  const text = encodeProductionWorld(state, party, playerFeatPins);
  return text ? { ok: true, text, state } as const : { ok: false, reason: 'invalidProjectedWorld' } as const;
}
