import { attackAbilities } from '../content/abilities';
import { HERO_IDS } from '../content/constants';
import type { Ability, AbilityId, ContentCatalog, HeroId } from '../content/types';
import type { ClassFeatChoiceAuthority, ClassFeatChoiceSnapshot } from './classFeatChoice';
import { projectClassFeatHero, type ClassFeatHeroRow } from './classFeatHeroProjection';
import { CLASS_FEAT_PROGRESSION_VERSION, nextClassFeatOffer } from './classFeatProgression';
import { decodeClassFeatSave, type ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { bindFighterL4Catalog, LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import { bindSyntheticMageShieldCatalog, MAGE_SHIELD, MAGE_SHIELD_CANDIDATE, SYNTHETIC_MAGE_SHIELD } from './mageShield';
import { projectProgression, type ProgressHero } from './progression';
import { POWER_ATTACK } from './powerAttack';
import { POINT_BLANK_SHOT, supportsPointBlankShot } from './pointBlankShot';
import { bindRangerL4Catalog } from './rangerL4Scope';
import { TOTAL_DEFENSE } from './totalDefense';
import { RAPID_SHOT, RAPID_SHOT_CANDIDATE } from './rapidShot';
import { isDenseArray } from './validation';

type LocalScope = Pick<ClassFeatSaveContext, 'mode' | 'policy' | 'runId' | 'revision'>;
type BattleAdmission = LocalScope & { readonly checkpoint: string };
type BattleSource = ClassFeatChoiceSnapshot & { readonly party: readonly ClassFeatHeroRow[] };
type SyntheticMage = 'frost-snare' | 'shield';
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
function implementedAction(mode: LocalScope['mode'], base: ContentCatalog, heroId: HeroId, candidateId: string): AbilityId | null {
  if (heroId === 'ranger') {
    if (candidateId === RAPID_SHOT_CANDIDATE) return rangerL4Available(mode,base) ? RAPID_SHOT.id : null;
    return rangerL2Available(base) ? RANGER_L2.find(([id]) => id === candidateId)?.[1].id ?? null : null;
  }
  if (heroId !== 'fighter') return null;
  // Admit the pair together. The trusted, unprojected catalog must carry both
  // existing effect profiles; a candidate label by itself grants nothing.
  const complete = FIGHTER_L2.every(([, expected]) => {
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
  // Reaching an L4 slot requires a saved L2 choice. If the earlier profiles
  // drift, combat cannot project that ledger; do not let the next write land.
  if (!complete) return null;
  const l4 = FIGHTER_L4.find(([id]) => id === candidateId);
  if (l4) {
    // A custom profile occupying either reserved action ID makes the pair
    // unavailable, not half available. Leave existing custom content alone.
    const ready = mode === 'local-dungeon' && !Object.hasOwn(base, 'classFeatBattle') &&
      FIGHTER_L4.every(([, profile]) => !Object.hasOwn(base.abilities, profile.id));
    return ready ? l4[1].id : null;
  }
  return FIGHTER_L2.find(([id]) => id === candidateId)?.[1].id ?? null;
}

/**
 * The already-selected Frost Snare mechanics can be exercised from a reviewed
 * synthetic ledger. Do not call this from new-choice admission: Mage L2 stays
 * unavailable as a pair until Shield also has an approved implementation.
 */
function projectedFrostSnare(base: ContentCatalog, heroId: HeroId, candidateId: string): AbilityId | null {
  if (heroId !== 'mage' || candidateId !== 'class-feat:mage:frost-snare') return null;
  const expected = attackAbilities['ability:frost_snare'];
  const profile = Object.hasOwn(base.abilities, expected.id) && base.abilities[expected.id];
  return profile && profile.id === expected.id && profile.kind === expected.kind &&
    profile.owners.length === 1 && profile.owners[0] === 'mage' &&
    profile.requiredLevel === expected.requiredLevel && profile.rangeMin === expected.rangeMin &&
    profile.rangeMax === expected.rangeMax && profile.target === expected.target && profile.duration === expected.duration
    ? expected.id : null;
}

/** Implementation check for the choice authority; it still owns tier, revision and write validity. */
export function admitClassFeatCombatOption(admission: LocalScope | null, context: ClassFeatSaveContext, base: ContentCatalog,
  heroId: HeroId, candidateId: string, featText?: string): ReturnType<ClassFeatChoiceAuthority['admitOption']> {
  if (!sameScope(admission, context)) return 'inactive';
  if (heroId === 'ranger') {
    const l4Candidate = isRangerL4(candidateId);
    if (l4Candidate && !rangerL4Available(context.mode,base)) return 'unimplemented';
    if (l4Candidate || (context.mode === 'local-dungeon' && featText !== undefined)) {
      const prior = decodeClassFeatSave(featText,context);
      if (!prior.ok) return 'inactive';
      const offer = nextClassFeatOffer(prior.ledgers[HERO_IDS.indexOf('ranger')]);
      // A carried L2 option still spends the newer slot and must not write
      // into a prior roster that the qualified battle projection cannot load.
      if (l4Candidate || (offer?.earnedTier ?? 0) >= 4) {
        if (!offer?.options.some(option=>option.id===candidateId) ||
            !prior.ledgers.every(ledger=>ledger.picks.every(({candidateId})=>
              (ledger.heroId === 'ranger' && candidateId === POINT_BLANK_SHOT.id && rangerL4Available(context.mode,base)) ||
              implementedAction(context.mode,base,ledger.heroId,candidateId) !== null))) return 'inactive';
      }
      if (l4Candidate) return 'admitted';
    }
  }
  return implementedAction(context.mode, base, heroId, candidateId) ? 'admitted' : 'unimplemented';
}

/**
 * Build a separate deterministic combat catalog for one reviewed LOCAL entry.
 * The host supplies independent admission and a codec-validated resting save,
 * including party rows from that same checkpoint. Never use the save to issue
 * admission, or take the checkpoint, HP, XP or pick ledger from a command/UI.
 * Base is the trusted unprojected content, before equipment. There is no runtime
 * caller, active-battle reader, save/replay certification or gate issuer here.
 */
export function projectClassFeatBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog) {
  return isEntryPhase(source) ? projectBattle(admission, source, base) : null;
}

/** Character-sheet projection may inspect a saved reward without admitting combat. */
export function projectLocalDungeonFeatParty(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog) {
  if (source.context.mode !== 'local-dungeon' || (source.phase !== 'ready' && source.phase !== 'reward')) return null;
  return projectRoster(admission, source, base)?.party ?? null;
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

function isEntryPhase(source: BattleSource) {
  return source.phase === (source.context.mode === 'local-dungeon' ? 'ready' : 'preparation');
}

function projectRoster(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog, syntheticMage?: SyntheticMage) {
  const { context } = source;
  if (!admission || !sameScope(admission, context) || !admission.checkpoint || admission.checkpoint !== source.checkpoint ||
      source.hasActiveBattle !== false ||
      Object.hasOwn(base, 'classFeatBattle') || Object.hasOwn(base, 'classFeatPassive')) return null;
  const saved = decodeClassFeatSave(source.featText, context);
  if (!saved.ok || !isDenseArray(source.party, HERO_IDS.length) || source.party.length !== HERO_IDS.length) return null;
  const party: ProgressHero[] = [];
  let projectedSynthetic = false, pointBlank = false;
  for (const [index, heroId] of HERO_IDS.entries()) {
    const hero = projectClassFeatHero(source.party[index], heroId, base);
    const ledger = saved.ledgers[index], initial: readonly AbilityId[] = INITIAL[heroId];
    if (!hero || hero.xp !== ledger.xp || !initial.every(id => hero.initialAbilities.includes(id))) return null;
    const learned = [...initial];
    for (const { candidateId } of ledger.picks) {
      const regularAction = implementedAction(context.mode, base, heroId, candidateId);
      if (heroId === POINT_BLANK_SHOT.owner && candidateId === POINT_BLANK_SHOT.id) {
        if (!rangerL4Available(context.mode,base)) return null;
        pointBlank = true;
        continue; // The passive deliberately never appears in the action list.
      }
      const witnessAction = regularAction ? null : syntheticMage==='frost-snare' ? projectedFrostSnare(base,heroId,candidateId)
        : syntheticMage==='shield' && heroId==='mage' && candidateId===MAGE_SHIELD_CANDIDATE ? MAGE_SHIELD.id : null;
      const action = regularAction ?? witnessAction;
      if (witnessAction) projectedSynthetic = true;
      // Unknown implementations must not make a saved choice disappear; new
      // entry remains disabled until the exact saved roster is supported.
      if (!action || learned.includes(action)) return null;
      learned.push(action);
    }
    const { initialAbilities: _, ...row } = hero;
    party.push({ ...row, learned: learned.sort() });
  }
  if (syntheticMage && !projectedSynthetic) return null;
  return { party, pointBlank };
}

function projectBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog, syntheticMage?: SyntheticMage) {
  const roster = projectRoster(admission, source, base, syntheticMage);
  if (!roster) return null;
  const { party, pointBlank } = roster;
  const { context } = source;
  const projected = projectProgression(party, base);
  const abilities = { ...projected.abilities };
  const l4Profiles = FIGHTER_L4.filter(([, profile]) => party[0].learned.includes(profile.id));
  const rapidShot = party[HERO_IDS.indexOf('ranger')].learned.includes(RAPID_SHOT.id);
  const rangerL4 = pointBlank || rapidShot;
  // A mechanics-only prototype cannot mint or carry a qualified L4 scope.
  if (syntheticMage && (l4Profiles.length > 0 || rangerL4)) return null;
  if (syntheticMage==='shield') abilities[MAGE_SHIELD.id] = MAGE_SHIELD;
  for (const [, profile] of l4Profiles) abilities[profile.id] = profile;
  if (rapidShot) abilities[RAPID_SHOT.id] = RAPID_SHOT;
  if (l4Profiles.length > 0 || rangerL4 || syntheticMage==='shield') {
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
  const version = syntheticMage==='shield' ? SYNTHETIC_MAGE_SHIELD :
    syntheticMage==='frost-snare' ? 'synthetic-frost-snare-combat-preview-v1' : LOCAL_CLASS_FEAT_BATTLE_PREVIEW;
  const catalog = Object.freeze({ ...projected, abilities: Object.freeze(abilities),
    ...(pointBlank ? {classFeatPassive:POINT_BLANK_SHOT} : {}),
    // rulesContent incorporates this new-only tag. Even identical action sets
    // must not be accepted by legacy or by a different mode/run/revision.
    classFeatBattle: Object.freeze({ version, mode: context.mode, runId: context.runId, revision: context.revision }) });
  if (rangerL4) bindRangerL4Catalog(catalog);
  if (l4Profiles.length > 0) bindFighterL4Catalog(catalog);
  if (syntheticMage==='shield') bindSyntheticMageShieldCatalog(catalog);
  return { catalog, party };
}
