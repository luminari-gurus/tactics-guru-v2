import type { ItemDef } from '../content/itemTypes';

export const itemEffectText = (def: ItemDef) => def.effect.kind === 'restoreHp' ? `Restore ${def.effect.amount} HP` :
  def.effect.kind === 'revive' ? `Revive a fallen hero at ${def.effect.percent}% HP (rounded down, minimum 1)` :
    `+${def.effect.amount} ${def.effect.stat === 'armorClass' ? 'armor class' : 'accuracy'}`;
