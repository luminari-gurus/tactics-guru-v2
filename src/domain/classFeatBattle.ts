import { attackAbilities } from '../content/abilities';
import { HERO_IDS } from '../content/constants';
import type { AbilityId, ContentCatalog, HeroId } from '../content/types';
import type { ClassFeatChoiceAuthority, ClassFeatChoiceSnapshot } from './classFeatChoice';
import { projectClassFeatHero, type ClassFeatHeroRow } from './classFeatHeroProjection';
import { CLASS_FEAT_PROGRESSION_VERSION } from './classFeatProgression';
import { decodeClassFeatSave, type ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { projectProgression, type ProgressHero } from './progression';
import { bindSyntheticPowerAttackCatalog, POWER_ATTACK, POWER_ATTACK_PREVIEW } from './powerAttack';
import { bindSyntheticTotalDefenseCatalog, TOTAL_DEFENSE, TOTAL_DEFENSE_PREVIEW } from './totalDefense';
import { isDenseArray } from './validation';

type LocalScope = Pick<ClassFeatSaveContext, 'mode' | 'policy' | 'runId' | 'revision'>;
type BattleAdmission = LocalScope & { readonly checkpoint: string };
type BattleSource = ClassFeatChoiceSnapshot & { readonly party: readonly ClassFeatHeroRow[] };
type SyntheticMechanic = 'frost-snare' | 'power-attack' | 'total-defense';
const FIGHTER_L2 = [
  ['class-feat:fighter:second-wind', attackAbilities['ability:second_wind']],
  ['class-feat:fighter:taunt', attackAbilities['ability:taunt']],
] as const;
const RANGER_L2 = [
  ['class-feat:ranger:mark-target', attackAbilities['ability:mark_target']],
  ['class-feat:ranger:pinning-shot', attackAbilities['ability:pinning_shot']],
] as const;
const INITIAL = {
  fighter: ['ability:basic_attack', 'ability:guarded_strike'],
  ranger: ['ability:basic_attack', 'ability:high_shot'],
  mage: ['ability:basic_attack', 'ability:magic_missile'],
} as const satisfies Readonly<Record<HeroId, readonly AbilityId[]>>;
const BATTLE_PREVIEW_VERSION = 'local-class-feat-combat-preview-v1';

function sameScope(admitted: LocalScope | null, current: ClassFeatSaveContext): boolean {
  return admitted !== null && admitted.policy === CLASS_FEAT_PROGRESSION_VERSION && admitted.policy === current.policy &&
    (admitted.mode === 'local-dungeon' || admitted.mode === 'short-run') && admitted.mode === current.mode &&
    admitted.runId === current.runId && admitted.revision === current.revision;
}

function rangerAction(base: ContentCatalog, candidateId: string): AbilityId | null {
  const complete = RANGER_L2.every(([, expected]) => {
    const ability = Object.hasOwn(base.abilities, expected.id) && base.abilities[expected.id];
    if (!ability || ability.id !== expected.id || ability.owners.length !== 1 || ability.owners[0] !== 'ranger' ||
        ability.requiredLevel !== expected.requiredLevel ||
        ability.rangeMin !== expected.rangeMin || ability.rangeMax !== expected.rangeMax) return false;
    return ability.kind === 'markTarget' && expected.kind === 'markTarget'
      ? ability.target === expected.target && ability.duration === expected.duration && ability.accuracyBonus === expected.accuracyBonus
      : ability.kind === 'pinningShot' && expected.kind === 'pinningShot' &&
        ability.target === expected.target && ability.duration === expected.duration;
  });
  return complete ? RANGER_L2.find(([id]) => id === candidateId)?.[1].id ?? null : null;
}

function implementedAction(base: ContentCatalog, heroId: HeroId, candidateId: string): AbilityId | null {
  if (heroId === 'ranger') return rangerAction(base, candidateId);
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
  return complete ? FIGHTER_L2.find(([id]) => id === candidateId)?.[1].id ?? null : null;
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
  heroId: HeroId, candidateId: string): ReturnType<ClassFeatChoiceAuthority['admitOption']> {
  if (!sameScope(admission, context)) return 'inactive';
  return implementedAction(base, heroId, candidateId) ? 'admitted' : 'unimplemented';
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
  return projectBattle(admission, source, base);
}

/** Explicit synthetic mechanics witness only; never use this for normal battle admission. */
export function projectSyntheticFrostSnareBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog) {
  return projectBattle(admission, source, base, 'frost-snare');
}

/** Explicit synthetic mechanics witness only; the incomplete L4 tier cannot be chosen. */
export function projectSyntheticPowerAttackBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog) {
  return projectBattle(admission, source, base, 'power-attack');
}

/** Explicit synthetic mechanics witness only; the L4 choice authority remains closed. */
export function projectSyntheticTotalDefenseBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog) {
  return projectBattle(admission, source, base, 'total-defense');
}

function projectBattle(admission: BattleAdmission | null, source: BattleSource, base: ContentCatalog, synthetic?: SyntheticMechanic) {
  const { context } = source;
  if (!admission || !sameScope(admission, context) || !admission.checkpoint || admission.checkpoint !== source.checkpoint ||
      source.hasActiveBattle !== false || source.phase !== (context.mode === 'local-dungeon' ? 'ready' : 'preparation') ||
      Object.hasOwn(base, 'classFeatBattle') || ((synthetic === 'power-attack' || synthetic === 'total-defense') && context.mode !== 'local-dungeon')) return null;
  const saved = decodeClassFeatSave(source.featText, context);
  if (!saved.ok || !isDenseArray(source.party, HERO_IDS.length) || source.party.length !== HERO_IDS.length) return null;
  const party: ProgressHero[] = [];
  let projectedSynthetic = false;
  for (const [index, heroId] of HERO_IDS.entries()) {
    const hero = projectClassFeatHero(source.party[index], heroId, base);
    const ledger = saved.ledgers[index], initial: readonly AbilityId[] = INITIAL[heroId];
    if (!hero || hero.xp !== ledger.xp || !initial.every(id => hero.initialAbilities.includes(id))) return null;
    const learned = [...initial];
    for (const { candidateId } of ledger.picks) {
      const regularAction = implementedAction(base, heroId, candidateId);
      const witnessAction = synthetic === 'frost-snare' ? projectedFrostSnare(base, heroId, candidateId)
        : synthetic === 'power-attack' && heroId === 'fighter' && candidateId === 'class-feat:fighter:power-attack'
          ? POWER_ATTACK.id
          : synthetic === 'total-defense' && heroId === 'fighter' && candidateId === 'class-feat:fighter:total-defense'
            ? TOTAL_DEFENSE.id : null;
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
  if (synthetic && !projectedSynthetic) return null;
  const projected = projectProgression(party, base);
  const abilities = { ...projected.abilities };
  if (synthetic === 'power-attack') abilities[POWER_ATTACK.id] = POWER_ATTACK;
  if (synthetic === 'total-defense') abilities[TOTAL_DEFENSE.id] = TOTAL_DEFENSE;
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
  const version = synthetic === 'frost-snare' ? 'synthetic-frost-snare-combat-preview-v1'
    : synthetic === 'power-attack' ? POWER_ATTACK_PREVIEW : synthetic === 'total-defense' ? TOTAL_DEFENSE_PREVIEW : BATTLE_PREVIEW_VERSION;
  const catalog = Object.freeze({ ...projected, abilities: Object.freeze(abilities),
    // rulesContent incorporates this new-only tag. Even identical action sets
    // must not be accepted by legacy or by a different mode/run/revision.
    classFeatBattle: Object.freeze({ version, mode: context.mode, runId: context.runId, revision: context.revision }) });
  if (synthetic === 'power-attack') bindSyntheticPowerAttackCatalog(catalog);
  if (synthetic === 'total-defense') bindSyntheticTotalDefenseCatalog(catalog);
  return { catalog, party };
}
