import { assert, expect, it } from 'vitest';
import type { ContentCatalog } from '../../src/content/types';
import { CONE_OF_COLD_RULES, coneOfColdCells, planConeOfCold, rollConeOfCold } from '../../src/domain/coneOfCold';
import { rollDie, seedRng } from '../../src/domain/rng';
import type { UnitState } from '../../src/domain/types';
import { runContext } from '../helpers/runItemFixtures';

const origin={x:4,y:4};
const mapId='map:forest_ruins';
const base=runContext.catalog, map=base.maps[mapId];
const scene=(tiles:Record<string,'forest'|'void'>={}):ContentCatalog=>({...base,maps:{...base.maps,[mapId]:{
  ...map,width:9,height:9,cells:Array.from({length:81},(_,i)=>{
    const x=i%9,y=Math.floor(i/9);
    return {x,y,elevation:0,terrainId:tiles[`${x},${y}`]??'grass'};
  }),
}}});
const mage:UnitState={id:9,defId:'mage',side:'player',hp:22,cell:origin,hasActed:false,hasMoved:false};
const ally:UnitState={id:2,defId:'fighter',side:'player',hp:20,cell:{x:5,y:4},hasActed:false,hasMoved:false,falseLifeHp:4};
const enemy:UnitState={id:4,defId:'goblin_grunt',side:'enemy',hp:30,cell:{x:7,y:3},hasActed:false,hasMoved:false};
const observer:UnitState={...enemy,id:7,cell:{x:2,y:2}};
const dead:UnitState={...enemy,id:6,hp:0,cell:{x:6,y:5}};
const state={mapId,units:[observer,enemy,dead,mage,ally]} as const;
const east=[[7,2],[6,3],[7,3],[5,4],[6,4],[7,4],[6,5],[7,5],[7,6]];
const coords=(cells:readonly {x:number;y:number}[])=>cells.map(({x,y})=>[x,y]);

it('places a caster-relative 1/3/5 cone in each cardinal direction with stable row-major ordering',()=>{
  const catalog=scene(), grid=catalog.maps[mapId];
  expect(coords(coneOfColdCells(grid,catalog,origin,'east'))).toEqual(east);
  for(const [name,rotate] of [
    ['south',(x:number,y:number)=>[8-y,x]],
    ['west',(x:number,y:number)=>[8-x,8-y]],
    ['north',(x:number,y:number)=>[y,8-x]],
  ] as const) {
    const expected=east.map(([x,y])=>rotate(x,y)).sort(([a,b],[c,d])=>b-d||a-c);
    expect(coords(coneOfColdCells(grid,catalog,origin,name))).toEqual(expected);
  }
});

it('clips the tip, shoulder lanes, far endpoints and the map edge without changing other lanes',()=>{
  const tip=scene({'5,4':'forest'});
  expect(coneOfColdCells(tip.maps[mapId],tip,origin,'east')).toEqual([]);
  const shoulders=scene({'6,3':'void','7,5':'forest'});
  expect(coords(coneOfColdCells(shoulders.maps[mapId],shoulders,origin,'east'))).toEqual([[5,4],[6,4],[7,4],[6,5],[7,6]]);
  const mirrored=scene({'6,5':'void','7,3':'forest'});
  expect(coords(coneOfColdCells(mirrored.maps[mapId],mirrored,origin,'east'))).toEqual([[7,2],[6,3],[5,4],[6,4],[7,4]]);
  const catalog=scene(), grid=catalog.maps[mapId];
  expect(coords(coneOfColdCells(grid,catalog,{x:7,y:4},'east'))).toEqual([[8,4]]);
  expect(coneOfColdCells(grid,catalog,{x:8,y:4},'east')).toEqual([]);
});

it('uses a single standard action, preserves movement and includes living allies and enemies only',()=>{
  const catalog=scene(), before=structuredClone(state);
  const preview=planConeOfCold(state,catalog,mage,'east',false);assert(preview.ok);
  expect(preview.targets.map(({target})=>target.id)).toEqual([ally.id,enemy.id]);
  expect(preview).toMatchObject({action:{hasActed:true,hasMoved:false},spent:true});
  const afterMove=planConeOfCold(state,catalog,{...mage,hasMoved:true},'east',false);
  expect(afterMove).toMatchObject({ok:true,action:{hasActed:true,hasMoved:true},spent:true});
  expect(planConeOfCold(state,catalog,mage,'east',true)).toEqual({ok:false,reason:'useExhausted'});
  expect(planConeOfCold(state,catalog,{...mage,hasActed:true},'east',false)).toEqual({ok:false,reason:'alreadyActed'});
  expect(planConeOfCold(state,catalog,mage,'diagonal' as never,false)).toEqual({ok:false,reason:'wrongTargetKind'});
  expect(planConeOfCold(state,catalog,ally,'east',false)).toEqual({ok:false,reason:'abilityNotOwned'});
  expect(planConeOfCold(state,scene({'5,4':'forest'}),mage,'east',false)).toEqual({ok:false,reason:'blockedBlastCenter'});
  expect(state).toEqual(before);
});

it('rolls one shared pool then individual Reflex saves in ID order, halves down at a tie and applies temp HP',()=>{
  const initial=seedRng(73), before=structuredClone(initial);
  let rng=initial;
  const dice=Array.from({length:6},()=>{
    const draw=rollDie(rng,6);
    rng=draw.rng;
    return draw.value;
  });
  const damage=dice.reduce((a,b)=>a+b,0), first=rollDie(rng,20), second=rollDie(first.rng,20);
  expect(dice).toEqual([5,3,3,5,6,5]);
  expect(damage).toBe(27); // A successful save floors the odd shared pool to 13.
  const authored=scene(), dc=CONE_OF_COLD_RULES.dc;
  const catalog={...authored,heroes:{...authored.heroes,fighter:{...authored.heroes.fighter,
    stats:{...authored.heroes.fighter.stats,dexterity:dc-first.value}}},enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,
    stats:{...authored.enemies.goblin_grunt.stats,dexterity:dc-1-second.value}}}};
  const plan=planConeOfCold(state,catalog,mage,'east',false);assert(plan.ok);
  const outcome=rollConeOfCold(plan,initial);
  expect(outcome).toEqual(rollConeOfCold(plan,initial));
  expect(outcome).toMatchObject({dice,damage,damageType:'cold',rng:second.rng});
  expect(outcome.hits).toMatchObject([
    {unitId:ally.id,save:{kind:'reflex',natural:first.value,total:13,dc:13,saved:true},
      packet:{damage:Math.floor(damage/2)-4,absorption:{amount:4,remaining:0},health:{hp:24-Math.floor(damage/2),falseLifeHp:0}}},
    {unitId:enemy.id,save:{kind:'reflex',natural:second.value,total:12,dc:13,saved:false},
      packet:{damage,absorption:null,health:{hp:Math.max(0,30-damage)}}},
  ]);
  const empty=planConeOfCold({...state,units:[mage]},catalog,mage,'east',false);assert(empty.ok);
  expect(rollConeOfCold(empty,initial)).toEqual({dice,damage,damageType:'cold',hits:[],rng});
  expect(initial).toEqual(before);
});
