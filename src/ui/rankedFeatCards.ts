import { POINT_BLANK_SHOT } from '../domain/pointBlankShot';
import type { FeatPickerCard } from './featPickerState';
import { fighterFirstFeatCards } from './fighterFirstFeatCards';

// Only choices supported by productionRoster have a card here.
export const rankedFeatCards: Readonly<Record<string, Omit<FeatPickerCard, 'id' | 'label' | 'tier'>>> = Object.freeze({
  ...fighterFirstFeatCards,
  'class-feat:fighter:power-attack': {
    effect:'Trade 2 accuracy for 2 extra damage on this strike.',
    kind:'Active', timing:'One action.', targeting:'One adjacent living enemy in line of sight.', limits:'Melee only.',
  },
  'class-feat:fighter:total-defense': {
    effect:'Gain +4 dodge AC until your next turn.',
    kind:'Active', timing:'One action.', targeting:'Fighter only.', limits:'Uses your action instead of attacking.',
  },
  'class-feat:fighter:cleave': {
    effect:'After defeating an enemy with a melee strike, repeat that strike against another adjacent enemy.',
    kind:'Passive', timing:'Automatic on a killing blow.', targeting:'Lowest-ID legal adjacent enemy.', limits:'One extra strike. No chaining.',
  },
  'class-feat:fighter:driving-bash': {
    effect:'Push an enemy one tile away without damage. Both roll d20 + Power. You must beat their total.',
    kind:'Active', timing:'One action.', targeting:'One adjacent enemy.', limits:'Requires a legal landing tile. Ties resist.',
  },
  'class-feat:mage:false-life': {
    effect:'Gain 1d10 temporary HP plus your Mage level (up to +10).',
    kind:'Active', timing:'One action.', targeting:'Mage only.', limits:'Once per battle. Remaining temporary HP expires after combat.',
  },
  'class-feat:mage:scorching-ray': {
    effect:'Make a ranged attack for 4d6 fire damage on a hit.',
    kind:'Active', timing:'One action.', targeting:'One living enemy 1–4 tiles away in line of sight.', limits:'Once per battle.',
  },
  'class-feat:mage:shield': {
    effect:'Gain +4 shield armor class and block Magic Missile until the start of your second subsequent turn.',
    kind:'Active', timing:'One action.', targeting:'Mage only.', limits:'Once per battle; does not stack.',
  },
  'class-feat:ranger:mark-target': {
    effect:'The next player attack roll against this enemy gains +2 accuracy and consumes the mark, even on a miss.',
    kind:'Active', timing:'One action.', targeting:'One living enemy 2–5 tiles away in line of sight.', limits:'Does not affect automatic hits.',
  },
  'class-feat:ranger:pinning-shot': {
    effect:'Stop the enemy’s ordinary movement until its next turn ends.',
    kind:'Active', timing:'One action.', targeting:'One living enemy 2–5 tiles away in line of sight.', limits:'No damage; the enemy can still attack.',
  },
  'class-feat:ranger:manyshot': {
    effect:'Fire two arrows at one enemy using a single attack roll at −4 accuracy.',
    kind:'Active', timing:'One action. Keeps movement.', targeting:'One enemy 2–3 tiles away in line of sight.',
    limits:'Only the first arrow can deal critical damage.',
  },
  'class-feat:ranger:rapid-shot': {
    effect:'Fire two arrows at one enemy with −2 accuracy per roll. The second arrow stops if the first defeats the target.',
    kind:'Active', timing:'Uses movement and action.', targeting:'One living enemy 2–5 tiles away in line of sight.', limits:'Use before moving.',
  },
  [POINT_BLANK_SHOT.id]: {
    effect:'Gain +1 accuracy and +1 damage per arrow on approved bow shots 2–3 tiles away.',
    kind:'Passive', timing:'Automatic on qualifying bow attacks.', targeting:'Nearby living enemies.', limits:'Does not change minimum range or line of sight.',
  },
  'class-feat:mage:frost-snare': {
    effect:'Stop the enemy’s ordinary movement until its next turn ends.',
    kind:'Active', timing:'One action.', targeting:'One living enemy 2–4 tiles away in line of sight.', limits:'No damage; the enemy can still attack.',
  },
});
