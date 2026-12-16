import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import type { CellPosition, ContentCatalog, MapRecord, SpikeGrowthAbility } from '../content/types';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope';
import { manhattanDistance } from './targeting';
import type { BattleState, UnitState } from './types';
import { hasShape } from './validation';

export const SPIKE_GROWTH_CANDIDATE='class-feat:ranger:spike-growth';
export const SPIKE_GROWTH=Object.freeze({
  id:'ability:spike_growth',kind:'spikeGrowth',owners:Object.freeze(['ranger'] as const),requiredLevel:8,
  rangeMin:1,rangeMax:4,die:4,dc:12,duration:2,usesPerBattle:1,
} as const satisfies SpikeGrowthAbility);
const issued=new WeakSet<ContentCatalog>();

export function bindSpikeGrowthCatalog(catalog:ContentCatalog & {readonly classFeatBattle?:unknown;readonly classFeatSpikeGrowth?:unknown}) {
  const {classFeatBattle:scope,classFeatSpikeGrowth:grant}=catalog;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) && Object.hasOwn(catalog.abilities,SPIKE_GROWTH.id) &&
    catalog.abilities[SPIKE_GROWTH.id]===SPIKE_GROWTH && Object.isFrozen(scope) &&
    hasShape(scope,['version','mode','runId','revision']) && (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon' &&
    Object.hasOwn(catalog,'classFeatSpikeGrowth') && Object.isFrozen(grant) && hasShape(grant,['checkpointDigest']) &&
    typeof grant.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(grant.checkpointDigest)) issued.add(catalog);
}

export function scopedSpikeGrowthProfile(catalog:ContentCatalog) {
  return issued.has(catalog)?SPIKE_GROWTH:null;
}

export const isSpikeGrowthVegetation=(terrain:string)=>terrain==='grass' || terrain==='grass_path';
export function spikeGrowthCells(map:MapRecord,catalog:ContentCatalog,center:CellPosition) {
  const eligible=map.cells.filter(cell=>manhattanDistance(cell,center)<=1 && isSpikeGrowthVegetation(cell.terrainId) && catalog.terrains[cell.terrainId].walkable);
  if (!eligible.some(cell=>manhattanDistance(cell,center)===0)) return [];
  return eligible.sort((a,b)=>a.y-b.y||a.x-b.x).map(({x,y})=>({x,y}));
}

/** The effective deadline is the cast's initiative slot plus two circuits. Dead slots still count. */
export function spikeGrowthActive(state:BattleState,caster:UnitState):boolean {
  return state.outcome==='ongoing' && caster.spikeGrowth!==undefined &&
    (state.round<caster.spikeGrowth.castRound+SPIKE_GROWTH.duration ||
     (state.round===caster.spikeGrowth.castRound+SPIKE_GROWTH.duration && state.activeIndex<state.initiative.indexOf(caster.id)));
}
export function activeSpikeGrowthCells(state:BattleState,catalog:ContentCatalog) {
  if (!scopedSpikeGrowthProfile(catalog)) return [];
  const caster=state.units.find(unit=>spikeGrowthActive(state,unit));
  return caster ? spikeGrowthCells(catalog.maps[state.mapId],catalog,caster.spikeGrowth!.center) : [];
}
export function clearSpikeSlow(unit:UnitState):UnitState {
  if (unit.spikeSlowRound===undefined) return unit;
  const {spikeSlowRound,...remaining}=unit;
  return remaining;
}
export function clearSpikeGrowth(unit:UnitState):UnitState {
  const unslowed=clearSpikeSlow(unit);
  if (!unslowed.spikeGrowth) return unslowed;
  const {spikeGrowth,...rest}=unslowed;
  return rest;
}
