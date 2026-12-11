import type { CellPosition, ContentCatalog } from '../content/types';
import { previewCommand, readBattleState } from './battle';
import { movementEdgeCost } from './movementEdge';
import { MOVEMENT_DIRECTIONS } from './constants';
import { movementBlockSource } from './effects';
import type { BattleState, Command, CommandResult, Rejection } from './types';

type ReachableCell = { readonly cell: CellPosition; readonly cost: number };
type Route = ReachableCell & { readonly path: readonly CellPosition[] };
type MovePreview = { readonly ok: true; readonly command: Extract<Command, {type:'move'}>;
  readonly path: readonly CellPosition[]; readonly cost: number };
const key = (cell: CellPosition): string => `${cell.x},${cell.y}`;
const compare = (a: ReachableCell, b: ReachableCell): number => a.cost - b.cost || a.cell.y - b.cell.y || a.cell.x - b.cell.x;
/** Occupancy is derived from the current validated snapshot, never cached separately. */
function search(state: BattleState, unitId: number, catalog: ContentCatalog): Map<string, Route> {
  const unit = state.units.find(u => u.id === unitId)!;
  const map = catalog.maps[state.mapId];
  const stats = unit.side === 'player' ? catalog.heroes[unit.defId].stats : catalog.enemies[unit.defId].stats;
  const moveBudget=unit.entangled?.effect==='slowed'?Math.floor(stats.move/2):stats.move;
  const tiles = new Map(map.cells.map(c => [key(c), c]));
  const occupied = new Set(state.units.filter(u => u.hp > 0 && u.id !== unitId).map(u => key(u.cell)));
  const start = { cell: { ...unit.cell }, cost: 0, path: [{ ...unit.cell }] };
  const routes = new Map<string, Route>([[key(start.cell), start]]);
  const frontier: Route[] = [start];
  while (frontier.length) {
    frontier.sort(compare);
    const current = frontier.shift()!;
    if (routes.get(key(current.cell)) !== current) continue;
    const from = tiles.get(key(current.cell))!;
    for (const direction of MOVEMENT_DIRECTIONS) {
      const cell = { x: current.cell.x + direction.x, y: current.cell.y + direction.y };
      const tile = tiles.get(key(cell));
      if (!tile || cell.x < 0 || cell.y < 0 || cell.x >= map.width || cell.y >= map.height || occupied.has(key(cell))) continue;
      const terrain = catalog.terrains[tile.terrainId];
      const edge = movementEdgeCost(from, tile, terrain, stats);
      if (edge === null) continue;
      const cost = current.cost + edge;
      if (cost > moveBudget || cost >= (routes.get(key(cell))?.cost ?? Infinity)) continue;
      const route = { cell, cost, path: [...current.path, cell] };
      routes.set(key(cell), route); frontier.push(route);
    }
  }
  return routes;
}
/** Reachability for the active actor; includes the origin at cost zero. */
export function previewMovement(state: unknown, unitId: number, catalog: ContentCatalog): { readonly ok: true; readonly cells: readonly ReachableCell[] } | Rejection {
  const intent = previewCommand(state, { type: 'endTurn', unitId }, catalog);
  if (!intent.ok) return intent;
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  const unit = checked.state.units.find(u => u.id === unitId)!;
  if (unit.hasMoved) return { ok: false, reason: 'alreadyMoved' };
  if (unit.entangled?.effect==='restrained' || movementBlockSource(unit, checked.state.units)) return { ok: true, cells: [{ cell: { ...unit.cell }, cost: 0 }] };
  return { ok: true, cells: [...search(checked.state, unitId, catalog).values()].sort(compare).map(({ cell, cost }) => ({ cell, cost })) };
}
function checkedMove(state: unknown, input: unknown, catalog: ContentCatalog):
  { readonly ok: true; readonly snapshot: BattleState; readonly preview: MovePreview } | Rejection {
  const intent = previewCommand(state, input, catalog);
  if (!intent.ok) return intent;
  if (intent.command.type !== 'move') return { ok: false, reason: 'malformedCommand' };
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  const snapshot = checked.state; const command = intent.command;
  const unit = snapshot.units.find(u => u.id === command.unitId)!;
  if (unit.hasMoved) return { ok: false, reason: 'alreadyMoved' };
  if (unit.entangled?.effect==='restrained' || movementBlockSource(unit, snapshot.units)) return { ok: false, reason: 'immobilized' };
  const map = catalog.maps[snapshot.mapId]; const to = command.to;
  if (to.x >= map.width || to.y >= map.height) return { ok: false, reason: 'outOfBounds' };
  if (key(to) === key(unit.cell)) return { ok: false, reason: 'sameCell' };
  const tile = map.cells.find(c => key(c) === key(to));
  if (!tile || !catalog.terrains[tile.terrainId].walkable) return { ok: false, reason: 'notWalkable' };
  if (snapshot.units.some(u => u.hp > 0 && u.id !== unit.id && key(u.cell) === key(to))) return { ok: false, reason: 'occupied' };
  const route = search(snapshot, unit.id, catalog).get(key(to));
  if (!route) return { ok: false, reason: 'unreachable' };
  return { ok: true, snapshot, preview: { ok: true, command, path: route.path, cost: route.cost } };
}
export function previewMove(state: unknown, input: unknown, catalog: ContentCatalog): MovePreview | Rejection {
  const checked = checkedMove(state, input, catalog);
  return checked.ok ? checked.preview : checked;
}

/** Spatial lookahead for ability, threat, and AI queries. Never resolves a move's effects.
 * The projected snapshot uses the normal command budget and moved flag for follow-up legality. */
export function previewMovePosition(state: unknown, input: unknown, catalog: ContentCatalog) {
  const checked = checkedMove(state, input, catalog); if (!checked.ok) return checked;
  const { snapshot, preview } = checked;
  const { unitId, to } = preview.command;
  const projectedState: BattleState = { ...snapshot, commandCount: snapshot.commandCount + 1,
    units: snapshot.units.map(u => u.id === unitId ? { ...u, cell: { ...to }, hasMoved: true } : u) };
  return { ok: true, projectedState, preview } as const;
}

/** Resolve the accepted move. Replay and undo must use this boundary, not spatial lookahead. */
export function moveUnit(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const moved = previewMovePosition(state, input, catalog); if (!moved.ok) return moved;
  const { projectedState, preview } = moved;
  return { ok: true, state: projectedState,
    events: [{ type: 'moved', unitId: preview.command.unitId, path: preview.path }] };
}
