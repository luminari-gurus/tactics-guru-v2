import type { CellPosition, ContentCatalog, MapRecord } from '../content/types';
import { absorbDamage } from './battleDamage';
import { D20_SIDES } from './constants';
import { rollDie, type RngState } from './rng';
import type { BattleState, UnitState } from './types';

const cardinal = {
  north:{x:0,y:-1}, east:{x:1,y:0}, south:{x:0,y:1}, west:{x:-1,y:0},
} as const;
export type ConeOfColdDirection = keyof typeof cardinal;

export const CONE_OF_COLD_RULES = Object.freeze({
  depth:3, damageDice:6, damageDie:6, damageType:'cold', dc:13, usesPerBattle:1,
} as const);

const key = ({x,y}:CellPosition)=>`${x},${y}`;

/** Three forward rows of 1/3/5 tiles. Rays all pass through the first tile;
 * at the next row, offsets ±1 and ±2 use their corresponding shoulder,
 * and the middle uses the center. The geometry mirrors in all directions. */
export function coneOfColdCells(map:MapRecord,catalog:ContentCatalog,origin:CellPosition,direction:ConeOfColdDirection):CellPosition[] {
  if (!Object.hasOwn(cardinal,direction)) return [];
  const forward=cardinal[direction], lateral={x:-forward.y,y:forward.x};
  const point=(depth:number,offset:number)=>({
    x:origin.x+forward.x*depth+lateral.x*offset, y:origin.y+forward.y*depth+lateral.y*offset,
  });
  const tiles=new Map(map.cells.map(tile=>[key(tile),tile]));
  const open=(cell:CellPosition)=>{
    const tile=tiles.get(key(cell));
    return tile && tile.terrainId!=='void' && !catalog.terrains[tile.terrainId].blocksLineOfSight;
  };
  const tip=point(1,0);
  if (!open(tip)) return [];
  const cells=[tip];
  for (const offset of [-1,0,1]) {
    const tile=point(2,offset);
    if (open(tile)) cells.push(tile);
  }
  for (const offset of [-2,-1,0,1,2]) {
    const tile=point(3,offset);
    if (open(point(2,Math.sign(offset))) && open(tile)) cells.push(tile);
  }
  return cells.sort((a,b)=>a.y-b.y || a.x-b.x);
}

/** Pure first-slice contract. Active-turn, ability and save admission belong
 * to the later isolated runtime; passing this plan cannot issue a command. */
export function planConeOfCold(state:Pick<BattleState,'mapId'|'units'>,catalog:ContentCatalog,
  caster:UnitState,direction:ConeOfColdDirection,spent:boolean) {
  if (caster.side!=='player' || caster.defId!=='mage' || caster.hp<=0)
    return {ok:false,reason:'abilityNotOwned'} as const;
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'} as const;
  if (spent) return {ok:false,reason:'useExhausted'} as const;
  if (!Object.hasOwn(cardinal,direction)) return {ok:false,reason:'wrongTargetKind'} as const;
  const cells=coneOfColdCells(catalog.maps[state.mapId],catalog,caster.cell,direction);
  if (!cells.length) return {ok:false,reason:'blockedBlastCenter'} as const;
  const footprint=new Set(cells.map(key));
  const targets=state.units.filter(unit=>unit.id!==caster.id && unit.hp>0 && footprint.has(key(unit.cell)))
    .sort((a,b)=>a.id-b.id).map(target=>{
      const profile=target.side==='player' ? catalog.heroes[target.defId] : catalog.enemies[target.defId];
      return {target,modifier:profile.stats.dexterity};
    });
  return {ok:true,cells,targets,action:{hasActed:true,hasMoved:caster.hasMoved},spent:true} as const;
}
type ConePlan=Extract<ReturnType<typeof planConeOfCold>,{ok:true}>;

/** Six shared dice, then one Reflex roll per living target, in stable ID order. */
export function rollConeOfCold(plan:ConePlan,initial:RngState) {
  const {damageDice,damageDie,damageType,dc}=CONE_OF_COLD_RULES;
  let rng=initial;
  const dice=Array.from({length:damageDice},()=>{
    const draw=rollDie(rng,damageDie);
    rng=draw.rng;
    return draw.value;
  });
  const damage=dice.reduce((total,die)=>total+die,0);
  const hits=plan.targets.map(({target,modifier})=>{
    const draw=rollDie(rng,D20_SIDES);
    rng=draw.rng;
    const natural=draw.value,total=natural+modifier,saved=total>=dc;
    return {unitId:target.id,save:{kind:'reflex',natural,modifier,total,dc,saved} as const,
      packet:absorbDamage(target,saved?Math.floor(damage/2):damage)};
  });
  return {rng,dice,damage,damageType,hits};
}
