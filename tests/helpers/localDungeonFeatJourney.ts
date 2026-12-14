import { assert, expect } from 'vitest';
import { HERO_PROGRESSION } from '../../src/content/progression';
import { dungeonContent } from '../../src/content/dungeon';
import type { ContentCatalog } from '../../src/content/types';
import { runEnemyTurn } from '../../src/domain/ai';
import { clearedDungeonSlots, floorMap, stepDungeon, type DungeonState } from '../../src/domain/dungeon';
import { neighbors, poiCell } from '../../src/domain/exploration';
import type { LocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { progressHero } from '../../src/domain/progression';
import { dispatch } from '../../src/domain/turns';
import type { BattleEvent, BattleState, Command } from '../../src/domain/types';
import { walkWitness } from './dungeonFixtures';
import { playerDecision } from './playerPolicy';

function overworld(snapshot: LocalDungeonFeatSnapshot): DungeonState {
  return { ...snapshot.world, party: snapshot.party.map(hero=>{
    const xp=Math.min(hero.xp,HERO_PROGRESSION.thresholds[4]);
    const {maxHp}=progressHero(hero.heroId,xp,0,dungeonContent.catalog);
    // Route planning uses the legacy stat reader, never the real battle roster.
    return progressHero(hero.heroId,xp,Math.min(hero.hp,maxHp),dungeonContent.catalog);
  }) };
}

export function approachLocalFeatEncounter(snapshot: LocalDungeonFeatSnapshot) {
  const path: number[] = [];
  const entry = walkWitness(overworld(snapshot), destination => path.push(destination));
  return { path, entry };
}

/** Test route planning only. Every chosen step is independently replayed by the encounter owner. */
export function descendLocalFeatJourney(snapshot: LocalDungeonFeatSnapshot) {
  let state=overworld(snapshot);
  const floor=state.floors[state.depth-1], map=floorMap(floor.descriptor), goal=floor.descriptor.downstairs;
  const blocked=new Set(floor.exploration.pois.filter(p=>!clearedDungeonSlots(floor).includes(p.encounterSlot)).map(p=>poiCell(p,map.width)));
  const queue=[floor.position], parent=new Map<number,number>([[floor.position,floor.position]]);
  for(let index=0;index<queue.length&&!parent.has(goal);index++) {
    const from=queue[index];
    for (const cell of neighbors(from,map.width,map.height)) if (map.cells[cell] && !blocked.has(cell) && !parent.has(cell)) {
      parent.set(cell,from);
      queue.push(cell);
    }
  }
  assert(parent.has(goal));
  const path:number[]=[];
  for(let cell=goal;cell!==floor.position;cell=parent.get(cell)!) path.unshift(cell);
  assert(path.length);
  for(const destination of path) {
    const moved=stepDungeon(state,{id:state.id,depth:state.depth,revision:state.revision,destination});
    assert(moved.ok && moved.state.phase==='ready');
    state=moved.state;
  }
  assert(state.depth===snapshot.world.depth+1 && state.phase==='ready' && !state.activeBattle && !state.battlefield);
  const {party:_,...world}=state;
  return {path,snapshot:{...snapshot,world:{...world,phase:'ready',activeBattle:null,battlefield:null}} satisfies LocalDungeonFeatSnapshot};
}

export function playLocalFeatEncounter(encounter: { initial: BattleState; catalog: ContentCatalog },
  decide: (state: BattleState, catalog: ContentCatalog, finishTargets: boolean) => Command = playerDecision,
  onPlayerEvents?: (events: readonly BattleEvent[]) => void) {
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
      onPlayerEvents?.(result.events);
      commands.push(command); state = result.state;
    }
  }
  expect(state.outcome).not.toBe('ongoing');
  return {commands,state};
}
