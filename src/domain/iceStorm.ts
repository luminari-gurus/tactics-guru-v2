import type { CellPosition, ContentCatalog, MapRecord } from '../content/types';
import { absorbDamage } from './battleDamage';
import { MIN_HIT_DAMAGE } from './constants';
import { rollDie, type RngState } from './rng';
import { lineOfSightBlocked, manhattanDistance } from './targeting';
import type { BattleState, UnitState } from './types';

/** Internal rules only. No catalog admission, command handler or pick is issued here. */
export type IceStormCast = {
  readonly casterId: number;
  readonly castRound: number;
  readonly center: CellPosition;
};

export function iceStormCells(map: MapRecord, catalog: ContentCatalog, center: CellPosition) {
  const cells = map.cells.filter(tile => tile.terrainId !== 'void' &&
    !catalog.terrains[tile.terrainId].blocksLineOfSight && manhattanDistance(tile, center) <= 1);
  if (!cells.some(tile => manhattanDistance(tile, center) === 0)) return [];
  return cells.sort((a,b) => a.y-b.y || a.x-b.x).map(({x,y}) => ({x,y}));
}

/** Called after command shape, active Mage and learned-profile checks. Occupants
 * never block a center. Preview is deterministic and never advances the stream. */
export function planIceStorm(state: Pick<BattleState,'mapId'|'units'|'round'>, catalog: ContentCatalog,
  caster: UnitState, center: CellPosition, spent: IceStormCast | undefined) {
  if (caster.hasActed) return {ok:false, reason:'alreadyActed'} as const;
  if (spent) return {ok:false, reason:'useExhausted'} as const;
  const map = catalog.maps[state.mapId];
  if (center.x < 0 || center.y < 0 || center.x >= map.width || center.y >= map.height)
    return {ok:false, reason:'outOfBounds'} as const;
  const distance = manhattanDistance(caster.cell, center);
  if (distance < 1 || distance > 5) return {ok:false, reason:'outOfRange'} as const;
  if (lineOfSightBlocked(catalog, state.mapId, caster.cell, center)) return {ok:false, reason:'blockedLos'} as const;
  const cells = iceStormCells(map, catalog, center);
  if (!cells.length) return {ok:false, reason:'blockedBlastCenter'} as const;
  // Validated snapshots already have stable ID order. Capture everyone before applying any hit.
  const targets = state.units.filter(unit => unit.hp > 0 && cells.some(cell => manhattanDistance(unit.cell,cell) === 0));
  const cast: IceStormCast = {casterId:caster.id, castRound:state.round, center:{...center}};
  return {ok:true, cells, targets, cast, action:{hasActed:true, hasMoved:caster.hasMoved}} as const;
}

type Plan = Extract<ReturnType<typeof planIceStorm>, {ok:true}>;

/** One shared pool even on an empty center. No save, attack roll or per-target
 * draws. An exhausted stream throws before any state or events are committed. */
export function rollIceStorm(plan: Plan, catalog: ContentCatalog, initial: RngState) {
  let rng = initial;
  const dice: number[] = [];
  for (let i=0; i<5; i++) {
    const draw = rollDie(rng,6);
    rng = draw.rng;
    dice.push(draw.value);
  }
  const bludgeoning = dice[0]+dice[1]+dice[2], cold = dice[3]+dice[4];
  const hits = plan.targets.map(target => {
    const definition = target.side === 'player' ? catalog.heroes[target.defId] : catalog.enemies[target.defId];
    const response = definition.damageTraits?.bludgeoning;
    const multiplier = response === 'resistant' ? 0.5 : response === 'vulnerable' ? 2 : 1;
    const physical = Math.max(MIN_HIT_DAMAGE, Math.floor(bludgeoning * multiplier));
    return {unitId:target.id, physical, cold, packet:absorbDamage(target, physical+cold)};
  });
  return {rng, dice, bludgeoning, cold, hits};
}

/** The next initiative slot counts even if the caster died in the burst.
 * Retain the cast separately as the spent-use marker after expiry. */
export function iceStormActive(state: Pick<BattleState,'round'|'initiative'|'activeIndex'|'outcome'>, cast: IceStormCast) {
  const slot = state.initiative.indexOf(cast.casterId);
  return state.outcome === 'ongoing' && slot >= 0 &&
    ((state.round === cast.castRound && state.activeIndex >= slot) ||
     (state.round === cast.castRound + 1 && state.activeIndex < slot));
}

/** Apply to an otherwise legal edge before comparing against remaining movement.
 * Only the destination matters. No damage or RNG on movement. */
export function iceStormEntryCost(edge: number, destination: CellPosition, activeCells: readonly CellPosition[]) {
  return activeCells.some(cell => manhattanDistance(cell,destination) === 0) ? edge*2 : edge;
}
