import type { ContentCatalog } from '../../src/content/types';
import { projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { HASTE, HASTE_CANDIDATE } from '../../src/domain/haste';
import { dispatch } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { authored, witness } from './fireballBattle';

const mapId = 'map:forest_ruins', seed = 1;

/** Trees on two sides and goblins on the other two leave the Fighter at (2, 2) nowhere to go. */
function boxedIn(): ContentCatalog {
  const base = authored({ terrain: (x, y) => (x === 1 && y === 2) || (x === 2 && y === 1) ? 'forest' : 'grass' });
  const map = base.maps[mapId], beside: Record<number, { x: number; y: number }> = { 4: { x: 3, y: 2 }, 5: { x: 2, y: 3 } };
  return { ...base, maps: { ...base.maps, [mapId]: { ...map, spawns: map.spawns.map(spawn => ({ ...spawn, ...beside[spawn.id] })) } } };
}

/** The boxed-in Fighter's first hasted turn, after its basic attack. The Haste strike is still ready. */
export function boxedInHasteStrike() {
  const { admission, source } = witness(HASTE_CANDIDATE);
  const projected = projectClassFeatBattle(admission, source, boxedIn());
  if (!projected) throw Error('Haste was not issued');
  const { catalog, party } = projected;
  const initial = initializeDungeonBattle(mapId, seed, catalog, party, { consumables: [], equipment: [], assignments: [] }, false);
  if (!initial) throw Error('Invalid Haste battle');
  let state: BattleState = initial;
  const use = (command: Command) => {
    const result = dispatch(state, command, catalog);
    if (!result.ok) throw Error(`Haste fixture rejected ${command.type}: ${result.reason}`);
    state = result.state;
  };
  const active = () => state.initiative[state.activeIndex];
  const waitFor = (unitId: number) => {
    for (let turns = 0; active() !== unitId; turns++) {
      if (turns > state.units.length) throw Error(`Unit ${unitId} never became active`);
      use({ type: 'endTurn', unitId: active() });
    }
  };
  waitFor(3);
  use({ type: 'useAbility', unitId: 3, abilityId: HASTE.id, target: { unitId: 1 } });
  waitFor(1);
  use({ type: 'useAbility', unitId: 1, abilityId: 'ability:basic_attack', target: { unitId: 4 } });
  return { catalog, state };
}
