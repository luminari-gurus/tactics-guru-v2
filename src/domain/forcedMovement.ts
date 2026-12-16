import type { CellPosition, ContentCatalog } from '../content/types';
import { absorbDamage, appendDamage } from './battleDamage';
import { clearDefeatedDefenses } from './effects';
import { manhattanDistance } from './targeting';
import { pathHazardHits, type TerrainHazardHit } from './terrainHazards';
import type { BattleEvent, BattleState, UnitState } from './types';

type PushPreview = { readonly ok: true; readonly from: CellPosition; readonly to: CellPosition;
  readonly hazard?: TerrainHazardHit } |
  { readonly ok: false; readonly reason: 'direction' | 'edge' | 'terrain' | 'occupied' | 'elevation' };

/** One cardinal tile away from an adjacent source. A stopped push does not invalidate the attack.
 * The optional `hazard` is the expected entry hook on the destination tile; a push is a single
 * forced tile, so only `entry` can ever fire there. */
export function previewPush(state: BattleState, source: UnitState, target: UnitState, catalog: ContentCatalog): PushPreview {
  const from = target.cell;
  if (manhattanDistance(source.cell, from) !== 1) return { ok: false, reason: 'direction' };
  const to = { x: 2 * from.x - source.cell.x, y: 2 * from.y - source.cell.y };
  const map = catalog.maps[state.mapId];
  const destination = map.cells.find(cell => cell.x === to.x && cell.y === to.y);
  if (!destination) return { ok: false, reason: 'edge' };
  if (!catalog.terrains[destination.terrainId].walkable) return { ok: false, reason: 'terrain' };
  if (state.units.some(unit => unit.hp > 0 && unit.cell.x === to.x && unit.cell.y === to.y))
    return { ok: false, reason: 'occupied' };
  const origin = map.cells.find(cell => cell.x === from.x && cell.y === from.y)!;
  if (destination.elevation > origin.elevation || origin.elevation - destination.elevation > 1)
    return { ok: false, reason: 'elevation' };
  const hazard = pathHazardHits([from, to], map, catalog)[0];
  return { ok: true, from, to, ...(hazard ? { hazard } : {}) };
}

/** Adopt a completed push: the target lands first, then the destination's entry
 * hazard hook resolves in event order (displacement, trigger, damage packet,
 * defeat), mirroring ordinary movement. False Life absorbs hazard damage like
 * every other hook. Returns the updated units and appends the events. */
export function applyPush(units: readonly UnitState[], events: BattleEvent[], targetId: number,
  push: Extract<PushPreview, { ok: true }>): UnitState[] {
  let landed = units.map(unit => unit.id === targetId ? { ...unit, cell: { ...push.to } } : unit);
  events.push({ type: 'pushed', unitId: targetId, path: [push.from, push.to] });
  const hit = push.hazard;
  if (!hit) return landed;
  const target = landed.find(unit => unit.id === targetId)!;
  const packet = absorbDamage(target, hit.damage);
  landed = landed.map(unit => unit.id === targetId ? { ...unit, ...packet.health } : unit);
  events.push({ type: 'terrainHazardTriggered', unitId: targetId, cell: hit.cell, trigger: hit.trigger, damage: hit.damage });
  appendDamage(events, { targetId }, packet);
  if (packet.health.hp > 0) return landed;
  events.push({ type: 'defeated', unitId: targetId });
  return landed.map(unit => unit.id === targetId ? clearDefeatedDefenses(unit) : unit);
}
