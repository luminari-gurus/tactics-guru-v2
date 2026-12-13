import { assert, expect, it } from 'vitest';
import type { ContentCatalog, TerrainId } from '../../src/content/types';
import { RULE_BOUNDS } from '../../src/domain/constants';
import { iceStormActive, iceStormCells, iceStormEntryCost, planIceStorm, rollIceStorm } from '../../src/domain/iceStorm';
import { rollDie, seedRng } from '../../src/domain/rng';
import type { UnitState } from '../../src/domain/types';
import { runContext } from '../helpers/runItemFixtures';

const mapId = 'map:forest_ruins';
const xy = (x:number,y:number) => ({x,y});
function fixture(terrain: (x:number,y:number)=>TerrainId = ()=>'grass'): ContentCatalog {
  const base = runContext.catalog, map = base.maps[mapId];
  return {...base, maps:{...base.maps,[mapId]:{...map,cells:map.cells.map(tile =>
    ({...tile,terrainId:terrain(tile.x,tile.y)}))}},
    enemies:{...base.enemies,goblin_grunt:{...base.enemies.goblin_grunt,damageTraits:{bludgeoning:'resistant'}}},
    heroes:{...base.heroes,fighter:{...base.heroes.fighter,damageTraits:{bludgeoning:'vulnerable'}}}};
}
const catalog = fixture(), center = xy(2,2);
const mage: UnitState = {id:1,side:'player',defId:'mage',cell:xy(1,2),hp:1,falseLifeHp:2,hasActed:false,hasMoved:false};
const state = {mapId,round:4,units:[mage,
  {...mage,id:2,defId:'fighter',cell:xy(2,1),hp:30,falseLifeHp:undefined},
  {...mage,id:3,side:'enemy',defId:'goblin_grunt',cell:center,hp:30,falseLifeHp:undefined},
  {...mage,id:4,cell:xy(2,3),hp:0},
  {...mage,id:5,cell:xy(3,3)},
]} as const;

it('clips a cardinal cross to open terrain and the board edge in row order', () => {
  const clipped = fixture((x,y)=>x===1 && y===2 ? 'forest' : x===2 && y===1 ? 'void' : 'grass');
  const map = clipped.maps[mapId];
  expect(iceStormCells(map,clipped,center)).toEqual([center,xy(3,2),xy(2,3)]);
  expect(iceStormCells(map,clipped,xy(0,0))).toEqual([xy(0,0),xy(1,0),xy(0,1)]);
  expect(iceStormCells(map,clipped,xy(1,2))).toEqual([]);
  expect(iceStormCells(map,clipped,xy(2,1))).toEqual([]);
});

it('checks LOS, range and action/use without excluding an occupied center or prior move', () => {
  const blocked = fixture((x,y)=>x===2 && y===2 ? 'forest' : 'grass');
  expect(planIceStorm(state,blocked,mage,center,undefined)).toEqual({ok:false,reason:'blockedBlastCenter'});
  expect(planIceStorm(state,blocked,mage,xy(3,2),undefined)).toEqual({ok:false,reason:'blockedLos'});
  for (const cell of [mage.cell,xy(7,2)])
    expect(planIceStorm(state,catalog,mage,cell,undefined)).toEqual({ok:false,reason:'outOfRange'});
  expect(planIceStorm(state,catalog,mage,xy(-1,2),undefined)).toEqual({ok:false,reason:'outOfBounds'});
  expect(planIceStorm(state,catalog,mage,xy(6,2),undefined).ok).toBe(true);
  expect(planIceStorm(state,catalog,{...mage,hasActed:true},center,undefined)).toEqual({ok:false,reason:'alreadyActed'});
  const plan = planIceStorm(state,catalog,{...mage,hasMoved:true},center,undefined);
  assert(plan.ok);
  expect(plan.action).toEqual({hasActed:true,hasMoved:true});
  expect(planIceStorm(state,catalog,mage,center,undefined)).toMatchObject({action:{hasActed:true,hasMoved:false}});
  expect(plan.targets.map(unit=>unit.id)).toEqual([1,2,3]);
  expect(planIceStorm({...state,round:9},catalog,mage,center,plan.cast)).toEqual({ok:false,reason:'useExhausted'});
});

it('shares five seeded dice across all living occupants even after lethal self-damage', () => {
  const initial = seedRng(73), plan = planIceStorm(state,catalog,mage,center,undefined);
  assert(plan.ok);
  const result = rollIceStorm(plan,catalog,initial);
  let rng = initial;
  const dice = Array.from({length:5},()=>{
    const draw = rollDie(rng,6); rng = draw.rng; return draw.value;
  });
  const blunt = dice[0]+dice[1]+dice[2], cold = dice[3]+dice[4];
  expect(result).toMatchObject({dice,rng,bludgeoning:blunt,cold,hits:[
    {unitId:1,packet:{absorption:{amount:2,remaining:0},damage:blunt+cold-2,health:{hp:0}}},
    {unitId:2,packet:{damage:blunt*2+cold}},
    {unitId:3,packet:{damage:Math.floor(blunt/2)+cold}},
  ]});
  expect(rollIceStorm(plan,catalog,initial)).toEqual(result);
  const empty = planIceStorm(state,catalog,mage,xy(6,2),undefined);
  assert(empty.ok);
  expect(rollIceStorm(empty,catalog,initial)).toMatchObject({hits:[],rng});
  expect(()=>rollIceStorm(plan,catalog,{...initial,cursor:RULE_BOUNDS.cursor.max-4})).toThrow(RangeError);
  expect(mage).toMatchObject({hp:1,falseLifeHp:2,hasActed:false,hasMoved:false});
});

it('doubles each entry, not exits, until the next caster slot even when that slot is skipped', () => {
  const plan = planIceStorm(state,catalog,mage,center,undefined);
  assert(plan.ok);
  const turn = {round:4,initiative:[2,1,3],activeIndex:1,outcome:'ongoing'} as const;
  expect(iceStormActive(turn,plan.cast)).toBe(true);
  expect(iceStormActive({...turn,activeIndex:2},plan.cast)).toBe(true);
  expect(iceStormActive({...turn,round:5,activeIndex:0},plan.cast)).toBe(true);
  expect(iceStormActive({...turn,round:5},plan.cast)).toBe(false);
  expect(iceStormActive({...turn,round:5,activeIndex:2},plan.cast)).toBe(false);
  expect(iceStormActive({...turn,outcome:'playerWin'},plan.cast)).toBe(false);
  expect(iceStormEntryCost(1,center,plan.cells)).toBe(2);
  expect(iceStormEntryCost(3,xy(3,2),plan.cells)).toBe(6);
  expect(iceStormEntryCost(1,xy(4,2),plan.cells)).toBe(1);
  expect(iceStormEntryCost(1,center,[])).toBe(1);
});
