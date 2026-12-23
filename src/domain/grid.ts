import { activeHaste, closeStrikeWindow } from './haste';
import { absorbDamage, appendDamage, releaseTerminalScopedEffects } from './battleDamage';
import { battleEntryCost } from './battleTerrain';
import { activeSpikeGrowthCells, SPIKE_GROWTH } from './spikeGrowth';
import { advanceBattleTurn } from './turnTransition';
import { rollDie, type RngState } from './rng';
import type { CellPosition, ContentCatalog } from '../content/types';
import { previewCommand, readBattleState } from './battle';
import { movementEdgeCost } from './movementEdge';
import { pathHazardHits, previewTurnEndHazard, summarizeTerrainHazardHits, type TerrainHazardHit, type TurnEndHazardPreview } from './terrainHazards';
import { D20_SIDES, MIN_HIT_DAMAGE, MOVEMENT_DIRECTIONS } from './constants';
import { clearDefeatedControlEffects, clearDefeatedDefenses, clearDefeatedTaunts, movementBlockSource } from './effects';
import type { BattleEvent, BattleState, Command, CommandResult, PhysicalDamage, Rejection, UnitState } from './types';

type ReachableCell = { readonly cell: CellPosition; readonly cost: number };
type Route = ReachableCell & { readonly path: readonly CellPosition[] };
export type MovePreview = { readonly ok: true; readonly command: Extract<Command, {type:'move'}>;
  readonly path: readonly CellPosition[]; readonly cost: number; readonly spikeCells?:readonly CellPosition[];
  readonly hazardHits?:readonly TerrainHazardHit[]; readonly turnEndHazard?:TurnEndHazardPreview };
const key = (cell: CellPosition): string => `${cell.x},${cell.y}`;
const compare = (a: ReachableCell, b: ReachableCell): number => a.cost - b.cost || a.cell.y - b.cell.y || a.cell.x - b.cell.x;
/** Shared terrain-independent allowance, including existing speed modifiers. */
export function movementAllowance(unit:BattleState['units'][number],catalog:ContentCatalog) {
  const stats = unit.side === 'player' ? catalog.heroes[unit.defId].stats : catalog.enemies[unit.defId].stats;
  const haste=activeHaste(unit,catalog);
  const mobility=haste ? {move:stats.move+haste.movementBonus,jump:stats.jump} : stats;
  const moveBudget=(unit.entangled?.effect==='slowed' || unit.spikeSlowRound!==undefined)?Math.floor(mobility.move/2):mobility.move;
  return {mobility,moveBudget};
}

/** Canonical paths for a trusted snapshot (including AI spatial lookahead).
 * Occupancy is derived from that snapshot, never cached separately. */
export function movementRoutes(state: BattleState, unitId: number, catalog: ContentCatalog): Map<string, Route> {
  const unit = state.units.find(u => u.id === unitId)!;
  const map = catalog.maps[state.mapId];
  const {mobility,moveBudget}=movementAllowance(unit,catalog);
  const tiles = new Map(map.cells.map(c => [key(c), c]));
  const entryCost = battleEntryCost(state,catalog);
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
      const edge = movementEdgeCost(from, tile, terrain, mobility);
      if (edge === null) continue;
      const cost = current.cost + (entryCost?.(edge,cell) ?? edge);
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
  return { ok: true, cells: [...movementRoutes(checked.state, unitId, catalog).values()].sort(compare).map(({ cell, cost }) => ({ cell, cost })) };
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
  const route = movementRoutes(snapshot, unit.id, catalog).get(key(to));
  if (!route) return { ok: false, reason: 'unreachable' };
  const hazard=activeSpikeGrowthCells(snapshot,catalog);
  const spikeCells=hazard.length ? route.path.slice(1).filter(step=>hazard.some(patch=>key(step)===key(patch))) : [];
  // Expected terrain hazard hits ride along with the preview so resolution and
  // previews cannot drift apart. Hazard-free catalogs short-circuit to no work.
  const hazardHits=pathHazardHits(route.path,catalog.maps[snapshot.mapId],catalog);
  const turnEndHazard=previewTurnEndHazard(unit,to,map,catalog,summarizeTerrainHazardHits(hazardHits).total);
  return { ok: true, snapshot, preview: { ok: true, command, path: route.path, cost: route.cost,
    ...(spikeCells.length?{spikeCells}:{}), ...(hazardHits.length?{hazardHits}:{}), ...(turnEndHazard?{turnEndHazard}:{}) } };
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
    units: snapshot.units.map(u => u.id === unitId ? { ...closeStrikeWindow(u), cell: { ...to }, hasMoved: true } : u) };
  return { ok: true, projectedState, preview } as const;
}

/** Resolve the accepted move. Replay and undo must use this boundary, not spatial lookahead. */
export function moveUnit(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const moved = previewMovePosition(state, input, catalog); if (!moved.ok) return moved;
  const { projectedState, preview } = moved;
  const hazards = preview.hazardHits ?? [];
  if (hazards.length || preview.spikeCells) return resolveHazardMovement(projectedState,preview,hazards,catalog);
  return { ok: true, state: projectedState,
    events: [{ type: 'moved', unitId: preview.command.unitId, path: preview.path }] };
}


/** Resolve each entered cell before moving to the next. Terrain damage takes
 * precedence over Spike Growth on the same cell; defeat prevents every later
 * trigger and truncates the one moved event to the actual path. */
function resolveHazardMovement(state:BattleState,preview:MovePreview,hits:readonly TerrainHazardHit[],catalog:ContentCatalog):CommandResult {
  const id=preview.command.unitId;
  let actor=state.units.find(unit=>unit.id===id)!;
  const definition=actor.side==='player'?catalog.heroes[actor.defId]:catalog.enemies[actor.defId];
  const response=definition.damageTraits?.piercing;
  const physical:PhysicalDamage={type:'piercing',...(response?{response}:{})};
  const terrainByCell=new Map(hits.map(hit=>[key(hit.cell),hit] as const));
  const spikeCells=new Set(preview.spikeCells?.map(key));
  const affected:BattleEvent[]=[];
  let rng=state.rng, path=preview.path;
  let spikeTriggered=false;
  try {
    for (let index=1;index<path.length;index++) {
      const cell=path[index], cellKey=key(cell), hit=terrainByCell.get(cellKey);
      if (hit) {
        const packet=absorbDamage(actor,hit.damage);
        actor={...actor,...packet.health};
        affected.push({type:'terrainHazardTriggered',unitId:id,cell:hit.cell,trigger:hit.trigger,damage:hit.damage});
        appendDamage(affected,{targetId:id},packet);
      }
      if (actor.hp>0 && spikeCells.has(cellKey)) {
        spikeTriggered=true;
        const draw=rollDie(rng,SPIKE_GROWTH.die); rng=draw.rng;
        const multiplier=response==='resistant'?0.5:response==='vulnerable'?2:1;
        const packet=absorbDamage(actor,Math.max(MIN_HIT_DAMAGE,Math.floor(draw.value*multiplier)));
        actor={...actor,...packet.health};
        affected.push({type:'spikeGrowthTriggered',unitId:id,cell,natural:draw.value});
        appendDamage(affected,{targetId:id,physical},packet);
      }
      if (actor.hp===0) {
        actor={...actor,cell};
        path=path.slice(0,index+1);
        affected.push({type:'defeated',unitId:id});
        break;
      }
    }
    if (actor.hp>0 && spikeTriggered) {
      const draw=rollDie(rng,D20_SIDES); rng=draw.rng;
      const modifier=definition.stats.dexterity,total=draw.value+modifier,dc=SPIKE_GROWTH.dc,saved=total>=dc;
      affected.push({type:'saveRolled',unitId:id,natural:draw.value,modifier,total,dc,saved,saveKind:'reflex'});
      if (!saved) {
        actor={...actor,spikeSlowRound:state.round};
        affected.push({type:'spikeGrowthSlowed',unitId:id});
      }
    }
  } catch {return {ok:false,reason:'invalidState'};}
  const events:BattleEvent[]=[{type:'moved',unitId:id,path},...affected];
  const units=state.units.map(unit=>unit.id===id?clearDefeatedDefenses(actor):unit);
  return settleMovement(state,actor,units,events,catalog,rng);
}

/** Adopt the resolved actor, clear defeat references, and settle the outcome. */
function settleMovement(state:BattleState,actor:UnitState,units:readonly UnitState[],events:BattleEvent[],catalog:ContentCatalog,rng:RngState):CommandResult {
  if (actor.hp>0) return {ok:true,state:{...state,units,rng},events};
  const cleared=clearDefeatedControlEffects(clearDefeatedTaunts([...units],events),events);
  const outcome:BattleState['outcome']=!cleared.some(unit=>unit.side==='player' && unit.hp>0)?'playerLoss':
    !cleared.some(unit=>unit.side==='enemy' && unit.hp>0)?'playerWin':'ongoing';
  const settled={...state,units:releaseTerminalScopedEffects(cleared,outcome),rng,outcome} as const;
  if (outcome!=='ongoing') return {ok:true,state:settled,events:[...events,{type:'battleEnded',outcome}]};
  const next=advanceBattleTurn(settled,actor.id,state.commandCount,catalog);
  return next.ok ? {ok:true,state:next.state,events:[...events,...next.events]} : next;
}
