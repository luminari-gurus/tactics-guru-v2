import type { FeatPickerCard } from './featPickerState';

export const fighterFirstFeatCards: Readonly<Record<string, Omit<FeatPickerCard, 'id' | 'label' | 'tier'>>> = {
  'class-feat:fighter:second-wind': {
    effect:'Restore up to 4 + your power in missing HP.',
    kind:'Active', timing:'One action.', targeting:'Fighter only.', limits:'Once per battle; cannot revive.',
  },
  'class-feat:fighter:taunt': {
    effect:'An enemy must target the Fighter with hostile actions until its next turn ends.',
    kind:'Active', timing:'One action.', targeting:'One adjacent living enemy in line of sight.', limits:'No damage or movement block.',
  },
};
