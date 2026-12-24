import type { Command } from '../../src/domain/types';
import opening from '../fixtures/replays/ranked-dungeon-v2-vault.json';

// Follow the vault route without Second Wind. Mark the last enemy for
// Guarded Strike, then finish with the two surviving heroes.
const elite = opening.inputs[5].decisions! as Command[];
export const rangerElite = [
  ...elite.slice(0, 24).filter(d => d.type !== 'useAbility' || d.abilityId !== 'ability:second_wind'),
  { type: 'useAbility', unitId: 2, abilityId: 'ability:mark_target', target: { unitId: 5 } },
  ...elite.slice(25, 28),
  ...elite.slice(24, 28), ...elite.slice(24, 28), elite[24],
] satisfies Command[];
