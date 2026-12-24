import type { Command } from '../../src/domain/types';
import opening from '../fixtures/replays/ranked-dungeon-v2-vault.json';

// Skip Second Wind, step back into snare range, then close in with
// Ranger and Fighter after the turtle catches the Mage.
const elite = opening.inputs[5].decisions! as Command[];
export const mageElite = [
  ...elite.slice(0, 21).filter(d => d.type !== 'useAbility' || d.abilityId !== 'ability:second_wind'),
  { type: 'move', unitId: 3, to: { x: 4, y: 9 } },
  { type: 'useAbility', unitId: 3, abilityId: 'ability:frost_snare', target: { unitId: 5 } },
  ...elite.slice(22, 28),
  { type: 'useAbility', unitId: 3, abilityId: 'ability:magic_missile', target: { unitId: 5 } },
  elite[22], ...elite.slice(24, 28),
  { type: 'move', unitId: 2, to: { x: 8, y: 7 } }, elite[24], elite[25],
  { type: 'move', unitId: 1, to: { x: 5, y: 8 } }, elite[26], elite[27], elite[24],
] satisfies Command[];
