import { attackAbilities } from '../content/abilities';
import type { ClassFeatCandidate } from '../content/classFeatCandidates';
import { BASIC_ATTACK_OPTIONAL_ENEMY_IDS, HERO_IDS } from '../content/constants';
import type { Ability, AbilityId, ContentCatalog, HeroId } from '../content/types';
import { BARKSKIN, BARKSKIN_CANDIDATE } from './barkskin';
import { CLEAVE, CLEAVE_CANDIDATE } from './cleave';
import { projectClassFeatHero } from './classFeatHeroProjection';
import { readQualifiedL10Ledger } from './classFeatL10Qualification';
import { readClassFeatL10PlaytestPolicy } from './classFeatL10PlaytestPolicy';
import type { ClassFeatPick } from './classFeatProgression';
import { decodeClassFeatSave, type ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { hashJson } from './contentIdentity';
import { CONE_OF_COLD, CONE_OF_COLD_CANDIDATE } from './coneOfCold';
import { CURE_LIGHT_WOUNDS, CURE_LIGHT_WOUNDS_CANDIDATE } from './cureLightWounds';
import { DIMENSION_DOOR, DIMENSION_DOOR_CANDIDATE } from './dimensionDoor';
import { DRIVING_BASH, DRIVING_BASH_CANDIDATE } from './drivingBash';
import { ENTANGLE, ENTANGLE_CANDIDATE } from './entangle';
import { FAR_SHOT_CANDIDATE, FAR_SHOT_HIGH_SHOT } from './farShot';
import { FALSE_LIFE, FALSE_LIFE_CANDIDATE } from './falseLife';
import { FIREBALL, FIREBALL_CANDIDATE } from './fireball';
import { HASTE, HASTE_CANDIDATE } from './haste';
import { ICE_STORM, ICE_STORM_CANDIDATE } from './iceStorm';
import { IMPROVED_CRITICAL } from './improvedCritical';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE } from './mageShield';
import { MANYSHOT, MANYSHOT_CANDIDATE } from './manyshot';
import { POINT_BLANK_SHOT, supportsPointBlankShot } from './pointBlankShot';
import { POWER_ATTACK } from './powerAttack';
import type { ProgressHero } from './progression';
import { RAPID_SHOT, RAPID_SHOT_CANDIDATE } from './rapidShot';
import { SCORCHING_RAY, SCORCHING_RAY_CANDIDATE } from './scorchingRay';
import { SOLID_FOG, SOLID_FOG_CANDIDATE } from './solidFog';
import { SPIKE_GROWTH, SPIKE_GROWTH_CANDIDATE } from './spikeGrowth';
import { SPRING_ATTACK_CANDIDATE } from './springAttackScope';
import { TOTAL_DEFENSE } from './totalDefense';
import { TRIPPING_STRIKE, TRIPPING_STRIKE_CANDIDATE } from './trippingStrike';
import { hasShape, isDenseArray } from './validation';
import { WEAPON_SPECIALIZATION } from './weaponSpecialization';

type PassiveProfile = typeof CLEAVE | typeof WEAPON_SPECIALIZATION | typeof IMPROVED_CRITICAL | typeof POINT_BLANK_SHOT;
type Mechanic =
  | {readonly kind:'action'|'starter-replacement';readonly profile:Ability}
  | {readonly kind:'passive';readonly profile:PassiveProfile}
  | {readonly kind:'compound';readonly intent:'springAttack'};
type SelectedMechanic = ClassFeatPick & Mechanic;
type ProjectedHero = ProgressHero & {readonly selected:readonly SelectedMechanic[]};

const action=(profile:Ability)=>({kind:'action',profile} as const);
const passive=(profile:PassiveProfile)=>({kind:'passive',profile} as const);
const mechanics: Readonly<Partial<Record<ClassFeatCandidate['id'],Mechanic>>> = Object.freeze({
  'class-feat:fighter:second-wind':action(attackAbilities['ability:second_wind']),
  'class-feat:fighter:taunt':action({...attackAbilities['ability:taunt'],requiredLevel:2}),
  'class-feat:fighter:power-attack':action(POWER_ATTACK),
  'class-feat:fighter:total-defense':action(TOTAL_DEFENSE),
  [CLEAVE_CANDIDATE]:passive(CLEAVE),
  [DRIVING_BASH_CANDIDATE]:action(DRIVING_BASH),
  [WEAPON_SPECIALIZATION.id]:passive(WEAPON_SPECIALIZATION),
  [TRIPPING_STRIKE_CANDIDATE]:action(TRIPPING_STRIKE),
  [IMPROVED_CRITICAL.id]:passive(IMPROVED_CRITICAL),
  [SPRING_ATTACK_CANDIDATE]:{kind:'compound',intent:'springAttack'},
  'class-feat:ranger:mark-target':action(attackAbilities['ability:mark_target']),
  'class-feat:ranger:pinning-shot':action({...attackAbilities['ability:pinning_shot'],requiredLevel:2}),
  [POINT_BLANK_SHOT.id]:passive(POINT_BLANK_SHOT),
  [RAPID_SHOT_CANDIDATE]:action(RAPID_SHOT),
  [MANYSHOT_CANDIDATE]:action(MANYSHOT),
  [ENTANGLE_CANDIDATE]:action(ENTANGLE),
  [BARKSKIN_CANDIDATE]:action(BARKSKIN),
  [SPIKE_GROWTH_CANDIDATE]:action(SPIKE_GROWTH),
  [FAR_SHOT_CANDIDATE]:{kind:'starter-replacement',profile:FAR_SHOT_HIGH_SHOT},
  [CURE_LIGHT_WOUNDS_CANDIDATE]:action(CURE_LIGHT_WOUNDS),
  'class-feat:mage:frost-snare':action({...attackAbilities['ability:frost_snare'],requiredLevel:2}),
  [MAGE_SHIELD_CANDIDATE]:action(MAGE_SHIELD),
  [SCORCHING_RAY_CANDIDATE]:action(SCORCHING_RAY),
  [FALSE_LIFE_CANDIDATE]:action(FALSE_LIFE),
  [FIREBALL_CANDIDATE]:action(FIREBALL),
  [HASTE_CANDIDATE]:action(HASTE),
  [ICE_STORM_CANDIDATE]:action(ICE_STORM),
  [SOLID_FOG_CANDIDATE]:action(SOLID_FOG),
  [CONE_OF_COLD_CANDIDATE]:action(CONE_OF_COLD),
  [DIMENSION_DOOR_CANDIDATE]:action(DIMENSION_DOOR),
});

/** Pin the selected-mechanic recipes independently of the authored encounter catalog. */
/** Narrow lookup for the issued fixture continuation. No playtest mode admission. */
export function issuedFeatAction(candidateId: string) {
  if (candidateId !== 'class-feat:fighter:second-wind' && candidateId !== 'class-feat:ranger:mark-target' &&
      candidateId !== 'class-feat:mage:frost-snare' && candidateId !== 'class-feat:fighter:power-attack' &&
      candidateId !== RAPID_SHOT_CANDIDATE && candidateId !== SCORCHING_RAY_CANDIDATE) return null;
  const mechanic = mechanics[candidateId];
  return mechanic?.kind === 'action' ? mechanic.profile : null;
}

export function selectedMechanicsVersion(ids: readonly ClassFeatCandidate['id'][]) {
  return hashJson(Object.fromEntries(ids.map(id => [id, mechanics[id]])));
}

export const CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID=hashJson(mechanics);

const starters = {
  fighter:['ability:basic_attack','ability:guarded_strike'],
  ranger:['ability:basic_attack','ability:high_shot'],
  mage:['ability:basic_attack','ability:magic_missile'],
} as const satisfies Record<HeroId,readonly AbilityId[]>;

const starterProfiles = [
  attackAbilities['ability:basic_attack'], attackAbilities['ability:guarded_strike'],
  attackAbilities['ability:high_shot'], attackAbilities['ability:magic_missile'],
] as const;

function hasPinnedStarterProfiles(base:ContentCatalog):boolean {
  return starterProfiles.every(expected=>{
    const actual:unknown=Object.hasOwn(base.abilities,expected.id) && base.abilities[expected.id];
    if (!hasShape(actual,Object.keys(expected)) ||
        Object.entries(expected).some(([key,value])=>key!=='owners' && actual[key]!==value)) return false;
    // Mirror authored catalog ownership: families may add approved NPCs to
    // Basic Attack, but cannot change its mechanics or grant another hero.
    const optionalOwners=expected.id==='ability:basic_attack'
      ? BASIC_ATTACK_OPTIONAL_ENEMY_IDS.filter(id=>Object.hasOwn(base.enemies,id))
      : [];
    const owners=[...expected.owners,...optionalOwners];
    return isDenseArray(actual.owners,owners.length) &&
      actual.owners.length===owners.length && actual.owners.every((owner,index)=>owner===owners[index]);
  });
}

function copyAbility(profile:Ability):Ability {
  const owners=Object.freeze([...profile.owners]);
  if (profile.kind==='entangle') return Object.freeze({...profile,owners,terrain:Object.freeze([...profile.terrain] as const)});
  return Object.freeze({...profile,owners});
}

/** Pure recipe only: no catalog, issued capability, runtime caller, or save writer.
 * The context must come from a validated outer run. Do not infer admission from ledger text. */
export function projectClassFeatL10PlaytestRoster(policy:unknown,context:ClassFeatSaveContext,
  featText:unknown,rows:unknown,base:ContentCatalog):readonly ProjectedHero[]|null {
  const pin=readClassFeatL10PlaytestPolicy(policy);
  if (!pin || context?.mode!==pin.mode) return null;
  const decoded=decodeClassFeatSave(featText,context);
  return decoded.ok ? projectQualifiedL10Roster(decoded.ledgers,rows,base) : null;
}

/** Shared recipes only. Callers supply earned ledgers and own encounter admission. */
export function projectQualifiedL10Roster(ledgers:readonly unknown[],rows:unknown,base:ContentCatalog):readonly ProjectedHero[]|null {
  if (Object.hasOwn(base,'classFeatBattle') || ledgers.length!==HERO_IDS.length ||
      !isDenseArray(rows,HERO_IDS.length) || rows.length!==HERO_IDS.length || !hasPinnedStarterProfiles(base)) return null;
  const party:ProjectedHero[]=[];
  for (const [index,heroId] of HERO_IDS.entries()) {
    const ledger=readQualifiedL10Ledger(ledgers[index]);
    const starterIds=starters[heroId];
    if (!ledger || ledger.heroId!==heroId || !Object.hasOwn(base.heroes,heroId)) return null;
    const hero=projectClassFeatHero(rows[index],heroId,base);
    if (!hero || hero.xp!==ledger.xp || hero.initialAbilities.length!==starterIds.length ||
        hero.initialAbilities.some((id,i)=>id!==starterIds[i])) return null;
    const learned=new Set<AbilityId>(starterIds);
    const selected:SelectedMechanic[]=[];
    for (const pick of ledger.picks) {
      const mechanic=mechanics[pick.candidateId];
      if (!mechanic) return null;
      if (mechanic.kind==='passive' || mechanic.kind==='compound') {
        if (mechanic.kind==='passive' && mechanic.profile.owner!==heroId) return null;
        if (pick.candidateId===POINT_BLANK_SHOT.id && !supportsPointBlankShot(base.abilities[POINT_BLANK_SHOT.abilityId])) return null;
        selected.push(Object.freeze({...pick,...mechanic}));
        continue;
      }
      const {profile}=mechanic;
      if (profile.owners.length!==1 || profile.owners[0]!==heroId) return null;
      if (mechanic.kind==='starter-replacement') {
        if (!learned.has(profile.id) || !supportsPointBlankShot(base.abilities[profile.id])) return null;
      } else {
        if (learned.has(profile.id)) return null;
        learned.add(profile.id);
      }
      selected.push(Object.freeze({...pick,kind:mechanic.kind,profile:copyAbility(profile)}));
    }
    const {initialAbilities:_,...row}=hero;
    party.push(Object.freeze({...row,learned:Object.freeze([...learned].sort()),selected:Object.freeze(selected)}));
  }
  return Object.freeze(party);
}
