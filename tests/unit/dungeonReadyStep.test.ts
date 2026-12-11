import { assert, expect, it } from 'vitest';
import { currentFloor, floorMap, freshLocalDungeon, planDungeonReadyStep, planDungeonStairArrival, stepDungeon,
  type DungeonState, type ExplorationCommand } from '../../src/domain/dungeon';
import { OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, VAULT_DUNGEON_SLOT } from '../../src/domain/dungeonEncounters';
import { neighbors, poiCell } from '../../src/domain/exploration';
import { atCell, atStairApproach, checkedDungeon, dungeonGroundPileFixture } from '../helpers/dungeonFixtures';

const makeCommand = ({id,depth,revision}:DungeonState,destination:number)=>({id,depth,revision,destination});
function worldOnly({id,depth,revision,encounterPolicy,phase,floors,ownership,stats}:DungeonState): Parameters<typeof planDungeonReadyStep>[0] {
  return {id,depth,revision,encounterPolicy,phase,floors,ownership,...(stats?{stats}:{})};
}

it('preflights on a party-free world and leaves invalid input and revision limits to the same boundaries',()=>{
  const state=freshLocalDungeon('ready-step-guards',73), world=worldOnly(state);
  const {descriptor,position,exploration}=currentFloor(state), map=floorMap(descriptor);
  const cell=neighbors(position,map.width,map.height).find(next=>map.cells[next] &&
    !exploration.pois.some(p=>poiCell(p,map.width)===next));
  assert(cell!==undefined);
  const intent=makeCommand(state,cell), extra={...intent,extra:true};
  for(const [phase,command,reason] of [
    ['ready',extra,'invalidCommand'],
    ['reward',{...intent,revision:-1},'staleBoundary'],
    ['ready',{...intent,id:'wrong'},'staleBoundary'],
    ['ready',{...intent,depth:2},'staleBoundary'],
    ['reward',intent,'wrongPhase'],
    ['ready',{...intent,destination:-1},'blockedStep'],
  ] as const) {
    const input={...world,phase};
    expect(planDungeonReadyStep(input,command)).toEqual({ok:false,reason});
    expect(stepDungeon({...state,phase},command)).toEqual({ok:false,reason});
  }
  const max={...state,revision:Number.MAX_SAFE_INTEGER}, atLimit=makeCommand(max,cell);
  expect(planDungeonReadyStep(worldOnly(max),atLimit)).toMatchObject({ok:true,kind:'walk'});
  expect(stepDungeon(max,atLimit)).toEqual({ok:false,reason:'resourceLimit'});
});

it('plans one ordinary visit and enemy tick, keeping the vault stationary and the legacy result exact',()=>{
  const state=freshLocalDungeon('ready-step-walk',73,undefined,OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY), world=worldOnly(state);
  const before=structuredClone(world), floor=currentFloor(state), map=floorMap(floor.descriptor);
  const occupied=floor.exploration.pois.map(poi=>poiCell(poi,map.width));
  const target=neighbors(floor.position,map.width,map.height).find(cell=>map.cells[cell]&&!occupied.includes(cell));
  assert(target!==undefined);
  const intent=makeCommand(state,target), planned=planDungeonReadyStep(world,intent);
  assert(planned.ok && planned.kind==='walk');
  const next=planned.patch.floors[0];
  expect(next.position).toBe(target);
  expect(next.exploration.visited).toContain(target);
  expect(next.exploration.movement?.step).toBe(1);
  expect(next.exploration.movement?.rng).not.toEqual(floor.exploration.movement?.rng);
  expect(next.exploration.pois[VAULT_DUNGEON_SLOT]).toEqual(floor.exploration.pois[VAULT_DUNGEON_SLOT]);
  expect(planned.patch.stats?.movesTaken).toBe(1);
  expect(planned.patch).not.toHaveProperty('party');
  expect(planned.patch).not.toHaveProperty('activeBattle');
  expect(planned.patch).not.toHaveProperty('revision');
  expect(world).toEqual(before);
  expect(planDungeonReadyStep(world,intent)).toEqual(planned);
  expect(stepDungeon(state,intent)).toEqual({ok:true,state:{...state,...planned.patch,revision:state.revision+1}});
});

it('returns only the interrupted live vault contact; the original wrapper alone starts the battle',()=>{
  const start=freshLocalDungeon('ready-step-contact',73,undefined,OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY);
  const floor=currentFloor(start), map=floorMap(floor.descriptor);
  const cells=floor.exploration.pois.map(poi=>poiCell(poi,map.width)), contact=cells[VAULT_DUNGEON_SLOT];
  const origin=neighbors(contact,map.width,map.height).find(cell=>map.cells[cell]&&!cells.includes(cell));
  assert(origin!==undefined);
  const state=atCell(start,origin), world=worldOnly(state), before=structuredClone(world);
  const intent=makeCommand(state,contact), entry={origin,contact,slot:VAULT_DUNGEON_SLOT};
  expect(planDungeonReadyStep(world,intent)).toEqual({ok:true,kind:'contact',entry});
  expect(world).toEqual(before);
  const battle=checkedDungeon(stepDungeon(state,intent));
  expect(battle.encounterEntry).toEqual(entry);
  expect(battle.activeBattle).not.toBeNull();
  expect(currentFloor(battle).position).toBe(origin);
  const {active:_,...newExploration}=currentFloor(battle).exploration;
  const {active:__,...current}=currentFloor(state).exploration;
  expect(newExploration).toEqual(current);
  expect(battle.stats).toEqual(state.stats);
  expect(battle.ownership).toEqual(state.ownership);
});

it('plans ground pickup, treats locked stairs as a walk, and leaves round-trip travel to the old wrapper',()=>{
  const locked=atStairApproach(freshLocalDungeon('ready-step-locked',73));
  const lockedStairs=currentFloor(locked).descriptor.downstairs;
  expect(planDungeonReadyStep(worldOnly(locked),makeCommand(locked,lockedStairs))).toMatchObject({ok:true,kind:'walk'});
  expect(checkedDungeon(stepDungeon(locked,makeCommand(locked,lockedStairs))).depth).toBe(1);

  const source=dungeonGroundPileFixture(13), floor=currentFloor(source);
  assert(floor.loot?.length);
  const takeIntent=makeCommand(source,floor.loot[0].cell), take=planDungeonReadyStep(worldOnly(source),takeIntent);
  assert(take.ok && take.kind==='walk');
  expect(take.patch.ownership).not.toEqual(source.ownership);
  expect(take.patch.floors[0]).toMatchObject({loot:floor.loot.map(item=>({...item,remaining:0}))});
  expect(take.patch.floors[0].exploration.movement).toEqual(floor.exploration.movement);
  const collected=checkedDungeon(stepDungeon(source,takeIntent));
  expect(collected.ownership).toEqual(take.patch.ownership);
  expect(floor.loot.every(item=>item.remaining===1)).toBe(true);

  const state=atStairApproach(collected), world=worldOnly(state), before=structuredClone(world);
  const destination=currentFloor(state).descriptor.downstairs, intent=makeCommand(state,destination);
  const down=planDungeonReadyStep(world,intent);
  assert(down.ok && down.kind==='stairs' && down.direction==='descend');
  expect(down.patch.floors).toHaveLength(1);
  expect(down.patch.floors[0].position).toBe(destination);
  expect(down.patch.ownership).toEqual(collected.ownership);
  expect(world).toEqual(before);
  const arrival=planDungeonStairArrival({...world,...down.patch,seed:state.seed},down.direction,state.revision);
  assert(arrival.ok);
  const traveled=checkedDungeon(stepDungeon(state,intent));
  expect(traveled).toEqual({...state,...down.patch,...arrival.patch,revision:state.revision+1});
  expect(down.patch).not.toHaveProperty('stats');
  expect(traveled).not.toHaveProperty('stats');
  expect(traveled.floors[0]).toEqual(down.patch.floors[0]);

  const returning=atStairApproach(traveled,'ascend');
  const upCommand:ExplorationCommand=makeCommand(returning,currentFloor(returning).descriptor.upstairs);
  const up=planDungeonReadyStep(worldOnly(returning),upCommand);
  assert(up.ok && up.kind==='stairs' && up.direction==='ascend');
  expect(up.patch.floors).toHaveLength(2);
  expect(checkedDungeon(stepDungeon(returning,upCommand))).toMatchObject({depth:1,revision:returning.revision+1,ownership:up.patch.ownership});
});
