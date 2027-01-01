import { rankedFeatCards } from './rankedFeatCards';
import { CONE_OF_COLD_RULES, CONE_OF_COLD_CANDIDATE } from '../domain/coneOfCold';
import { DIMENSION_DOOR, DIMENSION_DOOR_CANDIDATE } from '../domain/dimensionDoor';
import { FAR_SHOT_CANDIDATE } from '../domain/farShot';
import { CURE_LIGHT_WOUNDS_CANDIDATE } from '../domain/cureLightWounds';
import { ICE_STORM_CANDIDATE } from '../domain/iceStorm';
import { SOLID_FOG_CANDIDATE } from '../domain/solidFog';
import { FIREBALL, FIREBALL_CANDIDATE } from '../domain/fireball';
import { HASTE, HASTE_CANDIDATE } from '../domain/haste';
import { BARKSKIN_CANDIDATE } from '../domain/barkskin';
import { SPIKE_GROWTH_CANDIDATE } from '../domain/spikeGrowth';
import { IMPROVED_CRITICAL } from '../domain/improvedCritical';
import { SPRING_ATTACK_CANDIDATE } from '../domain/springAttackScope';
import { CLEAVE_CANDIDATE } from '../domain/cleave';
import { DRIVING_BASH_CANDIDATE } from '../domain/drivingBash';
import { ENTANGLE_CANDIDATE } from '../domain/entangle';
import { MANYSHOT_CANDIDATE } from '../domain/manyshot';
import { RAPID_SHOT_CANDIDATE } from '../domain/rapidShot';
import { FALSE_LIFE_CANDIDATE } from '../domain/falseLife';
import { SCORCHING_RAY_CANDIDATE } from '../domain/scorchingRay';
import { TRIPPING_STRIKE_CANDIDATE } from '../domain/trippingStrike';
import { WEAPON_SPECIALIZATION } from '../domain/weaponSpecialization';
import type { FeatPickerCard } from './featPickerState';

export const weaponSpecializationDetails = {
  effect:`Add +${WEAPON_SPECIALIZATION.damageBonus} damage to Fighter sword hits before critical and physical modifiers.`,
  targeting:'Basic Attack, Guarded Strike and learned Power Attack, including qualifying Cleave follow-ups if learned.',
  limits:'Does not change accuracy or apply to spells or control actions.',
};

export const fighterL10Cards: Readonly<Record<string, Omit<FeatPickerCard, 'id' | 'label' | 'tier'>>> = Object.freeze({
  [IMPROVED_CRITICAL.id]:{
    effect:'Your sword critical range expands to natural 19–20.',
    kind:'Passive', timing:'On a sword attack.',
    targeting:'Basic Attack, Guarded Strike, and learned Power Attack, including qualifying follow-ups.',
    limits:'A natural 19 must still hit. No change to critical damage, spells, or shield attacks.',
  },
  [SPRING_ATTACK_CANDIDATE]:{
    effect:'Move in, make one basic sword attack, then retreat.',
    kind:'Active', timing:'Uses your action and movement, even on a miss.',
    targeting:'One adjacent enemy at the approach tile.',
    limits:'Once per encounter. Both legs use one shared movement budget.',
  },
});
export const fighterL10Name=(id:string)=>id===IMPROVED_CRITICAL.id?'Improved Critical':'Spring Attack';

export const rangerL10Cards: Readonly<Record<string, Omit<FeatPickerCard, 'id' | 'label' | 'tier'>>> = Object.freeze({
  [FAR_SHOT_CANDIDATE]:{
    effect:'Extend High Shot’s maximum range from five to six tiles.', kind:'Passive', timing:'Whenever you use High Shot.',
    targeting:'A hostile target in clear line of sight.', limits:'Does not extend other attacks or change accuracy or damage.',
  },
  [CURE_LIGHT_WOUNDS_CANDIDATE]:{
    effect:'Restore 1d8 + 5 HP, capped at the target’s maximum HP.', kind:'Active',
    timing:'One action, once per encounter. Keeps any unused move.',
    targeting:'Wounded self or a wounded living ally one tile away in clear line of sight.', limits:'Does not revive.',
  },
});
export const rangerL10Name=(id:string)=>id===FAR_SHOT_CANDIDATE?'Far Shot':'Cure Light Wounds';
export const mageL10Cards: Readonly<Record<string,Omit<FeatPickerCard,'id'|'label'|'tier'>>>=Object.freeze({
  [CONE_OF_COLD_CANDIDATE]: {
    kind:'Active', effect:'One shared 6d6 cold roll. Each target gets a Reflex save for half.',
    targeting:`Terrain-clipped cone in a cardinal direction; hits allies and enemies, not the caster. Reflex DC ${CONE_OF_COLD_RULES.dc}.`,
    timing:'One action; keeps unused movement.', limits:'Once per encounter. Does not leave ice behind.',
  },
  [DIMENSION_DOOR_CANDIDATE]: {
    kind:'Active', effect:'Teleport only the Mage; casting ends the turn.',
    targeting:`An empty walkable tile up to ${DIMENSION_DOOR.rangeMax} tiles away in line of sight.`,
    timing:'One action. A prior move is allowed, but no move or cast follows the teleport.', limits:'Once per encounter.',
  },
});
export const mageL10Name=(id:string)=>id===CONE_OF_COLD_CANDIDATE?'Cone of Cold':'Dimension Door';


export const previewCards: Readonly<Record<string, Omit<FeatPickerCard, 'id' | 'label' | 'tier'>>> = Object.freeze({
  ...rankedFeatCards,
  'class-feat:fighter:power-attack': {
    effect:'Trade −2 accuracy for +2 melee damage on one strike.',
    kind:'Active', timing:'One action.', targeting:'One adjacent living enemy.', limits:'The penalty applies before the roll.',
  },
  'class-feat:fighter:total-defense': {
    effect:'Gain +4 dodge armor class until your next turn starts.',
    kind:'Active', timing:'One action.', targeting:'Fighter only.', limits:'Does not stack with Guarded Strike or prevent automatic hits.',
  },
  [CLEAVE_CANDIDATE]: {
    effect:'After you defeat an enemy with a melee strike, make the same strike against another reachable enemy.',
    kind:'Passive', timing:'Automatic after a qualifying defeat; no extra action.',
    targeting:'One reachable adjacent enemy chosen by the game.', limits:'Basic Attack, Guarded Strike or learned Power Attack only; no chain.',
  },
  [DRIVING_BASH_CANDIDATE]: {
    effect:'Both sides roll d20 + their own Power. If you beat your target, push it one tile directly away.',
    kind:'Active', timing:'One action for a legal attempt, even if resisted.',
    targeting:'One adjacent living enemy with a safe, empty landing tile.', limits:'Deals no damage. Ties resist.',
  },
  [WEAPON_SPECIALIZATION.id]: {
    ...weaponSpecializationDetails,
    kind:'Passive', timing:'Automatic; no action or extra roll.',
  },
  [TRIPPING_STRIKE_CANDIDATE]: {
    effect:'Win an opposed roll to knock the target Prone: −4 AC against melee until it spends its next move standing up.',
    kind:'Active', timing:'One action, once per battle. A legal attempt spends the use even if resisted.',
    targeting:'One adjacent living enemy in line of sight. Debuff-immune enemies cannot be tripped.',
    limits:'Your Power vs the better of its Power or Dexterity. Ties resist. No damage.',
  },
  [RAPID_SHOT_CANDIDATE]: {
    effect:'Fire two arrows with separate attack rolls at −2 accuracy each.',
    kind:'Active', timing:'Uses both movement and action; you cannot move first.',
    targeting:'One living enemy 2–5 tiles away in line of sight.', limits:'Stops if the first arrow defeats the target.',
  },
  [MANYSHOT_CANDIDATE]: {
    effect:'Fire two arrows with one attack roll at −4 accuracy. Only the first arrow can deal critical damage.',
    kind:'Active', timing:'One action; normal movement is still available.',
    targeting:'One living enemy 2–3 tiles away in line of sight.',
  },
  [ENTANGLE_CANDIDATE]: {
    effect:'Each affected creature rolls a Dexterity save (DC 12). Failure blocks movement; success halves it until that creature ends its turn.',
    kind:'Active', timing:'One action, once per battle.',
    targeting:'Visible vegetated ground 1–4 tiles away and its vegetated cardinal neighbors. Can affect allies and the caster.',
    limits:'Requires vegetation. Dry battlefields, including generated deserts without grass, may offer no legal cast.',
  },
  [BARKSKIN_CANDIDATE]: {
    effect:'Give +2 natural armor class for the rest of the battle.',
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:'The Ranger or one cardinal-adjacent living ally in line of sight.',
    limits:'Stacks with Shield and other armor bonuses, but it does not stop automatic hits such as Magic Missile.',
  },
  [SPIKE_GROWTH_CANDIDATE]: {
    effect:'Mark grass for two rounds. Each tile voluntarily entered deals 1d4 piercing damage; a failed Dexterity save (DC 12) halves the mover’s next move.',
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:'Visible grass 1–4 tiles away and its eligible cardinal neighbors. Allies, enemies and the caster can all be hurt.',
    limits:'Dry battlefields may offer no legal cast. Standing still or being pushed does not trigger the spikes.',
  },
  [ICE_STORM_CANDIDATE]: {
    effect:'Deal 3d6 bludgeoning plus 2d6 cold to all living creatures in the cross. No save. Entering the affected tiles costs double movement for one round; no repeat damage.',
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:'Visible ground 1–5 tiles away and its cardinal neighbors, clipped by walls and void.',
    limits:'Can harm allies and the caster. The terrain effect ends at the caster’s next initiative slot.',
  },
  [SOLID_FOG_CANDIDATE]: {
    effect:'A stationary cloud. Entering fog costs double movement and it blocks sight beyond adjacent tiles. Affects both sides and deals no damage.',
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:'Visible ground 1–5 tiles away and its cardinal neighbors, clipped by walls and void.',
    limits:'Expires at the caster’s initiative two rounds later. Adjacent targeting still follows ordinary terrain rules.',
  },
  [FIREBALL_CANDIDATE]: {
    effect:`Roll ${FIREBALL.damageDice}d${FIREBALL.damageDie} fire for all creatures in the blast. Each affected creature makes a Dexterity save (DC ${FIREBALL.dc}) for half damage.`,
    kind:'Active', timing:'One action, once per battle. Keeps normal movement.',
    targeting:`Visible ground ${FIREBALL.rangeMin}–${FIREBALL.rangeMax} tiles away; the blast spreads up to ${FIREBALL.radius} tiles, blocked by walls.`,
    limits:'Can harm allies and the caster. Review the affected tiles and creatures before confirming.',
  },
  [HASTE_CANDIDATE]: {
    effect:`Give +${HASTE.movementBonus} movement, +${HASTE.attackBonus} to attack rolls and +${HASTE.armorBonus} AC for the recipient’s next ${HASTE.turns} turns.`,
    kind:'Active', timing:'One action, once per battle. Keeps the Mage’s movement when cast.',
    targeting:`The Mage or one living ally up to ${HASTE.rangeMax} tiles away in line of sight.`,
    limits:'After a basic attack, give up unused movement for a second basic attack. No additional spells or specials.',
  },
  [SCORCHING_RAY_CANDIDATE]: {
    effect:'Deal 4d6 fire damage on a hit, doubled on a critical.',
    kind:'Active', timing:'One action, once per battle. A miss spends the cast.',
    targeting:'One living enemy 1–4 tiles away in line of sight. Rolls against normal armor class.',
  },
  [FALSE_LIFE_CANDIDATE]: {
    effect:'Gain 1d10 + Mage level temporary HP (level bonus capped at +10). Absorbs damage before normal HP.',
    kind:'Active', timing:'One action, once per battle.', targeting:'Mage only.',
    limits:'Temporary HP cannot be healed. It lasts until depleted or the battle ends.',
  },
});
export function passiveDetail(name: string, card: Pick<FeatPickerCard, 'effect' | 'targeting' | 'limits'>) {
  return [name + ':', card.effect, card.targeting, card.limits].filter(Boolean).join(' ');
}
