import { bindManyshotCatalog, MANYSHOT, MANYSHOT_CANDIDATE } from './manyshot';
import { bindCleaveCatalog, CLEAVE, CLEAVE_CANDIDATE } from './cleave';
import { bindDrivingBashCatalog, DRIVING_BASH, DRIVING_BASH_CANDIDATE } from './drivingBash';
import { bindFalseLifeCatalog, FALSE_LIFE, FALSE_LIFE_CANDIDATE } from './falseLife';
import { withRankedMagePair } from './mageL4Scope';
import { bindMageShieldCatalog, MAGE_SHIELD, MAGE_SHIELD_CANDIDATE } from './mageShield';
import { dungeonContent } from '../content/dungeon';
import { draughtHealing, matchesDraughtStock } from './draughts';
import { encounterHpLimit } from './effects';
import { readBattleState } from './battle';
import { projectClassFeatHero, type ClassFeatHeroRow } from './classFeatHeroProjection';
import { projectQualifiedL10Roster } from './classFeatL10PlaytestProjection';
import type { ClassFeatLedger } from './classFeatProgression';
import { hashJson } from './contentIdentity';
import { activeDungeonSlot, currentFloor, initializeDungeonBattle, resolveDungeonEncounterGeometry, type DungeonState } from './dungeon';
import { bindFighterL4Catalog, LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import { projectOwnedCatalog } from './items';
import { POINT_BLANK_SHOT } from './pointBlankShot';
import { RAPID_SHOT_CANDIDATE } from './rapidShot';
import { bindRangerL4Catalog } from './rangerL4Scope';
import { bindScorchingRayCatalog, SCORCHING_RAY, SCORCHING_RAY_CANDIDATE } from './scorchingRay';
import { allowsPick, manyshotPins, bashPins, cleavePins, fighterL4Pins, magePairPins, mageRayPins, playerFeatPins, rangerL4Pins, rankedDungeonProductionFeats, readRankedDungeonProductionFeats, type Pins } from './rankedDungeonProductionFeats';
import { reduceProductionFeats } from './rankedProductionLedger';
import type { BattleState } from './types';

export const productionEncounterVersion = 'ranked-feat-encounter-v1';

export function productionRoster(entry: DungeonState, earned: readonly ClassFeatLedger[], pins: Pins = rankedDungeonProductionFeats) {
  const rows = entry.party.map(({ heroId, hp, xp }) => ({ heroId, hp, xp }));
  const roster = projectQualifiedL10Roster(earned, rows, dungeonContent.catalog);
  if (!roster) return null;
  const hasCleave = pins === cleavePins || pins === manyshotPins;
  const hasBash = pins === bashPins || hasCleave;
  for (const hero of roster) for (const pick of hero.selected) {
    if (!allowsPick(pins, pick.candidateId, pick.earnedTier)) return null;
    if (pick.candidateId === POINT_BLANK_SHOT.id) continue;
    if (pins === manyshotPins && pick.candidateId === MANYSHOT_CANDIDATE) continue;
    if (hasCleave && pick.candidateId === CLEAVE_CANDIDATE) continue;
    if (hasBash && pick.candidateId === DRIVING_BASH_CANDIDATE) continue;
    if ((pins === magePairPins || hasBash) && pick.candidateId === FALSE_LIFE_CANDIDATE) continue;
    if ((pins === mageRayPins || pins === magePairPins || hasBash) && pick.candidateId === SCORCHING_RAY_CANDIDATE) continue;
    if ((pins === playerFeatPins || pins === rangerL4Pins || pins === fighterL4Pins || pins === mageRayPins || pins === magePairPins || hasBash) &&
        pick.candidateId === MAGE_SHIELD_CANDIDATE) continue;
    if ((pins === rangerL4Pins || pins === fighterL4Pins || pins === mageRayPins || pins === magePairPins || hasBash) && pick.candidateId === RAPID_SHOT_CANDIDATE) continue;
    if ((pins === fighterL4Pins || pins === mageRayPins || pins === magePairPins || hasBash) && pick.kind === 'action' &&
        (pick.profile.kind === 'powerAttack' || pick.profile.kind === 'totalDefense')) continue;
    if (pick.kind !== 'action' ||
        !['secondWind','taunt','pinningShot','markTarget','frostSnare'].includes(pick.profile.kind)) return null;
  }
  return roster;
}

/** Internal projection from an already verified contact. Never adopt the legacy
 * battle, learned list or level. The caller owns replay provenance and limits. */
export function projectProductionEncounter(ruleset: unknown, entry: DungeonState, earned: readonly ClassFeatLedger[]) {
  const pins = readRankedDungeonProductionFeats(ruleset) ?? readRankedDungeonProductionFeats(ruleset, playerFeatPins)
    ?? readRankedDungeonProductionFeats(ruleset, rangerL4Pins) ?? readRankedDungeonProductionFeats(ruleset, fighterL4Pins)
    ?? readRankedDungeonProductionFeats(ruleset, mageRayPins) ?? readRankedDungeonProductionFeats(ruleset, magePairPins)
    ?? readRankedDungeonProductionFeats(ruleset, bashPins) ?? readRankedDungeonProductionFeats(ruleset, cleavePins)
    ?? readRankedDungeonProductionFeats(ruleset, manyshotPins);
  if (!pins || entry.phase !== 'battle' || entry.encounterPolicy !== pins.encounterPolicy ||
      entry.materialLoot || entry.gathering || entry.victoryRecovery || entry.gearRarity) return null;
  const rows = entry.party.map(({ heroId, hp, xp }) => ({ heroId, hp, xp }));
  const roster = productionRoster(entry, earned, pins);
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
  let fighterL4 = false, pointBlank = false, rapidShot = false, shield = false, ray = false, life = false, bash = false, cleave = false, manyshot = false;
  for (const hero of roster) for (const pick of hero.selected) {
    if (pick.candidateId === POINT_BLANK_SHOT.id) pointBlank = true;
    else if (pick.candidateId === CLEAVE_CANDIDATE) cleave = true;
    else if (pick.candidateId === MAGE_SHIELD_CANDIDATE) {
      // The binder and self-target UI require the canonical frozen profile.
      shield = true;
      abilities[MAGE_SHIELD.id] = MAGE_SHIELD;
    } else if (pick.candidateId === SCORCHING_RAY_CANDIDATE) {
      ray = true;
      abilities[SCORCHING_RAY.id] = SCORCHING_RAY;
    } else if (pick.candidateId === FALSE_LIFE_CANDIDATE) {
      life = true;
      abilities[FALSE_LIFE.id] = FALSE_LIFE;
    } else if (pick.candidateId === DRIVING_BASH_CANDIDATE) {
      bash = true;
      abilities[DRIVING_BASH.id] = DRIVING_BASH;
    } else if (pick.candidateId === MANYSHOT_CANDIDATE) {
      manyshot = true;
      abilities[MANYSHOT.id] = MANYSHOT;
    } else if (pick.kind === 'action') {
      if (pick.profile.kind === 'powerAttack' || pick.profile.kind === 'totalDefense') fighterL4 = true;
      if (pick.candidateId === RAPID_SHOT_CANDIDATE) rapidShot = true;
      abilities[pick.profile.id] = pick.profile;
    } else return null;
  }
  const identity = hashJson({ version: productionEncounterVersion, pins, run: entry.id, revision: entry.revision,
    depth: entry.depth, slot, seed, rows, ledgers, ownership: entry.ownership });
  const base = { ...projected, abilities: Object.freeze(abilities),
    maps: { ...projected.maps, [map.id]: map }, productionEncounter: identity };
  // Reuse only the selected combat capabilities. The run identity above is distinct
  // from every local preview, including one with identical selected actions.
  const selected = fighterL4 || pointBlank || rapidShot || shield || ray || life || bash || cleave || manyshot ? Object.freeze({ ...base,
    ...(ray !== life && { classFeatMageL4: Object.freeze({
      abilityId: ray ? SCORCHING_RAY.id : FALSE_LIFE.id, checkpointDigest: identity,
    }) }),
    ...(cleave && { classFeatCleave: CLEAVE }),
    ...(pointBlank && { classFeatPassive: POINT_BLANK_SHOT }),
    classFeatBattle: Object.freeze({ version: LOCAL_CLASS_FEAT_BATTLE_PREVIEW, mode: 'local-dungeon',
      runId: entry.id, revision: entry.revision }) }) : null;
  const scoped = selected && ray && life ? withRankedMagePair(selected) : selected;
  if (scoped && manyshot) bindManyshotCatalog(scoped);
  if (scoped && cleave) bindCleaveCatalog(scoped);
  if (scoped && bash) bindDrivingBashCatalog(scoped);
  if (scoped && fighterL4) bindFighterL4Catalog(scoped);
  if (scoped && (pointBlank || rapidShot)) bindRangerL4Catalog(scoped);
  if (scoped && life) bindFalseLifeCatalog(scoped);
  if (scoped && ray) bindScorchingRayCatalog(scoped);
  if (scoped && shield) bindMageShieldCatalog(scoped);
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
