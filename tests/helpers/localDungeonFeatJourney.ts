import { assert, expect } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import type { ContentCatalog } from '../../src/content/types';
import { runEnemyTurn } from '../../src/domain/ai';
import type { LocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { progressHero } from '../../src/domain/progression';
import { dispatch } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { walkWitness } from './dungeonFixtures';
import { playerDecision } from './playerPolicy';

export function approachLocalFeatEncounter(snapshot: LocalDungeonFeatSnapshot) {
  const path: number[] = [];
  const entry = walkWitness({ ...snapshot.world, party: snapshot.party.map(hero =>
    progressHero(hero.heroId, hero.xp, hero.hp, dungeonContent.catalog)) }, destination => path.push(destination));
  return { path, entry };
}

export function playLocalFeatEncounter(encounter: { initial: BattleState; catalog: ContentCatalog },
  decide: (state: BattleState, catalog: ContentCatalog, finishTargets: boolean) => Command = playerDecision) {
  const { catalog } = encounter;
  let state = encounter.initial;
  const commands: Command[] = [];
  for (let i=0; i<160 && state.outcome==='ongoing';i++) {
    const active = state.units.find(unit=>unit.id===state.initiative[state.activeIndex])!;
    if (active.side==='enemy') {
      const ai = runEnemyTurn(state,active.id,catalog); assert(ai.ok); state = ai.state;
    } else {
      const command=decide(state,catalog,true);
      const result=dispatch(state,command,catalog); assert(result.ok);
      commands.push(command); state = result.state;
    }
  }
  expect(state.outcome).not.toBe('ongoing');
  return {commands,state};
}
