import type { AbilityId, Ability } from './types.ts';
import { GUARDED_STRIKE_TRADEOFF } from './constants.ts';

// Baseline ranges/damage: docs/tech_design.phaser4.draft.md §6.2.
// Guarded Strike uses a fixed Combat Expertise-inspired tradeoff; Magic Missile uses the 3.5E automatic-hit damage rules.
export const shieldBash = {
  id: 'ability:shield_bash', kind: 'shieldBash', owners: ['hobgoblin_warrior'],
  rangeMin: 1, rangeMax: 1, baseDamage: 2, uphillDamage: 0,
} as const satisfies Ability;

export const recklessCharge = {
  id: 'ability:reckless_charge', kind: 'recklessCharge', owners: ['orc_berserker'],
  rangeMin: 1, rangeMax: 1, baseDamage: 6, uphillDamage: 0, minSteps: 3,
} as const satisfies Ability;

export const boneArrow = {
  id: 'ability:bone_arrow', kind: 'attack', owners: ['skeleton_archer'],
  rangeMin: 2, rangeMax: 4, baseDamage: 2, uphillDamage: 0, damageType: 'piercing',
} as const satisfies Ability;

export const attackAbilities = {
  'ability:basic_attack': { id: 'ability:basic_attack', kind: 'attack', owners: ['fighter', 'ranger', 'mage', 'goblin_grunt', 'goblin_shaman'],
    rangeMin: 1, rangeMax: 1, baseDamage: 2, uphillDamage: 0 },
  'ability:shortbow_shot': { id: 'ability:shortbow_shot', kind: 'attack', owners: ['goblin_archer'],
    rangeMin: 2, rangeMax: 4, baseDamage: 2, uphillDamage: 0 },
  'ability:high_shot': { id: 'ability:high_shot', kind: 'attack', owners: ['ranger'],
    rangeMin: 2, rangeMax: 5, baseDamage: 2, uphillDamage: 2 },
  'ability:guarded_strike': { id: 'ability:guarded_strike', kind: 'guardedAttack', owners: ['fighter'],
    rangeMin: 1, rangeMax: 1, baseDamage: 2, uphillDamage: 0, ...GUARDED_STRIKE_TRADEOFF },
  'ability:magic_missile': { id: 'ability:magic_missile', kind: 'magicMissile', owners: ['mage'], casterLevel: 1, rangeMin: 1, rangeMax: 5 },
  'ability:second_wind': { id: 'ability:second_wind', kind: 'secondWind', owners: ['fighter'], requiredLevel: 2,
    rangeMin: 0, rangeMax: 0, target: 'self', healBase: 4, usesPerBattle: 1 },
  'ability:taunt': { id: 'ability:taunt', kind: 'taunt', owners: ['fighter'], requiredLevel: 3,
    rangeMin: 1, rangeMax: 1, target: 'hostile', duration: 'targetTurnEnd' },
  'ability:mark_target': { id: 'ability:mark_target', kind: 'markTarget', owners: ['ranger'], requiredLevel: 2,
    rangeMin: 2, rangeMax: 5, target: 'hostile', accuracyBonus: 2, duration: 'nextPlayerAttackRoll' },
  'ability:pinning_shot': { id: 'ability:pinning_shot', kind: 'pinningShot', owners: ['ranger'], requiredLevel: 3,
    rangeMin: 2, rangeMax: 5, target: 'hostile', duration: 'targetTurnEnd' },
  'ability:frost_snare': { id: 'ability:frost_snare', kind: 'frostSnare', owners: ['mage'], requiredLevel: 3,
    rangeMin: 2, rangeMax: 4, target: 'hostile', duration: 'targetTurnEnd' },
  'ability:weakening_hex': { id: 'ability:weakening_hex', kind: 'weakeningHex', owners: ['goblin_shaman'],
    rangeMin: 2, rangeMax: 4, target: 'hostile', duration: 'targetTurnEnd', accuracyPenalty: 2 },
  'ability:heal_goblin': { id: 'ability:heal_goblin', kind: 'healGoblin', owners: ['goblin_shaman'],
    rangeMin: 1, rangeMax: 4, target: 'allied', healAmount: 4, targetFilter: 'livingInjuredGoblin' },
} as const satisfies Readonly<Record<AbilityId, Ability>>;
