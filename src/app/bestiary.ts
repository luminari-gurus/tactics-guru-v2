import { HERO_IDS } from '../content/constants';
import { standaloneBattleCatalog } from '../content/standaloneCatalog';
import type { SpawnRecord } from '../content/types';
import { bestiaryCompositions, LEGACY_ENCOUNTER_POLICY, practiceArena, type EncounterSelection } from '../domain/dungeonEncounters';
import { canonical } from '../domain/contentIdentity';
import { initializeDungeonBattle } from '../domain/dungeon';
import { emptyItemOwnership } from '../domain/items';

const key = (id: string) => `tactics-guru:bestiary:v1:${id}`;
const opponents = (roster: readonly SpawnRecord[]) => roster.filter(s => s.side === 'enemies').map(s => s.unitId);
const signature = (roster: readonly SpawnRecord[]) => opponents(roster).join(',');

/** Independent markers cannot clobber a different tab's discoveries. No save data is copied. */
export function rememberOpponent(selection: EncounterSelection) {
  const seen = signature(selection.encounter.roster);
  const match = bestiaryCompositions.find(c => selection.policy === LEGACY_ENCOUNTER_POLICY
    ? canonical(c.roster) === canonical(selection.encounter.roster)
    : c.id === selection.compositionId);
  if (!match || signature(match.roster) !== seen) return;
  try { localStorage.setItem(key(match.id), seen); } catch { /* Discovery must never block play. */ }
}

export function discoveredOpponents() {
  try {
    return bestiaryCompositions.filter(c => localStorage.getItem(key(c.id)) === signature(c.roster))
      .map(c => ({ id: c.id, enemies: opponents(c.roster) }));
  } catch { return null; }
}

/** Recheck on entry and reload. A discovery is not a saved game or a score. */
export function practiceBattle(id: string) {
  if (!discoveredOpponents()?.some(entry => entry.id === id)) return null;
  const arena = practiceArena(id);
  if (!arena) return null;
  const catalog = standaloneBattleCatalog(arena.catalog);
  const party = HERO_IDS.map(heroId => ({ heroId, hp: catalog.heroes[heroId].stats.maxHp }));
  const initial = initializeDungeonBattle(arena.mapId, 1, catalog, party, emptyItemOwnership(), true);
  return initial && { ...arena, practice: { id, initial } };
}
