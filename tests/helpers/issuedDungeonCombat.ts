import { openIssuedDungeonCombat } from '../../src/app/issuedDungeonCombat';
import type { DungeonSession } from '../../src/app/DungeonSession';
import { walkWitness } from './dungeonFixtures';

export function reachIssuedFighterTurn(session: DungeonSession) {
  const cells: number[] = [];
  walkWitness(session.snapshot, cell => cells.push(cell));
  const combat = openIssuedDungeonCombat(session, cells);
  if (!combat) return null;
  for (let i = 0; i < 40; i++) {
    const { side, defId, id: unitId } = combat.active;
    if (defId === 'fighter') {
      const command = { type: 'useAbility', unitId, abilityId: 'ability:second_wind', target: { unitId } } as const;
      return { combat, command };
    }
    if (!combat.act(side === 'enemy' ? undefined : { type: 'endTurn', unitId })) return null;
  }
  return null;
}
