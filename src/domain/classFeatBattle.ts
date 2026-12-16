import { L10_PLAYTEST_BATTLE_SCOPE } from './classFeatL10PlaytestScope';
import type { projectClassFeatL10PlaytestRoster } from './classFeatL10PlaytestProjection';
import { DIMENSION_DOOR, DIMENSION_DOOR_CANDIDATE, bindSyntheticDimensionDoorCatalog } from './dimensionDoor';
import { CONE_OF_COLD, CONE_OF_COLD_CANDIDATE, bindSyntheticConeOfColdCatalog } from './coneOfCold';
import { FAR_SHOT_CANDIDATE, FAR_SHOT_HIGH_SHOT, bindSyntheticFarShotCatalog } from './farShot';
import { CURE_LIGHT_WOUNDS, CURE_LIGHT_WOUNDS_CANDIDATE, bindSyntheticCureLightWoundsCatalog } from './cureLightWounds';
import { bindSpringAttackCatalog, SPRING_ATTACK_CANDIDATE } from './springAttackScope';
import { bindImprovedCriticalCatalog, IMPROVED_CRITICAL } from './improvedCritical';
import { HASTE, HASTE_CANDIDATE, bindHasteCatalog } from './haste';
import { SOLID_FOG, SOLID_FOG_CANDIDATE, bindSyntheticSolidFogCatalog } from './solidFog';
import { ICE_STORM, ICE_STORM_CANDIDATE, bindSyntheticIceStormCatalog } from './iceStorm';
import { FIREBALL, FIREBALL_CANDIDATE, bindFireballCatalog } from './fireball';
import { SPIKE_GROWTH, SPIKE_GROWTH_CANDIDATE, bindSpikeGrowthCatalog } from './spikeGrowth';
import { BARKSKIN, BARKSKIN_CANDIDATE, bindBarkskinCatalog } from './barkskin';
import { attackAbilities } from '../content/abilities';
import { HERO_IDS } from '../content/constants';
import type { ItemCatalog, ItemOwnership } from '../content/itemTypes';
import type { Ability, AbilityId, ContentCatalog, HeroId } from '../content/types';
import type { ClassFeatChoiceAuthority, ClassFeatChoiceSnapshot } from './classFeatChoice';
import { hashJson } from './contentIdentity';
import { bindCleaveCatalog, CLEAVE, CLEAVE_CANDIDATE } from './cleave';
import { bindDrivingBashCatalog, DRIVING_BASH, DRIVING_BASH_CANDIDATE } from './drivingBash';
import { bindEntangleCatalog, ENTANGLE, ENTANGLE_CANDIDATE } from './entangle';
import { projectClassFeatHero, type ClassFeatHeroRow } from './classFeatHeroProjection';
import { CLASS_FEAT_PROGRESSION_VERSION, nextClassFeatOffer } from './classFeatProgression';
import { decodeClassFeatSave, type ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { bindFalseLifeCatalog, FALSE_LIFE, FALSE_LIFE_CANDIDATE } from './falseLife';
import { bindFighterL4Catalog, LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import { bindMageShieldCatalog, MAGE_SHIELD, MAGE_SHIELD_CANDIDATE, SYNTHETIC_MAGE_SHIELD } from './mageShield';
import { bindManyshotCatalog, MANYSHOT, MANYSHOT_CANDIDATE } from './manyshot';
import { projectOwnedCatalog } from './items';
import { projectProgression, type ProgressHero } from './progression';
import { POWER_ATTACK } from './powerAttack';
import { POINT_BLANK_SHOT, supportsPointBlankShot } from './pointBlankShot';
import { bindRangerL4Catalog } from './rangerL4Scope';
import { TOTAL_DEFENSE } from './totalDefense';
import { RAPID_SHOT, RAPID_SHOT_CANDIDATE } from './rapidShot';
import { bindScorchingRayCatalog, SCORCHING_RAY, SCORCHING_RAY_CANDIDATE } from './scorchingRay';
import { bindTrippingStrikeCatalog, TRIPPING_STRIKE, TRIPPING_STRIKE_CANDIDATE } from './trippingStrike';
import { isDenseArray } from './validation';
import { bindWeaponSpecializationCatalog, WEAPON_SPECIALIZATION } from './weaponSpecialization';

type LocalScope = Pick<ClassFeatSaveContext, 'mode' | 'policy' | 'runId' | 'revision'>;
type BattleAdmission = LocalScope & { readonly checkpoint: string };
type BattleSource = ClassFeatChoiceSnapshot & { readonly party: readonly ClassFeatHeroRow[] };
type SyntheticFeat = 'frost-snare' | 'shield' | 'ice-storm' | 'solid-fog' | 'improved-critical' | 'spring-attack' | 'cure-light-wounds' | 'far-shot' | 'cone-of-cold' | 'dimension-door';
type BattleLoadout = { readonly ownership: ItemOwnership; readonly items: ItemCatalog };
const FROST_SNARE_CANDIDATE = 'class-feat:mage:frost-snare';
const FIGHTER_L2 = [
  ['class-feat:fighter:second-wind', attackAbilities['ability:second_wind']],
  ['class-feat:fighter:taunt', attackAbilities['ability:taunt']],
] as const;
// The narrow local pair is backed by two exact engine profiles, not entries
// from the design catalog or authored content supplied by a caller.
const FIGHTER_L4 = [
  ['class-feat:fighter:power-attack', POWER_ATTACK],
  ['class-feat:fighter:total-defense', TOTAL_DEFENSE],
] as const satisfies readonly [readonly [string, Ability], readonly [string, Ability]];
const RANGER_L2 = [
  ['class-feat:ranger:mark-target', attackAbilities['ability:mark_target']],
  ['class-feat:ranger:pinning-shot', attackAbilities['ability:pinning_shot']],
] as const;
const INITIAL = {
  fighter: ['ability:basic_attack', 'ability:guarded_strike'],
  ranger: ['ability:basic_attack', 'ability:high_shot'],
  mage: ['ability:basic_attack', 'ability:magic_missile'],
} as const satisfies Readonly<Record<HeroId, readonly AbilityId[]>>;

function sameScope(admitted: LocalScope | null, current: ClassFeatSaveContext): boolean {
  return admitted !== null && admitted.policy === CLASS_FEAT_PROGRESSION_VERSION && admitted.policy === current.policy &&
    (admitted.mode === 'local-dungeon' || admitted.mode === 'short-run') && admitted.mode === current.mode &&
    admitted.runId === current.runId && admitted.revision === current.revision;
}

function rangerL2Available(base: ContentCatalog): boolean {
  return RANGER_L2.every(([, expected]) => {
    const ability = Object.hasOwn(base.abilities, expected.id) && base.abilities[expected.id];
    if (!ability || ability.id !== expected.id || ability.owners.length !== 1 || ability.owners[0] !== 'ranger' ||
        ability.requiredLevel !== expected.requiredLevel ||
        ability.rangeMin !== expected.rangeMin || ability.rangeMax !== expected.rangeMax) return false;
    return ability.kind === 'markTarget' && expected.kind === 'markTarget'
      ? ability.target === expected.target && ability.duration === expected.duration && ability.accuracyBonus === expected.accuracyBonus
      : ability.kind === 'pinningShot' && expected.kind === 'pinningShot' &&
        ability.target === expected.target && ability.duration === expected.duration;
  });
}

// The pair is two concrete mechanics, not merely the existence of two labels.
const RANGER_L4 = {
  [POINT_BLANK_SHOT.id]: POINT_BLANK_SHOT,
  [RAPID_SHOT_CANDIDATE]: RAPID_SHOT,
} as const satisfies Record<typeof POINT_BLANK_SHOT.id | typeof RAPID_SHOT_CANDIDATE, object>;

function isRangerL4(candidateId: string): candidateId is keyof typeof RANGER_L4 {
  return Object.hasOwn(RANGER_L4,candidateId);
}
function rangerL4Available(mode: LocalScope['mode'], base: ContentCatalog): boolean {
  return mode === 'local-dungeon' && !Object.hasOwn(base,'classFeatBattle') && !Object.hasOwn(base,'classFeatPassive') &&
    !Object.hasOwn(base.abilities,RAPID_SHOT.id) && supportsPointBlankShot(base.abilities[POINT_BLANK_SHOT.abilityId]) &&
    rangerL2Available(base);
}
const RANGER_L6 = {
  [MANYSHOT_CANDIDATE]: MANYSHOT,
  [ENTANGLE_CANDIDATE]: ENTANGLE,
} as const;

function isRangerL6(candidateId: string): candidateId is keyof typeof RANGER_L6 {
  return Object.hasOwn(RANGER_L6,candidateId);
}
function rangerL6Available(mode: LocalScope['mode'], base: ContentCatalog): boolean {
  return rangerL4Available(mode,base) && hasStarterActions(base,'ranger') &&
    !Object.hasOwn(base,'classFeatCleave') &&
    Object.values(RANGER_L6).every(profile=>!Object.hasOwn(base.abilities,profile.id));
}
const RANGER_L8 = {
  [BARKSKIN_CANDIDATE]: BARKSKIN,
  [SPIKE_GROWTH_CANDIDATE]: SPIKE_GROWTH,
} as const;

function isRangerL8(candidateId: string): candidateId is keyof typeof RANGER_L8 {
  return Object.hasOwn(RANGER_L8,candidateId);
}
function rangerL8Available(mode: LocalScope['mode'], base: ContentCatalog): boolean {
  return rangerL6Available(mode,base) && !Object.hasOwn(base,'classFeatBarkskin') &&
    !Object.hasOwn(base,'classFeatSpikeGrowth') &&
    Object.values(RANGER_L8).every(profile=>!Object.hasOwn(base.abilities,profile.id));
}
function rangerEarnedPairAvailable(mode: LocalScope['mode'], base: ContentCatalog, tier: number): boolean {
  return tier === 4 ? rangerL4Available(mode,base) : tier === 6 ? rangerL6Available(mode,base) :
    tier === 8 ? rangerL8Available(mode,base) : tier === 2;
}
const MAGE_L4 = {
  [SCORCHING_RAY_CANDIDATE]: SCORCHING_RAY,
  [FALSE_LIFE_CANDIDATE]: FALSE_LIFE,
} as const;

function isMageL4(candidateId: string): candidateId is keyof typeof MAGE_L4 {
  return Object.hasOwn(MAGE_L4,candidateId);
}

function mageL4Available(mode: LocalScope['mode'], base: ContentCatalog): boolean {
  return mageL2Available(mode,base) && !Object.hasOwn(base,'classFeatCleave') &&
    !Object.hasOwn(base,'classFeatWeaponSpecialization') && !Object.hasOwn(base,'classFeatMageL4') &&
    Object.values(MAGE_L4).every(profile=>!Object.hasOwn(base.abilities,profile.id));
}

const MAGE_L6 = {
  [FIREBALL_CANDIDATE]: FIREBALL,
  [HASTE_CANDIDATE]: HASTE,
} as const;

function isMageL6(candidateId: string): candidateId is keyof typeof MAGE_L6 {
  return Object.hasOwn(MAGE_L6,candidateId);
}

function mageL6Available(mode:LocalScope['mode'],base:ContentCatalog):boolean {
  // Haste's optional second strike must be the real adjacent basic weapon.
  const basic=base.abilities['ability:basic_attack'];
  return mageL4Available(mode,base) && !Object.hasOwn(base,'classFeatFireball') && !Object.hasOwn(base,'classFeatHaste') &&
    Object.values(MAGE_L6).every(profile=>!Object.hasOwn(base.abilities,profile.id)) &&
    HERO_IDS.every(hero=>hasStarterActions(base,hero)) &&
    basic.kind==='attack' && basic.rangeMin===1 && basic.rangeMax===1;
}

const MAGE_L8 = {
  [ICE_STORM_CANDIDATE]: ICE_STORM,
  [SOLID_FOG_CANDIDATE]: SOLID_FOG,
} as const;
function isMageL8(candidateId:string):candidateId is keyof typeof MAGE_L8 {
  return Object.hasOwn(MAGE_L8,candidateId);
}
// The granted import.meta.env.DEV Party mount is the only caller that opts
// into L8 choice/inspection. Its explicit opt-in never enters battle wiring.
function mageL8PartyAvailable(mode:LocalScope['mode'], base:ContentCatalog, devParty:boolean) {
  return devParty && mageL6Available(mode,base) &&
    !Object.hasOwn(base,'classFeatIceStormWitness') && !Object.hasOwn(base,'classFeatSolidFogWitness') &&
    Object.values(MAGE_L8).every(profile=>!Object.hasOwn(base.abilities,profile.id));
}

function implementedAction(mode: LocalScope['mode'], base: ContentCatalog, heroId: HeroId, candidateId: string, devParty=false): AbilityId | null {
  if (heroId==='mage') {
    if (isMageL8(candidateId)) return mageL8PartyAvailable(mode,base,devParty) ? MAGE_L8[candidateId].id : null;
    if (isMageL6(candidateId)) return mageL6Available(mode,base) ? MAGE_L6[candidateId].id : null;
    if (isMageL4(candidateId)) return mageL4Available(mode,base) ? MAGE_L4[candidateId].id : null;
    if (!mageL2Available(mode,base)) return null;
    return candidateId===MAGE_SHIELD_CANDIDATE ? MAGE_SHIELD.id : projectedFrostSnare(base,heroId,candidateId);
  }
  if (heroId === 'ranger') {
    if (isRangerL8(candidateId)) return rangerL8Available(mode,base) ? RANGER_L8[candidateId].id : null;
    if (isRangerL6(candidateId)) return rangerL6Available(mode,base) ? RANGER_L6[candidateId].id : null;
    if (candidateId === RAPID_SHOT_CANDIDATE) return rangerL4Available(mode,base) ? RAPID_SHOT.id : null;
    return rangerL2Available(base) ? RANGER_L2.find(([id]) => id === candidateId)?.[1].id ?? null : null;
  }
  if (heroId !== 'fighter') return null;
  if (candidateId === TRIPPING_STRIKE_CANDIDATE) return fighterL8Available(mode,base) ? TRIPPING_STRIKE.id : null;
  if (candidateId === DRIVING_BASH_CANDIDATE) return fighterL6Available(mode,base) ? DRIVING_BASH.id : null;
  const l4 = FIGHTER_L4.find(([id]) => id === candidateId);
  if (l4) return fighterL4Available(mode,base) ? l4[1].id : null;
  return fighterL2Available(base) ? FIGHTER_L2.find(([id]) => id === candidateId)?.[1].id ?? null : null;
}

function fighterL2Available(base: ContentCatalog): boolean {
  return FIGHTER_L2.every(([, expected]) => {
    const ability = Object.hasOwn(base.abilities, expected.id) && base.abilities[expected.id];
    if (!ability || ability.id !== expected.id || ability.kind !== expected.kind ||
        ability.owners.length !== 1 || ability.owners[0] !== 'fighter' ||
        ability.requiredLevel !== expected.requiredLevel ||
        ability.rangeMin !== expected.rangeMin || ability.rangeMax !== expected.rangeMax) return false;
    return ability.kind === 'secondWind' && expected.kind === 'secondWind'
      ? ability.target === expected.target && ability.healBase === expected.healBase &&
        ability.usesPerBattle === expected.usesPerBattle
      : ability.kind === 'taunt' && expected.kind === 'taunt' &&
        ability.target === expected.target && ability.duration === expected.duration;
  });
}

function fighterL4Available(mode: LocalScope['mode'], base: ContentCatalog): boolean {
  // Never override a reserved action ID or break an earlier saved choice.
  return mode === 'local-dungeon' && !Object.hasOwn(base, 'classFeatBattle') && fighterL2Available(base) &&
    FIGHTER_L4.every(([, profile]) => !Object.hasOwn(base.abilities, profile.id));
}

const isFighterL6 = (candidateId: string) => candidateId === CLEAVE_CANDIDATE || candidateId === DRIVING_BASH_CANDIDATE;

function fighterL6Available(mode: LocalScope['mode'], base: ContentCatalog): boolean {
  if (!fighterL4Available(mode,base) || !hasStarterActions(base,'fighter') ||
      Object.hasOwn(base,'classFeatPassive') || Object.hasOwn(base,'classFeatCleave') ||
      Object.hasOwn(base.abilities,DRIVING_BASH.id)) return false;
  // Both mechanics must be usable, including the starter strikes Cleave
  // attaches to. A custom catalog cannot quietly turn Cleave into a dead pick.
  const basic = base.abilities['ability:basic_attack'], guarded = base.abilities['ability:guarded_strike'];
  return basic.kind === 'attack' && guarded.kind === 'guardedAttack' &&
    [basic,guarded].every(strike=>strike.rangeMin === CLEAVE.range && strike.rangeMax === CLEAVE.range);
}

const isFighterL8 = (candidateId: string) => candidateId===WEAPON_SPECIALIZATION.id || candidateId===TRIPPING_STRIKE_CANDIDATE;

function fighterL8Available(mode: LocalScope['mode'], base: ContentCatalog): boolean {
  return fighterL6Available(mode,base) && !Object.hasOwn(base,'classFeatMageL4') &&
    !Object.hasOwn(base,'classFeatWeaponSpecialization') && !Object.hasOwn(base,'classFeatTrippingStrike') &&
    !Object.hasOwn(base.abilities,'ability:weapon_specialization') && !Object.hasOwn(base.abilities,TRIPPING_STRIKE.id);
}

function projectedFrostSnare(base: ContentCatalog, heroId: HeroId, candidateId: string): AbilityId | null {
  if (heroId !== 'mage' || candidateId !== FROST_SNARE_CANDIDATE) return null;
  const expected = attackAbilities['ability:frost_snare'];
  const profile = Object.hasOwn(base.abilities, expected.id) && base.abilities[expected.id];
  return profile && profile.id === expected.id && profile.kind === expected.kind &&
    profile.owners.length === 1 && profile.owners[0] === 'mage' &&
    profile.requiredLevel === expected.requiredLevel && profile.rangeMin === expected.rangeMin &&
    profile.rangeMax === expected.rangeMax && profile.target === expected.target && profile.duration === expected.duration
    ? expected.id : null;
}

function mageL2Available(mode: LocalScope['mode'], base: ContentCatalog): boolean {
  if (mode!=='local-dungeon' || Object.hasOwn(base,'classFeatBattle') || Object.hasOwn(base,'classFeatPassive') ||
      Object.hasOwn(base.abilities,MAGE_SHIELD.id) || !projectedFrostSnare(base,'mage',FROST_SNARE_CANDIDATE)) return false;
  const expected=attackAbilities['ability:magic_missile'];
  const starter=Object.hasOwn(base.abilities,expected.id) && base.abilities[expected.id];
  const basic=Object.hasOwn(base.abilities,'ability:basic_attack') && base.abilities['ability:basic_attack'];
  return !!starter && starter.id===expected.id && starter.kind==='magicMissile' && starter.casterLevel===expected.casterLevel &&
    starter.rangeMin===expected.rangeMin && starter.rangeMax===expected.rangeMax && starter.requiredLevel===undefined &&
    starter.owners.length===1 && starter.owners[0]==='mage' && !!basic && basic.owners.includes('mage') && (basic.requiredLevel??1)===1;
}

function hasStarterActions(base: ContentCatalog, heroId: HeroId): boolean {
  return Object.hasOwn(base.heroes,heroId) && INITIAL[heroId].every(id=>{
    const profile = Object.hasOwn(base.abilities,id) && base.abilities[id];
    return !!profile && profile.id===id && profile.owners.includes(heroId) && (profile.requiredLevel??1)===1;
  });
}

function implementedEarnedSlot(mode: LocalScope['mode'], base: ContentCatalog, heroId: HeroId, tier: number, devParty=false): boolean {
  if (heroId==='mage') return tier===2 || (tier===4 && mageL4Available(mode,base)) || (tier===6 && mageL6Available(mode,base)) ||
    (tier===8 && mageL8PartyAvailable(mode,base,devParty));
  if (heroId==='ranger') return rangerEarnedPairAvailable(mode,base,tier);
  if (tier===4) return fighterL4Available(mode,base);
  if (tier===6) return fighterL6Available(mode,base);
  if (tier===8) return fighterL8Available(mode,base);
  return tier===2;
}

function implementedLedger(mode: LocalScope['mode'],base: ContentCatalog,ledgers: Extract<ReturnType<typeof decodeClassFeatSave>,{ok:true}>['ledgers'],devParty:boolean) {
  return ledgers.every(ledger=>hasStarterActions(base,ledger.heroId) && ledger.picks.every(({candidateId,earnedTier})=>
    implementedEarnedSlot(mode,base,ledger.heroId,earnedTier,devParty) &&
    ((ledger.heroId==='fighter' && candidateId===CLEAVE_CANDIDATE && fighterL6Available(mode,base)) ||
      (ledger.heroId==='fighter' && candidateId===WEAPON_SPECIALIZATION.id && earnedTier===8) ||
      (ledger.heroId==='ranger' && candidateId===POINT_BLANK_SHOT.id && rangerL4Available(mode,base)) ||
      implementedAction(mode,base,ledger.heroId,candidateId,devParty)!==null)));
}

/** Implementation check for the choice authority; it still owns tier, revision and write validity. */
export function admitClassFeatCombatOption(admission: LocalScope | null, context: ClassFeatSaveContext, base: ContentCatalog,
  heroId: HeroId, candidateId: string, featText?: string, entry?: 'dev-party-inspection'): ReturnType<ClassFeatChoiceAuthority['admitOption']> {
  if (!sameScope(admission, context)) return 'inactive';
  const devParty=entry==='dev-party-inspection' && context.mode==='local-dungeon';
  if (heroId==='mage') {
    if (!implementedAction(context.mode,base,heroId,candidateId,devParty)) return 'unimplemented';
    const prior=decodeClassFeatSave(featText,context);
    if (!prior.ok || !implementedLedger(context.mode,base,prior.ledgers,devParty)) return 'inactive';
    const offer=nextClassFeatOffer(prior.ledgers[HERO_IDS.indexOf(heroId)]);
    if (!offer?.options.some(option=>option.id===candidateId) || offer.earnedTier>(devParty?8:6)) return 'inactive';
    // A carried L2/L4 choice spends the earned slot and cannot bypass its pair.
    return implementedEarnedSlot(context.mode,base,heroId,offer.earnedTier,devParty) ? 'admitted' : 'unimplemented';
  }
  if (heroId === 'ranger') {
    const l4Candidate=isRangerL4(candidateId), l6Candidate=isRangerL6(candidateId), l8Candidate=isRangerL8(candidateId);
    const scopedChoice=l4Candidate || l6Candidate || l8Candidate;
    if ((l4Candidate && !rangerL4Available(context.mode,base)) ||
        (l6Candidate && !rangerL6Available(context.mode,base)) ||
        (l8Candidate && !rangerL8Available(context.mode,base))) return 'unimplemented';
    if (scopedChoice || (context.mode === 'local-dungeon' && featText !== undefined)) {
      const prior = decodeClassFeatSave(featText,context);
      if (!prior.ok) return 'inactive';
      const offer = nextClassFeatOffer(prior.ledgers[HERO_IDS.indexOf(heroId)]);
      // Carried choices still spend the newer slot: qualify that tier and
      // the same prior whole roster that ordinary combat must reload.
      const tier = offer?.earnedTier ?? 0;
      if ((l6Candidate && tier<6) || (l8Candidate && tier!==8) || tier>8) return 'inactive';
      if (scopedChoice || tier>=4) {
        if (!offer?.options.some(option=>option.id===candidateId) || !implementedLedger(context.mode,base,prior.ledgers,devParty)) return 'inactive';
        if (!rangerEarnedPairAvailable(context.mode,base,tier)) return 'unimplemented';
      }
      if (scopedChoice) return 'admitted';
    }
  }
  if (heroId === 'fighter') {
    const l6Candidate=isFighterL6(candidateId), l8Candidate=isFighterL8(candidateId);
    if ((l6Candidate && !fighterL6Available(context.mode,base)) ||
        (l8Candidate && !fighterL8Available(context.mode,base))) return 'unimplemented';
    if (l6Candidate || l8Candidate || (context.mode==='local-dungeon' && featText!==undefined)) {
      const prior=decodeClassFeatSave(featText,context);
      if (!prior.ok) return 'inactive';
      const offer=nextClassFeatOffer(prior.ledgers[HERO_IDS.indexOf(heroId)]), tier=offer?.earnedTier ?? 0;
      if (l6Candidate || l8Candidate || tier>=4) {
        if ((tier!==4 && tier!==6 && tier!==8) || !offer?.options.some(option=>option.id===candidateId) ||
            !implementedLedger(context.mode,base,prior.ledgers,devParty)) return 'inactive';
        if (!implementedEarnedSlot(context.mode,base,heroId,tier)) return 'unimplemented';
        if (l6Candidate || l8Candidate) return 'admitted';
      }
    }
  }
  return implementedAction(context.mode, base, heroId, candidateId) ? 'admitted' : 'unimplemented';
}

/**
 * Build a separate deterministic combat catalog for one reviewed LOCAL entry.
 * The host supplies independent admission and a codec-validated resting save,
 * including party rows from that same checkpoint. Never use the save to issue
 * admission, or take the checkpoint, HP, XP or pick ledger from a command/UI.
 * Base is the trusted unprojected content. An encounter may supply owned gear
 * before the final capability is issued. Production start, active-battle
 * persistence, and ranked admission do not call this projection.
 */
export function projectClassFeatBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog, loadout?: BattleLoadout) {
  return isEntryPhase(source) ? projectBattle(admission, source, base, undefined, loadout) : null;
}

/**
 * Unit-test witness only. Reuse the ordinary decoded-checkpoint projection on
 * detached fixture terrain, or on natural terrain in the isolated Mage L8
 * carry witness. It does not itself admit any route, storage, or ordinary play.
 */
export function projectDetachedMageL8Witness(admission:BattleAdmission|null,source:BattleSource,base:ContentCatalog,loadout:BattleLoadout) {
  return source.context.mode==='local-dungeon' && source.phase==='ready'
    ? projectBattle(admission,source,base,undefined,loadout,true) : null;
}

/** Character-sheet projection may inspect a saved reward without admitting combat. */
export function projectLocalDungeonFeatParty(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog, entry?: 'dev-party-inspection') {
  if (source.context.mode !== 'local-dungeon' || (source.phase !== 'ready' && source.phase !== 'reward')) return null;
  const roster = projectRoster(admission, source, base, undefined, entry==='dev-party-inspection');
  return roster && { party:roster.party, cleave:roster.cleave, pointBlank:roster.pointBlank, weaponSpecialization:roster.weaponSpecialization };
}

/**
 * Test Party inspection only. Recognize the exact earned Fighter pair from a
 * guarded checkpoint without issuing any combat catalog or normal admission.
 */
export function inspectEarnedFighterL10TestParty(admission:BattleAdmission,source:BattleSource,base:ContentCatalog) {
  if (source.context.mode!=='local-dungeon' || source.phase!=='ready' || !fighterL8Available(source.context.mode,base)) return null;
  const saved=decodeClassFeatSave(source.featText,source.context);
  if (!saved.ok) return null;
  const fighter=saved.ledgers[0], picked=fighter.picks.find(p=>p.earnedTier===10)?.candidateId;
  const kind=picked===IMPROVED_CRITICAL.id?'improved-critical':picked===SPRING_ATTACK_CANDIDATE?'spring-attack':undefined;
  if (picked && !kind) return null;
  if (!picked) {
    const offer=nextClassFeatOffer(fighter);
    if (offer?.earnedTier!==10 ||
      ![IMPROVED_CRITICAL.id,SPRING_ATTACK_CANDIDATE].every(id=>offer.options.some(option=>option.id===id && option.tier===10))) return null;
  }
  const roster=projectRoster(admission,source,base,kind,true);
  return roster && {party:roster.party,cleave:roster.cleave,pointBlank:roster.pointBlank,
    weaponSpecialization:roster.weaponSpecialization,fighterL10Pick:kind ? picked : undefined};
}

export const RANGER_L10_TEST_OPTIONS=Object.freeze([FAR_SHOT_CANDIDATE,CURE_LIGHT_WOUNDS_CANDIDATE] as const);

/** Test Party inspection only; does not issue combat authority. */
export function inspectEarnedRangerL10TestParty(admission:BattleAdmission,source:BattleSource,base:ContentCatalog) {
  if (source.context.mode!=='local-dungeon' || source.phase!=='ready' || !rangerL8Available(source.context.mode,base)) return null;
  const saved=decodeClassFeatSave(source.featText,source.context);
  if (!saved.ok) return null;
  const ranger=saved.ledgers[1], picked=ranger.picks.find(p=>p.earnedTier===10)?.candidateId;
  const kind=picked===FAR_SHOT_CANDIDATE?'far-shot':picked===CURE_LIGHT_WOUNDS_CANDIDATE?'cure-light-wounds':undefined;
  if (picked && !kind) return null;
  if (!picked) {
    const offer=nextClassFeatOffer(ranger);
    if (offer?.earnedTier!==10 || !RANGER_L10_TEST_OPTIONS.every(id=>offer.options.some(option=>option.id===id && option.tier===10))) return null;
  }
  const roster=projectRoster(admission,source,base,kind,true);
  return roster && {party:roster.party,cleave:roster.cleave,pointBlank:roster.pointBlank,
    weaponSpecialization:roster.weaponSpecialization,rangerL10Pick:kind ? picked : undefined};
}

export const MAGE_L10_TEST_OPTIONS=Object.freeze([CONE_OF_COLD_CANDIDATE,DIMENSION_DOOR_CANDIDATE] as const);

/** Inspection only: no catalog or combat authority is issued. */
export function inspectEarnedMageL10TestParty(admission:BattleAdmission,source:BattleSource,base:ContentCatalog) {
  if (source.context.mode!=='local-dungeon' || source.phase!=='ready' || !mageL8PartyAvailable(source.context.mode,base,true)) return null;
  const saved=decodeClassFeatSave(source.featText,source.context);
  if (!saved.ok) return null;
  const mage=saved.ledgers[2], picked=mage.picks.find(pick=>pick.earnedTier===10)?.candidateId;
  if (!mage.picks.some(pick=>pick.earnedTier===8 && isMageL8(pick.candidateId))) return null;
  const kind=picked===CONE_OF_COLD_CANDIDATE?'cone-of-cold':picked===DIMENSION_DOOR_CANDIDATE?'dimension-door':undefined;
  if (picked && !kind) return null;
  if (!picked) {
    const offer=nextClassFeatOffer(mage);
    if (offer?.earnedTier!==10 || !MAGE_L10_TEST_OPTIONS.every(id=>offer.options.some(option=>option.id===id && option.tier===10))) return null;
  }
  const roster=projectRoster(admission,source,base,kind,true);
  return roster && {...roster,mageL10Pick:kind ? picked : undefined};
}

/** Scoped test encounter only: reuse the exact earned selection and owned loadout. */
export function projectEarnedFighterL10TestBattle(admission:BattleAdmission,source:BattleSource,base:ContentCatalog,loadout:BattleLoadout) {
  const pick=inspectEarnedFighterL10TestParty(admission,source,base)?.fighterL10Pick;
  const selected=pick===IMPROVED_CRITICAL.id?'improved-critical':pick===SPRING_ATTACK_CANDIDATE?'spring-attack':null;
  return selected ? projectBattle(admission,source,base,selected,loadout) : null;
}

/** Test encounter only; never issue the sibling or a catalog for a pending choice. */
export function projectEarnedRangerL10TestBattle(admission:BattleAdmission,source:BattleSource,base:ContentCatalog,loadout:BattleLoadout) {
  const pick=inspectEarnedRangerL10TestParty(admission,source,base)?.rangerL10Pick;
  const selected=pick===FAR_SHOT_CANDIDATE?'far-shot':pick===CURE_LIGHT_WOUNDS_CANDIDATE?'cure-light-wounds':null;
  return selected ? projectBattle(admission,source,base,selected,loadout) : null;
}

/** Natural post-pick witness reuses the earned roster on the real loadout.
 * This projector grants no encounter entry or persistence authority. */
export function projectEarnedMageL10TestBattle(admission:BattleAdmission,source:BattleSource,base:ContentCatalog,loadout:BattleLoadout) {
  const pick=inspectEarnedMageL10TestParty(admission,source,base)?.mageL10Pick;
  const selected=pick===CONE_OF_COLD_CANDIDATE?'cone-of-cold':pick===DIMENSION_DOOR_CANDIDATE?'dimension-door':null;
  return selected ? projectBattle(admission,source,base,selected,loadout,true) : null;
}

/** Explicit synthetic mechanics witness only; never use this for normal battle admission. */
export function projectSyntheticFrostSnareBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog) {
  return isEntryPhase(source) ? projectBattle(admission, source, base, 'frost-snare') : null;
}

/** Separate mechanics witness, not an admission for a new Mage choice. */
export function projectSyntheticMageShieldBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog) {
  return source.context.mode==='local-dungeon' && isEntryPhase(source) && !Object.hasOwn(base.abilities,MAGE_SHIELD.id)
    ? projectBattle(admission,source,base,'shield') : null;
}

/** Only an exact synthetic checkpoint with the learned choice may issue this witness. */
export function projectSyntheticIceStormBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog) {
  return source.context.mode==='local-dungeon' && isEntryPhase(source) && mageL6Available(source.context.mode,base)
    ? projectBattle(admission,source,base,'ice-storm') : null;
}

/** Only the explicit synthetic witness may use a learned Solid Fog choice. */
export function projectSyntheticSolidFogBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog) {
  return source.context.mode==='local-dungeon' && isEntryPhase(source) && mageL6Available(source.context.mode,base)
    ? projectBattle(admission,source,base,'solid-fog') : null;
}

/** Explicit learned mechanics witness; never opens Fighter L10 admission. */
export function projectSyntheticImprovedCriticalBattle(admission:BattleAdmission|null,source:BattleSource,base:ContentCatalog) {
  return source.context.mode==='local-dungeon' && isEntryPhase(source) && fighterL8Available(source.context.mode,base)
    ? projectBattle(admission,source,base,'improved-critical') : null;
}

/** Exact learned mechanics fixture only; no ordinary Fighter L10 admission. */
export function projectSyntheticSpringAttackBattle(admission:BattleAdmission|null,source:BattleSource,base:ContentCatalog) {
  return source.context.mode==='local-dungeon' && isEntryPhase(source) && fighterL8Available(source.context.mode,base)
    ? projectBattle(admission,source,base,'spring-attack') : null;
}

/** Isolated selected test combat, never an earned or ordinary entry. */
export function projectSyntheticConeOfColdBattle(admission:BattleAdmission|null,source:BattleSource,base:ContentCatalog) {
  return source.context.mode==='local-dungeon' && isEntryPhase(source) && mageL8PartyAvailable(source.context.mode,base,true)
    ? projectBattle(admission,source,base,'cone-of-cold',undefined,true) : null;
}

/** Isolated selected test combat, not a normal or earned admission. */
export function projectSyntheticDimensionDoorBattle(admission:BattleAdmission|null,source:BattleSource,base:ContentCatalog) {
  return source.context.mode==='local-dungeon' && isEntryPhase(source) && mageL8PartyAvailable(source.context.mode,base,true)
    ? projectBattle(admission,source,base,'dimension-door',undefined,true) : null;
}

/** Selected synthetic fixture only; this never admits the normal L10 pair. */
export function projectSyntheticCureLightWoundsBattle(admission:BattleAdmission|null,source:BattleSource,base:ContentCatalog) {
  return source.context.mode==='local-dungeon' && isEntryPhase(source) && rangerL8Available(source.context.mode,base)
    ? projectBattle(admission,source,base,'cure-light-wounds') : null;
}

/** Separate exact selected Ranger fixture; never admits ordinary Ranger L10. */
export function projectSyntheticFarShotBattle(admission:BattleAdmission|null,source:BattleSource,base:ContentCatalog) {
  return source.context.mode==='local-dungeon' && isEntryPhase(source) && rangerL8Available(source.context.mode,base)
    ? projectBattle(admission,source,base,'far-shot') : null;
}

function isEntryPhase(source: BattleSource) {
  return source.phase === (source.context.mode === 'local-dungeon' ? 'ready' : 'preparation');
}

function projectRoster(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog, synthetic?: SyntheticFeat, devParty=false) {
  const { context } = source;
  if (!admission || !sameScope(admission, context) || !admission.checkpoint || admission.checkpoint !== source.checkpoint ||
      source.hasActiveBattle !== false ||
      Object.hasOwn(base, 'classFeatBattle') || Object.hasOwn(base, 'classFeatPassive') || Object.hasOwn(base,'classFeatCleave') ||
      Object.hasOwn(base,'classFeatWeaponSpecialization') || Object.hasOwn(base,'classFeatMageL4') ||
      Object.hasOwn(base,'classFeatTrippingStrike') || Object.hasOwn(base,'classFeatBarkskin') || Object.hasOwn(base,'classFeatSpikeGrowth') || Object.hasOwn(base,'classFeatFireball') ||
      Object.hasOwn(base,'classFeatHaste') || Object.hasOwn(base,'classFeatIceStormWitness') ||
      Object.hasOwn(base,'classFeatSolidFogWitness') || Object.hasOwn(base.abilities,ICE_STORM.id) ||
      Object.hasOwn(base.abilities,SOLID_FOG.id) || Object.hasOwn(base,'classFeatImprovedCritical') ||
      Object.hasOwn(base,'classFeatSpringAttack') || Object.hasOwn(base,'classFeatCureLightWounds') || Object.hasOwn(base,'classFeatFarShot') ||
      Object.hasOwn(base.abilities,CURE_LIGHT_WOUNDS.id) || Object.hasOwn(base,'classFeatConeOfCold') ||
      Object.hasOwn(base.abilities,CONE_OF_COLD.id) || Object.hasOwn(base,'classFeatDimensionDoor') ||
      Object.hasOwn(base.abilities,DIMENSION_DOOR.id)) return null;
  const saved = decodeClassFeatSave(source.featText, context);
  if (!saved.ok || !isDenseArray(source.party, HERO_IDS.length) || source.party.length !== HERO_IDS.length) return null;
  const party: ProgressHero[] = [];
  let projectedSynthetic = false, pointBlank = false, cleave = false, weaponSpecialization = false;
  for (const [index, heroId] of HERO_IDS.entries()) {
    if (!hasStarterActions(base,heroId)) return null;
    const hero = projectClassFeatHero(source.party[index], heroId, base);
    const ledger = saved.ledgers[index];
    if (!hero || hero.xp !== ledger.xp) return null;
    const learned: AbilityId[] = [...INITIAL[heroId]];
    for (const { candidateId, earnedTier } of ledger.picks) {
      if (synthetic==='dimension-door' && heroId==='mage' && earnedTier===10 && candidateId===DIMENSION_DOOR_CANDIDATE) {
        projectedSynthetic=true;
        learned.push(DIMENSION_DOOR.id);
        continue;
      }
      if (synthetic==='cone-of-cold' && heroId==='mage' && earnedTier===10 && candidateId===CONE_OF_COLD_CANDIDATE) {
        projectedSynthetic=true;
        learned.push(CONE_OF_COLD.id);
        continue;
      }
      if (synthetic==='far-shot' && heroId==='ranger' && earnedTier===10 && candidateId===FAR_SHOT_CANDIDATE) {
        projectedSynthetic=true;
        continue; // Widen an already-learned starter attack; never add a separate move.
      }
      if (synthetic==='cure-light-wounds' && heroId==='ranger' && earnedTier===10 && candidateId===CURE_LIGHT_WOUNDS_CANDIDATE) {
        projectedSynthetic=true;
        learned.push(CURE_LIGHT_WOUNDS.id);
        continue;
      }
      if (synthetic==='spring-attack' && heroId==='fighter' && earnedTier===10 && candidateId===SPRING_ATTACK_CANDIDATE) {
        projectedSynthetic=true;
        continue; // The compound intent is not a generic ability entry.
      }
      if (synthetic==='improved-critical' && heroId==='fighter' && earnedTier===10 && candidateId===IMPROVED_CRITICAL.id) {
        projectedSynthetic=true;
        continue; // Improved Critical never adds an action.
      }
      if (synthetic==='ice-storm' && heroId==='mage' && earnedTier===8 && candidateId===ICE_STORM_CANDIDATE) {
        projectedSynthetic=true;
        learned.push(ICE_STORM.id);
        continue;
      }
      if (synthetic==='solid-fog' && heroId==='mage' && earnedTier===8 && candidateId===SOLID_FOG_CANDIDATE) {
        projectedSynthetic=true;
        learned.push(SOLID_FOG.id);
        continue;
      }
      if (!implementedEarnedSlot(context.mode,base,heroId,earnedTier,devParty)) return null;
      if (heroId==='fighter' && candidateId===WEAPON_SPECIALIZATION.id) {
        if (earnedTier!==8) return null;
        weaponSpecialization=true;
        continue; // A passive never appears in the action list.
      }
      if (heroId === CLEAVE.owner && candidateId === CLEAVE_CANDIDATE) {
        if (!fighterL6Available(context.mode,base)) return null;
        cleave = true;
        continue; // A passive never appears in the action list.
      }
      const regularAction = implementedAction(context.mode, base, heroId, candidateId,devParty);
      if (heroId === POINT_BLANK_SHOT.owner && candidateId === POINT_BLANK_SHOT.id) {
        if (!rangerL4Available(context.mode,base)) return null;
        pointBlank = true;
        continue; // The passive deliberately never appears in the action list.
      }
      const witnessAction = synthetic==='frost-snare' ? projectedFrostSnare(base,heroId,candidateId)
        : synthetic==='shield' && heroId==='mage' && candidateId===MAGE_SHIELD_CANDIDATE ? MAGE_SHIELD.id : null;
      const keepsQualifiedActions = heroId!=='mage' || (synthetic!=='frost-snare' && synthetic!=='shield');
      const action = witnessAction ?? (keepsQualifiedActions ? regularAction : null);
      if (witnessAction) projectedSynthetic = true;
      // Unknown implementations must not make a saved choice disappear; new
      // entry remains disabled until the exact saved roster is supported.
      if (!action || learned.includes(action)) return null;
      learned.push(action);
    }
    const { initialAbilities: _, ...row } = hero;
    party.push({ ...row, learned: learned.sort() });
  }
  if (synthetic && !projectedSynthetic) return null;
  return { party, pointBlank, cleave, weaponSpecialization };
}

function projectBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog, synthetic?: SyntheticFeat, loadout?: BattleLoadout, detachedMageL8=false) {
  const roster = projectRoster(admission, source, base, synthetic, detachedMageL8);
  if (!roster) return null;
  if (detachedMageL8 && roster.party[2].learned.includes(ICE_STORM.id)===roster.party[2].learned.includes(SOLID_FOG.id)) return null;
  const prepared=materializeBattle(roster,source.context,source.checkpoint,base,loadout,synthetic);
  if (!prepared) return null;
  prepared.bind();
  return {catalog:prepared.catalog,party:roster.party};
}

type CompositeRoster=NonNullable<ReturnType<typeof projectClassFeatL10PlaytestRoster>>;
type CompositeMetadata={readonly rules:string;readonly catalog:string;readonly cohort:string};
export function prepareClassFeatL10BattleRecipe(party:CompositeRoster,context:ClassFeatSaveContext,checkpoint:string,
  base:ContentCatalog,loadout:BattleLoadout,pins:CompositeMetadata) {
  const selected=new Set(party.flatMap(hero=>hero.selected.map(pick=>pick.candidateId)));
  return materializeBattle({party,pointBlank:selected.has(POINT_BLANK_SHOT.id),cleave:selected.has(CLEAVE_CANDIDATE),
    weaponSpecialization:selected.has(WEAPON_SPECIALIZATION.id)},context,checkpoint,base,loadout,undefined,{selected,pins});
}

function materializeBattle(roster:{party:readonly ProgressHero[];pointBlank:boolean;cleave:boolean;weaponSpecialization:boolean},
  context:ClassFeatSaveContext,checkpoint:string,base:ContentCatalog,loadout?:BattleLoadout,synthetic?:SyntheticFeat,
  playtest?:{selected:ReadonlySet<string>;pins:CompositeMetadata}) {
  const { party, pointBlank, cleave, weaponSpecialization } = roster;
  const mage = party[HERO_IDS.indexOf('mage')];
  const shield = mage.learned.includes(MAGE_SHIELD.id);
  const scorchingRay = mage.learned.includes(SCORCHING_RAY.id);
  const falseLife = mage.learned.includes(FALSE_LIFE.id);
  const haste=mage.learned.includes(HASTE.id);
  const fireball=mage.learned.includes(FIREBALL.id);
  const drivingBash = party[0].learned.includes(DRIVING_BASH.id);
  const trippingStrike = party[0].learned.includes(TRIPPING_STRIKE.id);
  const l4Profiles = FIGHTER_L4.filter(([, profile]) => party[0].learned.includes(profile.id));
  const rapidShot = party[HERO_IDS.indexOf('ranger')].learned.includes(RAPID_SHOT.id);
  const rangerL4 = pointBlank || rapidShot;
  // A detached encounter returns scoped catalogs to its host. Preserve the
  // exact issued object and keep the entire reachable graph immutable.
  const manyshot = party[HERO_IDS.indexOf('ranger')].learned.includes(MANYSHOT.id);
  const entangle = party[HERO_IDS.indexOf('ranger')].learned.includes(ENTANGLE.id);
  const barkskin = party[HERO_IDS.indexOf('ranger')].learned.includes(BARKSKIN.id);
  const spikes = party[HERO_IDS.indexOf('ranger')].learned.includes(SPIKE_GROWTH.id);
  const iceStorm=mage.learned.includes(ICE_STORM.id);
  const solidFog=mage.learned.includes(SOLID_FOG.id);

  const improvedCritical=synthetic==='improved-critical' || playtest?.selected.has(IMPROVED_CRITICAL.id)===true;
  const springAttack=synthetic==='spring-attack' || playtest?.selected.has(SPRING_ATTACK_CANDIDATE)===true;
  const cure=synthetic==='cure-light-wounds' || playtest?.selected.has(CURE_LIGHT_WOUNDS_CANDIDATE)===true;
  const farShot=synthetic==='far-shot' || playtest?.selected.has(FAR_SHOT_CANDIDATE)===true;
  const cone=synthetic==='cone-of-cold' || playtest?.selected.has(CONE_OF_COLD_CANDIDATE)===true;
  const door=synthetic==='dimension-door' || playtest?.selected.has(DIMENSION_DOOR_CANDIDATE)===true;
  const detached = !!playtest || door || cone || farShot || cure || springAttack || improvedCritical || solidFog || iceStorm || haste || fireball || spikes || barkskin || weaponSpecialization || shield || scorchingRay || falseLife || cleave || drivingBash || trippingStrike || manyshot || entangle || (!!loadout && (l4Profiles.length > 0 || rangerL4));
  const authored: ContentCatalog = detached ? JSON.parse(JSON.stringify(base)) : base;
  const projected = loadout ? projectOwnedCatalog(loadout.ownership,party,authored,loadout.items) : projectProgression(party,authored);
  const abilities = { ...projected.abilities };
  // A mechanics-only Mage prototype cannot mint other qualified scopes.
  if ((synthetic==='shield' || synthetic==='frost-snare') && (l4Profiles.length > 0 || rangerL4 || cleave || drivingBash || manyshot || entangle || weaponSpecialization || trippingStrike || barkskin || spikes)) return null;
  if (shield) abilities[MAGE_SHIELD.id] = MAGE_SHIELD;
  if (scorchingRay) abilities[SCORCHING_RAY.id] = SCORCHING_RAY;
  if (falseLife) abilities[FALSE_LIFE.id] = FALSE_LIFE;
  if (haste) abilities[HASTE.id]=HASTE;
  if (fireball) abilities[FIREBALL.id]=FIREBALL;
  if (iceStorm) abilities[ICE_STORM.id]=ICE_STORM;
  if (cure) abilities[CURE_LIGHT_WOUNDS.id]=CURE_LIGHT_WOUNDS;
  if (door) abilities[DIMENSION_DOOR.id]=DIMENSION_DOOR;
  if (cone) abilities[CONE_OF_COLD.id]=CONE_OF_COLD;
  if (farShot) abilities[FAR_SHOT_HIGH_SHOT.id]=FAR_SHOT_HIGH_SHOT;
  if (solidFog) abilities[SOLID_FOG.id]=SOLID_FOG;
  if (drivingBash) abilities[DRIVING_BASH.id] = DRIVING_BASH;
  if (trippingStrike) abilities[TRIPPING_STRIKE.id] = TRIPPING_STRIKE;
  for (const [, profile] of l4Profiles) abilities[profile.id] = profile;
  if (rapidShot) abilities[RAPID_SHOT.id] = RAPID_SHOT;
  if (manyshot) abilities[MANYSHOT.id] = MANYSHOT;
  if (entangle) abilities[ENTANGLE.id] = ENTANGLE;
  if (barkskin) abilities[BARKSKIN.id] = BARKSKIN;
  if (spikes) abilities[SPIKE_GROWTH.id] = SPIKE_GROWTH;
  if (l4Profiles.length > 0 || rangerL4) {
    // These hero/stat copies belong to this projection. Keep the issued hash
    // stable without freezing data owned by the caller's base catalog.
    for (const hero of Object.values(projected.heroes)) { Object.freeze(hero.stats); Object.freeze(hero); }
    Object.freeze(projected.heroes);
  }
  // These approved profiles used to unlock at L3; only the separately
  // scoped, learned-only copies advertise the new L2 requirement.
  const taunt = abilities['ability:taunt'];
  if (taunt?.kind === 'taunt') abilities[taunt.id] = { ...taunt, requiredLevel: 2 };
  const pin = abilities['ability:pinning_shot'];
  if (pin?.kind === 'pinningShot') abilities[pin.id] = { ...pin, requiredLevel: 2 };
  const frostSnare = abilities['ability:frost_snare'];
  if (frostSnare?.kind === 'frostSnare') abilities[frostSnare.id] = { ...frostSnare, requiredLevel: 2 };
  // Protect the owned grant table after it becomes a cached content identity.
  for (const ability of Object.values(abilities)) { Object.freeze(ability.owners); Object.freeze(ability); }
  const version = playtest ? L10_PLAYTEST_BATTLE_SCOPE : synthetic==='shield' ? SYNTHETIC_MAGE_SHIELD :
    synthetic==='frost-snare' ? 'synthetic-frost-snare-combat-preview-v1' : LOCAL_CLASS_FEAT_BATTLE_PREVIEW;
  const catalog = Object.freeze({ ...projected, abilities: Object.freeze(abilities),
    ...(pointBlank ? {classFeatPassive:POINT_BLANK_SHOT} : {}),
    ...(cleave ? {classFeatCleave:CLEAVE} : {}),
    ...(haste ? {classFeatHaste:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(solidFog ? {classFeatSolidFogWitness:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(iceStorm ? {classFeatIceStormWitness:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(fireball ? {classFeatFireball:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(spikes ? {classFeatSpikeGrowth:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(barkskin ? {classFeatBarkskin:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(door ? {classFeatDimensionDoor:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(cone ? {classFeatConeOfCold:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(farShot ? {classFeatFarShot:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(cure ? {classFeatCureLightWounds:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(springAttack ? {classFeatSpringAttack:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(improvedCritical ? {classFeatImprovedCritical:Object.freeze({profile:IMPROVED_CRITICAL,
      checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(weaponSpecialization ? {classFeatWeaponSpecialization:Object.freeze({profile:WEAPON_SPECIALIZATION,
      checkpointDigest:hashJson(checkpoint)})} : {}),
    ...(trippingStrike ? {classFeatTrippingStrike:Object.freeze({checkpointDigest:hashJson(checkpoint)})} : {}),
    // rulesContent incorporates this new-only tag. Even identical action sets
    // must not be accepted by legacy or by a different mode/run/revision.
    ...(playtest ? {classFeatL10Playtest:Object.freeze({...playtest.pins,checkpointDigest:hashJson(checkpoint)})} : {}),
    classFeatBattle: Object.freeze({ version, mode: context.mode, runId: context.runId, revision: context.revision }),
    ...(scorchingRay || falseLife ? {classFeatMageL4:Object.freeze({abilityId:scorchingRay ? SCORCHING_RAY.id : FALSE_LIFE.id,
      checkpointDigest:hashJson(checkpoint)})} : {}) });
  if (detached) freezeCatalogGraph(catalog);
  const bind=()=>{
    if (rangerL4) bindRangerL4Catalog(catalog);
    if (l4Profiles.length > 0) bindFighterL4Catalog(catalog);
    if (scorchingRay) bindScorchingRayCatalog(catalog);
    if (falseLife) bindFalseLifeCatalog(catalog);
    if (haste) bindHasteCatalog(catalog);
    if (fireball) bindFireballCatalog(catalog);
    if (iceStorm) bindSyntheticIceStormCatalog(catalog);
    if (solidFog) bindSyntheticSolidFogCatalog(catalog);
    if (shield) bindMageShieldCatalog(catalog);
    if (cleave) bindCleaveCatalog(catalog);
    if (drivingBash) bindDrivingBashCatalog(catalog);
    if (trippingStrike) bindTrippingStrikeCatalog(catalog);
    if (manyshot) bindManyshotCatalog(catalog);
    if (entangle) bindEntangleCatalog(catalog);
    if (barkskin) bindBarkskinCatalog(catalog);
    if (spikes) bindSpikeGrowthCatalog(catalog);
    if (weaponSpecialization) bindWeaponSpecializationCatalog(catalog);
    if (improvedCritical) bindImprovedCriticalCatalog(catalog);
    if (springAttack) bindSpringAttackCatalog(catalog);
    if (door) bindSyntheticDimensionDoorCatalog(catalog);
    if (cone) bindSyntheticConeOfColdCatalog(catalog);
    if (farShot) bindSyntheticFarShotCatalog(catalog);
    if (cure) bindSyntheticCureLightWoundsCatalog(catalog);
  };
  return {catalog,bind};
}

function freezeCatalogGraph(root: object, visited = new WeakSet<object>()): void {
  if (visited.has(root)) return;
  visited.add(root);
  for (const value of Object.values(root)) if (value && typeof value==='object') freezeCatalogGraph(value,visited);
  Object.freeze(root);
}
