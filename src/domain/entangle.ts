import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { ContentCatalog, EntangleAbility, MapRecord } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import { manhattanDistance } from './targeting.ts';
import type { UnitState } from './types.ts';
import { hasShape } from './validation.ts';

export const ENTANGLE_CANDIDATE = 'class-feat:ranger:entangle';
export const ENTANGLE = Object.freeze({
  id:'ability:entangle', kind:'entangle', owners:Object.freeze(['ranger'] as const),
  requiredLevel:6, rangeMin:1, rangeMax:4, radius:1, dc:12, usesPerBattle:1,
  terrain:Object.freeze(['grass','grass_path'] as const), duration:'targetTurnEnd',
} as const satisfies EntangleAbility);

const issued = new WeakSet<ContentCatalog>();
export function bindEntangleCatalog(catalog: ContentCatalog & { readonly classFeatBattle?: unknown }) {
  const scope=catalog.classFeatBattle;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) && Object.hasOwn(catalog.abilities,ENTANGLE.id) &&
      catalog.abilities[ENTANGLE.id]===ENTANGLE && Object.isFrozen(scope) &&
      hasShape(scope,['version','mode','runId','revision']) &&
      (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon') issued.add(catalog);
}

export function scopedEntangleProfile(catalog: ContentCatalog) {
  return issued.has(catalog) ? ENTANGLE : null;
}

export const isEntangleVegetation = (terrainId: string) => ENTANGLE.terrain.some(id=>id===terrainId);

/** The same cross provides UI preview and the exact cells affected by casting. */
export function entangleCells(map: MapRecord, center: { readonly x:number; readonly y:number }) {
  return map.cells.filter(cell=>manhattanDistance(cell,center)<=ENTANGLE.radius && isEntangleVegetation(cell.terrainId))
    .sort((a,b)=>a.y-b.y||a.x-b.x).map(({x,y})=>({x,y}));
}

export function entangleSource(unit: UnitState, units: readonly UnitState[]) {
  return unit.hp>0 && unit.entangled ? units.find(source=>source.id===unit.entangled!.sourceId &&
    source.hp>0 && source.side==='player' && source.defId==='ranger' && source.entangleUsed===true) : undefined;
}
export function removeEntangled(unit: UnitState): UnitState {
  if (!unit.entangled) return unit;
  const { entangled, ...rest }=unit;
  return rest;
}
