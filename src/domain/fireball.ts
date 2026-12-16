import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { CellPosition, ContentCatalog, FireballAbility, MapRecord } from '../content/types';
import { MOVEMENT_DIRECTIONS } from './constants';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import type { UnitState } from './types';
import { hasShape } from './validation';

export const FIREBALL_CANDIDATE='class-feat:mage:fireball';
export const FIREBALL=Object.freeze({
  id:'ability:fireball',kind:'fireball',owners:Object.freeze(['mage'] as const),requiredLevel:6,
  rangeMin:1,rangeMax:5,radius:2,damageDice:4,damageDie:6,damageType:'fire',dc:12,usesPerBattle:1,
} as const satisfies FireballAbility);

const issued=new WeakSet<ContentCatalog>();

export function bindFireballCatalog(catalog:ContentCatalog & {readonly classFeatBattle?:unknown;readonly classFeatFireball?:unknown}) {
  const {classFeatBattle:scope,classFeatFireball:grant}=catalog;
  if(Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) && Object.hasOwn(catalog.abilities,FIREBALL.id) &&
    catalog.abilities[FIREBALL.id]===FIREBALL && Object.isFrozen(scope) &&
    hasShape(scope,['version','mode','runId','revision']) && (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon' &&
    Object.hasOwn(catalog,'classFeatFireball') && Object.isFrozen(grant) && hasShape(grant,['checkpointDigest']) &&
    typeof grant.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest)) issued.add(catalog);
}
export function scopedFireballProfile(catalog:ContentCatalog) {
  return issued.has(catalog)?FIREBALL:null;
}

const cellKey=({x,y}:CellPosition)=>`${x},${y}`;
/** Cardinal radius two, including the center. Solid terrain and open air stop
 * propagation; diagonals can only be reached through at least one open side. */
export function fireballCells(map:MapRecord,catalog:ContentCatalog,center:CellPosition):CellPosition[] {
  const tiles=new Map(map.cells.map(tile=>[cellKey(tile),tile]));
  const cells=new Map<string,CellPosition>(), queue=[{cell:center,distance:0}];
  for(const {cell,distance} of queue){
    const key=cellKey(cell), tile=tiles.get(key);
    if(cells.has(key) || !tile || tile.terrainId==='void' || catalog.terrains[tile.terrainId].blocksLineOfSight) continue;
    cells.set(key,{x:cell.x,y:cell.y});
    if(distance===FIREBALL.radius) continue;
    for(const delta of MOVEMENT_DIRECTIONS) queue.push({cell:{x:cell.x+delta.x,y:cell.y+delta.y},distance:distance+1});
  }
  return Array.from(cells.values()).sort((a,b)=>a.y-b.y||a.x-b.x);
}

export function clearFireball(unit:UnitState):UnitState {
  if(unit.fireballCastRound===undefined)return unit;
  const {fireballCastRound,...rest}=unit;
  return rest;
}
