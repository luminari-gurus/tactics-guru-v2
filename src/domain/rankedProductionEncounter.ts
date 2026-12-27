import { dungeonContent } from '../content/dungeon';
import { draughtHealing, matchesDraughtStock } from './draughts';
import { encounterHpLimit } from './effects';
import { readBattleState } from './battle';
import { projectClassFeatHero, type ClassFeatHeroRow } from './classFeatHeroProjection';
import { projectQualifiedL10Roster } from './classFeatL10PlaytestProjection';
import type { ClassFeatLedger } from './classFeatProgression';
import { hashJson } from './contentIdentity';
import { activeDungeonSlot, currentFloor, initializeDungeonBattle, resolveDungeonEncounterGeometry, type DungeonState } from './dungeon';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import { projectOwnedCatalog } from './items';
import { POINT_BLANK_SHOT } from './pointBlankShot';
import { bindRangerL4Catalog } from './rangerL4Scope';
import { readRankedDungeonProductionFeats } from './rankedDungeonProductionFeats';
import { reduceProductionFeats } from './rankedProductionLedger';
import type { BattleState } from './types';

export const productionEncounterVersion = 'ranked-feat-encounter-v1';

export function productionRoster(entry: DungeonState, earned: readonly ClassFeatLedger[]) {
  const rows = entry.party.map(({ heroId, hp, xp }) => ({ heroId, hp, xp }));
  const roster = projectQualifiedL10Roster(earned, rows, dungeonContent.catalog);
  if (!roster || roster.some(hero => hero.selected.some(pick =>
    pick.candidateId !== POINT_BLANK_SHOT.id && !(pick.kind === 'action' &&
      ['secondWind','taunt','pinningShot','markTarget','frostSnare'].includes(pick.profile.kind))))) return null;
  return roster;
}

/** Internal projection from an already verified contact. Never adopt the legacy
 * battle, learned list or level. The caller owns replay provenance and limits. */
export function projectProductionEncounter(ruleset: unknown, entry: DungeonState, earned: readonly ClassFeatLedger[]) {
  const pins = readRankedDungeonProductionFeats(ruleset);
  if (!pins || entry.phase !== 'battle' || entry.encounterPolicy !== pins.encounterPolicy ||
      entry.materialLoot || entry.gathering || entry.victoryRecovery || entry.gearRarity) return null;
  const rows = entry.party.map(({ heroId, hp, xp }) => ({ heroId, hp, xp }));
  const roster = productionRoster(entry, earned);
  if (!roster) return null;
  // Keep victory tied to the same choices even if a caller reuses its input buffers.
  const ledgers = earned.map(hero => ({ ...hero, picks: hero.picks.map(pick => ({ ...pick })) }));
  const slot = activeDungeonSlot(entry);
  const plan = currentFloor(entry).descriptor.encounters[slot];
  if (!plan) return null;
  const geometry = resolveDungeonEncounterGeometry({ ...entry, slot, plan, party: roster });
  if (!geometry) return null;
  const { map, baseline, seed, selection } = geometry;
  const projected = projectOwnedCatalog(entry.ownership, roster, baseline, dungeonContent.items);
  const abilities = { ...projected.abilities };
  let pointBlank = false;
  for (const hero of roster) for (const pick of hero.selected) {
    // Only the five ordinary control/healing actions and one scoped passive.
    // Refuse other selections until their combat scopes are supported.
    if (pick.candidateId === POINT_BLANK_SHOT.id) pointBlank = true;
    else if (pick.kind === 'action')
      abilities[pick.profile.id] = pick.profile;
    else return null;
  }
  const identity = hashJson({ version: productionEncounterVersion, pins, run: entry.id, revision: entry.revision,
    depth: entry.depth, slot, seed, rows, ledgers, ownership: entry.ownership });
  const base = { ...projected, abilities: Object.freeze(abilities),
    maps: { ...projected.maps, [map.id]: map }, productionEncounter: identity };
  // Reuse only the Ranger combat capability. The run identity above is distinct
  // from every local preview, including one with identical selected actions.
  const scoped = pointBlank ? Object.freeze({ ...base, classFeatPassive: POINT_BLANK_SHOT,
    classFeatBattle: Object.freeze({ version: LOCAL_CLASS_FEAT_BATTLE_PREVIEW, mode: 'local-dungeon',
      runId: entry.id, revision: entry.revision }) }) : null;
  if (scoped) bindRangerL4Catalog(scoped);
  const catalog = scoped ?? Object.freeze(base);
  const initial = initializeDungeonBattle(map.id, seed, catalog, roster, entry.ownership, true);
  if (!initial) return null;

  // Rebuild the catalog on reload and check the already replayed snapshot.
  // This is not a save reader or proof that a submitted state was reached.
  function resume(snapshot: unknown) {
    const read = readBattleState(snapshot, catalog);
    return read.ok && read.state.seed === seed && read.state.mapId === map.id &&
      matchesDraughtStock(read.state.draughts, entry.ownership, dungeonContent.items) &&
      read.state.units.every(u => u.side !== 'player' || u.hp <= encounterHpLimit(u,
        entry.party.find(hero => hero.heroId === u.defId)!.hp, catalog, draughtHealing(read.state.draughts, u.defId)))
      ? read.state : null;
  }
  const victory = (result: BattleState) => {
    const won = resume(result);
    if (won?.outcome !== 'playerWin') return null;
    const hp = roster.map(hero => won.units.find(u => u.side === 'player' && u.defId === hero.heroId)?.hp ?? 0);
    const survivors = roster.filter((_, i) => hp[i] > 0).map(hero => hero.heroId);
    const party = reduceProductionFeats(ledgers, { type: 'victory', kind: selection.kind, survivors });
    if (!party) return null;
    const after: ClassFeatHeroRow[] = [];
    for (const [i, { heroId, xp }] of party.entries()) {
      const hero = projectClassFeatHero({ heroId, xp, hp: hp[i] }, heroId, dungeonContent.catalog);
      if (!hero) return null;
      after.push({ heroId, xp, hp: hero.level > roster[i].level ? hero.maxHp : hero.hp });
    }
    const heroes = projectQualifiedL10Roster(party, after, dungeonContent.catalog);
    return heroes && { party, heroes };
  };
  return { initial, catalog, roster, resume, victory, battlefield: geometry.battlefield, selection };
}
