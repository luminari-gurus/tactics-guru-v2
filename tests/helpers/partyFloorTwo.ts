import type { Command } from '../../src/domain/types';

// Floor two. Close on the hermit first, then take the southern route to the boss.
export const move = (unitId: number, x: number, y: number): Command => ({ type: 'move', unitId, to: { x, y } });
export const end = (unitId: number): Command => ({ type: 'endTurn', unitId });
export const attack = (unitId: number, abilityId: Extract<Command, { type: 'useAbility' }>['abilityId'], target: number): Command =>
  ({ type: 'useAbility', unitId, abilityId, target: { unitId: target } });
export const missile = (target: number) => attack(3, 'ability:magic_missile', target);
export const strike = (target: number) => attack(1, 'ability:guarded_strike', target);
export const shot = (target: number) => attack(2, 'ability:high_shot', target);
export const floorTwoElite = [
  move(3, 4, 7), missile(4), end(3), move(1, 5, 5), strike(4), end(1), move(2, 6, 5), shot(4), end(2),
  missile(4), end(3), strike(4), end(1), shot(4), end(2),
  missile(5), end(3), move(1, 7, 4), strike(5), end(1), attack(2, 'ability:basic_attack', 5), end(2), missile(5),
];
const melee = attack(2, 'ability:basic_attack', 4);
export const floorTwoBoss = [
  shot(5), end(2), move(3, 7, 8), missile(5), end(3), strike(4), end(1),
  shot(4), end(2), missile(4), end(3), move(1, 6, 7), strike(4), end(1),
  melee, end(2), missile(4), end(3), strike(4), end(1),
  melee, end(2), missile(4), end(3), strike(4), end(1), melee,
];
