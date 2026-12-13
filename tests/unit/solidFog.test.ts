import { assert, expect, it } from 'vitest';
import type { ContentCatalog, TerrainId } from '../../src/content/types';
import { difficultTerrainEntryCost, planSolidFog, solidFogActive, solidFogBlocksSight, solidFogCells } from '../../src/domain/solidFog';
import type { UnitState } from '../../src/domain/types';
import { runContext } from '../helpers/runItemFixtures';

const mapId='map:forest_ruins', xy=(x:number,y:number)=>({x,y}), center=xy(2,2);
const mage:UnitState={id:3,side:'player',defId:'mage',cell:xy(1,2),hp:12,hasActed:false,hasMoved:false};
const state={mapId,round:4} as const;
const terrain=(x:number,y:number):TerrainId=>x===2 && y===1?'void':x===3 && y===2?'forest':'grass';

function fixture(cells:(x:number,y:number)=>TerrainId=()=> 'grass'):ContentCatalog {
  const base=runContext.catalog, map=base.maps[mapId];
  return {...base,maps:{...base.maps,[mapId]:{...map,cells:map.cells.map(tile=>({...tile,terrainId:cells(tile.x,tile.y)}))}}};
}

it('plans the exact clipped cross and spends an action only, regardless of prior move',()=>{
  const catalog=fixture(terrain), before=structuredClone(mage);
  const cloud=[xy(1,2),center,xy(2,3)];
  for (const hasMoved of [false,true]) {
    const plan=planSolidFog(state,catalog,{...mage,hasMoved},center,undefined);
    expect(plan).toEqual({ok:true,cells:cloud,cast:{casterId:3,castRound:4,center},action:{hasActed:true,hasMoved}});
  }
  expect(mage).toEqual(before);
  expect(solidFogCells(catalog.maps[mapId],catalog,xy(0,0))).toEqual([xy(0,0),xy(1,0),xy(0,1)]);
});

it('rejects blocked/invalid centers, out-of-range aims, spent actions and recasts',()=>{
  const catalog=fixture(terrain);
  for (const cell of [xy(2,1),xy(3,2)]) expect(planSolidFog(state,catalog,mage,cell,undefined)).toMatchObject({reason:'blockedFogCenter'});
  expect(planSolidFog(state,catalog,mage,xy(4,2),undefined)).toMatchObject({reason:'blockedLos'});
  expect(planSolidFog(state,catalog,mage,xy(-1,2),undefined)).toMatchObject({reason:'outOfBounds'});
  for (const cell of [mage.cell,xy(7,3)]) expect(planSolidFog(state,catalog,mage,cell,undefined)).toMatchObject({reason:'outOfRange'});
  expect(planSolidFog(state,fixture(),mage,xy(6,2),undefined).ok).toBe(true);
  expect(planSolidFog(state,catalog,{...mage,hasActed:true},center,undefined)).toMatchObject({reason:'alreadyActed'});
  const plan=planSolidFog(state,catalog,mage,center,undefined); assert(plan.ok);
  expect(planSolidFog({...state,round:9},catalog,mage,center,plan.cast)).toMatchObject({reason:'useExhausted'});
});

it('shows fog for exactly two initiative circuits, including through a skipped caster slot',()=>{
  const cast={casterId:3,castRound:4,center};
  const boundary={round:4,activeIndex:1,initiative:[1,3,4],outcome:'ongoing'} as const;
  expect(solidFogActive({...boundary,round:3},cast)).toBe(false);
  expect(solidFogActive({...boundary,activeIndex:0},cast)).toBe(false);
  expect(solidFogActive(boundary,cast)).toBe(true);
  expect(solidFogActive({...boundary,round:5,activeIndex:0},cast)).toBe(true);
  expect(solidFogActive({...boundary,round:5,activeIndex:2},cast)).toBe(true);
  expect(solidFogActive({...boundary,round:6,activeIndex:0},cast)).toBe(true);
  expect(solidFogActive({...boundary,round:6},cast)).toBe(false);
  expect(solidFogActive({...boundary,round:6,activeIndex:2},cast)).toBe(false);
  expect(solidFogActive({...boundary,outcome:'playerLoss'},cast)).toBe(false);
});

it('blocks crossing and both endpoints beyond adjacency in either direction, not nearby clear rays',()=>{
  const cloud=[center];
  const cases=[
    [xy(0,2),xy(4,2),true], [center,xy(2,4),true], [xy(0,0),center,true],
    [xy(2,1),xy(2,3),true], [xy(1,1),xy(3,3),true],
    [center,xy(2,1),false], [center,center,false], [xy(0,3),xy(4,3),false],
  ] as const;
  for (const [a,b,blocked] of cases) {
    expect(solidFogBlocksSight(a,b,cloud)).toBe(blocked);
    expect(solidFogBlocksSight(b,a,cloud)).toBe(blocked);
  }
  expect(solidFogBlocksSight(xy(0,2),xy(4,2),[])).toBe(false);
});

it('doubles the full entry edge once, including uphill cost, and never taxes an exit to clear ground',()=>{
  const fog=[center,xy(2,3)], ice=[center,xy(2,1)];
  expect(difficultTerrainEntryCost(3,center,fog,ice)).toBe(6);
  expect(difficultTerrainEntryCost(1,xy(2,3),fog,ice)).toBe(2);
  expect(difficultTerrainEntryCost(2,xy(2,1),fog,ice)).toBe(4);
  expect(difficultTerrainEntryCost(2,xy(3,3),fog,ice)).toBe(2);
});
