import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { CellPosition, ConeOfColdAbility, ContentCatalog, MapRecord } from '../content/types';
import { absorbDamage } from './battleDamage';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import { hasShape } from './validation';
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

export const CONE_OF_COLD_CANDIDATE='class-feat:mage:cone-of-cold';
export const CONE_OF_COLD=Object.freeze({
  id:'ability:cone_of_cold',kind:'coneOfCold',owners:Object.freeze(['mage'] as const),requiredLevel:10,
  rangeMin:1,rangeMax:1,usesPerBattle:1,
} as const satisfies ConeOfColdAbility);

const issued=new WeakSet<ContentCatalog>();
export function bindSyntheticConeOfColdCatalog(catalog:ContentCatalog & {readonly classFeatBattle?:unknown;readonly classFeatConeOfCold?:unknown}) {
  const {classFeatBattle:scope,classFeatConeOfCold:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) &&
      Object.hasOwn(catalog.abilities,CONE_OF_COLD.id) && catalog.abilities[CONE_OF_COLD.id]===CONE_OF_COLD &&
      Object.isFrozen(scope) && hasShape(scope,['version','mode','runId','revision']) &&
      (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon' &&
      Object.hasOwn(catalog,'classFeatConeOfCold') && Object.isFrozen(grant) &&
      hasShape(grant,['checkpointDigest']) && typeof grant.checkpointDigest==='string' &&
      /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest)) issued.add(catalog);
}
export function scopedConeOfColdProfile(catalog:ContentCatalog) {
  return issued.has(catalog)?CONE_OF_COLD:null;
}

export function coneFacing(origin:CellPosition,aim:CellPosition) {
  return (Object.keys(cardinal) as ConeOfColdDirection[]).find(direction=>
    aim.x===origin.x+cardinal[direction].x && aim.y===origin.y+cardinal[direction].y);
}

export function clearConeOfCold(unit:UnitState):UnitState {
  if (unit.coneOfColdCastRound===undefined) return unit;
  const {coneOfColdCastRound,...rest}=unit;
  return rest;
}

const key = ({x,y}:CellPosition)=>`${x},${y}`;

/** Three forward rows of 1/3/5 tiles. Rays all pass through the first tile;
 * at the next row, offsets ±1 and ±2 use their corresponding shoulder,
 * and the middle uses the center. The geometry mirrors in all directions. */
export function coneOfColdCells(map:MapRecord,catalog:ContentCatalog,origin:CellPosition,direction:ConeOfColdDirection,sightBlocked?:(cell:CellPosition)=>boolean):CellPosition[] {
  if (!Object.hasOwn(cardinal,direction)) return [];
  const forward=cardinal[direction], lateral={x:-forward.y,y:forward.x};
  const point=(depth:number,offset:number)=>({
    x:origin.x+forward.x*depth+lateral.x*offset, y:origin.y+forward.y*depth+lateral.y*offset,
  });
  const tiles=new Map(map.cells.map(tile=>[key(tile),tile]));
  const open=(cell:CellPosition)=>{
    const tile=tiles.get(key(cell));
    return tile && tile.terrainId!=='void' && !catalog.terrains[tile.terrainId].blocksLineOfSight && !sightBlocked?.(cell);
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
  caster:UnitState,direction:ConeOfColdDirection,spent:boolean,sightBlocked?:(cell:CellPosition)=>boolean) {
  if (caster.side!=='player' || caster.defId!=='mage' || caster.hp<=0)
    return {ok:false,reason:'abilityNotOwned'} as const;
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'} as const;
  if (spent) return {ok:false,reason:'useExhausted'} as const;
  if (!Object.hasOwn(cardinal,direction)) return {ok:false,reason:'wrongTargetKind'} as const;
  const cells=coneOfColdCells(catalog.maps[state.mapId],catalog,caster.cell,direction,sightBlocked);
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
