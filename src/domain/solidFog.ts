import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { CellPosition, ContentCatalog, SolidFogAbility } from '../content/types';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import { hasShape } from './validation';
import { clippedCardinalCross } from './groundFootprint';
import { lineCellsBetween, lineOfSightBlocked, manhattanDistance } from './targeting';
import type { BattleState, UnitState } from './types';

export const SOLID_FOG_RULES=Object.freeze({rangeMin:1,rangeMax:5,duration:2,usesPerBattle:1} as const);
export const SOLID_FOG_CANDIDATE='class-feat:mage:solid-fog';
export const SOLID_FOG=Object.freeze({
  id:'ability:solid_fog',kind:'solidFog',owners:Object.freeze(['mage'] as const),requiredLevel:8,...SOLID_FOG_RULES,
} as const satisfies SolidFogAbility);
const issued=new WeakSet<ContentCatalog>();
export function bindSyntheticSolidFogCatalog(catalog:ContentCatalog & {readonly classFeatBattle?:unknown;readonly classFeatSolidFogWitness?:unknown}) {
  const {classFeatBattle:scope,classFeatSolidFogWitness:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) && Object.hasOwn(catalog.abilities,SOLID_FOG.id) &&
      catalog.abilities[SOLID_FOG.id]===SOLID_FOG && Object.isFrozen(scope) &&
      hasShape(scope,['version','mode','runId','revision']) && (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) &&
      scope.mode==='local-dungeon' && Object.hasOwn(catalog,'classFeatSolidFogWitness') && Object.isFrozen(grant) &&
      hasShape(grant,['checkpointDigest']) && typeof grant.checkpointDigest==='string' &&
      /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest)) issued.add(catalog);
}
export function scopedSolidFogProfile(catalog:ContentCatalog) {
  return issued.has(catalog) ? SOLID_FOG : null;
}

export type SolidFogCast={
  readonly casterId:number;
  readonly castRound:number;
  readonly center:CellPosition;
};

export const solidFogCells=clippedCardinalCross;

/** Called after command shape, active Mage and learned-profile checks. The
 * center may be occupied. The plan spends only the action and has no RNG. */
export function planSolidFog(state:Pick<BattleState,'mapId'|'round'>,catalog:ContentCatalog,
  caster:UnitState,center:CellPosition,spent:SolidFogCast|undefined) {
  if (caster.hasActed) return {ok:false,reason:'alreadyActed'} as const;
  if (spent) return {ok:false,reason:'useExhausted'} as const;
  const map=catalog.maps[state.mapId];
  if (center.x<0 || center.y<0 || center.x>=map.width || center.y>=map.height)
    return {ok:false,reason:'outOfBounds'} as const;
  const distance=manhattanDistance(caster.cell,center);
  if (distance<SOLID_FOG_RULES.rangeMin || distance>SOLID_FOG_RULES.rangeMax)
    return {ok:false,reason:'outOfRange'} as const;
  if (lineOfSightBlocked(catalog,state.mapId,caster.cell,center)) return {ok:false,reason:'blockedLos'} as const;
  const cells=solidFogCells(map,catalog,center);
  if (!cells.length) return {ok:false,reason:'blockedFogCenter'} as const;
  const cast:SolidFogCast={casterId:caster.id,castRound:state.round,center:{...center}};
  return {ok:true,cells,cast,action:{hasActed:true,hasMoved:caster.hasMoved}} as const;
}

/** Occupied or skipped caster slots count equally. Keep the spent marker
 * separately after cloud expiry. Terminal battles never retain effects. */
export function solidFogActive(state:Pick<BattleState,'round'|'initiative'|'activeIndex'|'outcome'>,cast:SolidFogCast) {
  const slot=state.initiative.indexOf(cast.casterId), age=state.round-cast.castRound;
  if (state.outcome!=='ongoing' || slot<0) return false;
  return age===0 && state.activeIndex>=slot ||
    age>0 && age<SOLID_FOG_RULES.duration ||
    age===SOLID_FOG_RULES.duration && state.activeIndex<slot;
}

/** Orthogonal neighbors and self bypass only the fog, never the base LOS
 * test. Include both endpoints in a longer ray. Canonical direction removes
 * any interpolation asymmetry without changing the ordinary terrain test. */
export function solidFogBlocksSight(from:CellPosition,to:CellPosition,cloud:readonly CellPosition[]) {
  if (!cloud.length || manhattanDistance(from,to)<=1) return false;
  const swap=from.y>to.y || from.y===to.y && from.x>to.x;
  const ray=[from,...(swap?lineCellsBetween(to,from):lineCellsBetween(from,to)),to];
  return cloud.some(tile=>ray.some(cell=>manhattanDistance(tile,cell)===0));
}

/** Run once on a legal edge before budget comparison, with the affected tile
 * sets together. Ice and fog overlap without multiplying the penalty. */
export function difficultTerrainEntryCost(edge:number,destination:CellPosition,...areas:readonly (readonly CellPosition[])[]) {
  return areas.some(area=>area.some(tile=>manhattanDistance(tile,destination)===0)) ? edge*2 : edge;
}

/** Countdown to the expiry slot, including a caster slot that will be skipped. */
export function solidFogSlotsRemaining(state:Pick<BattleState,'round'|'initiative'|'activeIndex'|'outcome'>,cast:SolidFogCast) {
  if (!solidFogActive(state,cast)) return 0;
  const beforeSlot=state.activeIndex<state.initiative.indexOf(cast.casterId);
  return SOLID_FOG_RULES.duration-(state.round-cast.castRound)+(beforeSlot?1:0);
}

export function activeSolidFogCast(state:BattleState,catalog:ContentCatalog) {
  return scopedSolidFogProfile(catalog) ? state.units.find(unit=>unit.solidFog && solidFogActive(state,unit.solidFog))?.solidFog : undefined;
}

export function activeSolidFogCells(state:BattleState,catalog:ContentCatalog) {
  const cast=activeSolidFogCast(state,catalog);
  return cast ? solidFogCells(catalog.maps[state.mapId],catalog,cast.center) : [];
}

export function clearSolidFog(unit:UnitState):UnitState {
  if (!unit.solidFog) return unit;
  const {solidFog,...rest}=unit;
  return rest;
}
