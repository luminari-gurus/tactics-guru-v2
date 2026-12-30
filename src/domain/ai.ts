import { recklessCharge } from '../content/abilities';
import type { Ability, CellPosition, ContentCatalog, MapRecord } from '../content/types';
import { previewCommand, readBattleState } from './battle';
import { previewAttack, previewSupportAbility, type AttackPreview } from './combat';
import { D20_SIDES, NATURAL_AUTO_MISS, NATURAL_CRITICAL } from './constants';
import { movementRoutes, previewMovePosition, previewMovement } from './grid';
import { battleEntryCost, battleLineOfSightBlocked } from './battleTerrain';
import { activeSolidFogCells } from './solidFog';
import { manhattanDistance } from './targeting';
import { cellKey, routeDistances } from './routes';
import { endOfTurnHazard, pathHazardHits, summarizeTerrainHazardHits, type TerrainHazardHit } from './terrainHazards';
import { dispatch } from './turns';
import type { BattleEvent, BattleState, Command, Rejection, UnitState } from './types';
import { isDenseArray, isPlainRecord } from './validation';
import { combatStats, formationAccuracy, tauntSource, weakenedImmune } from './effects';
import { HEAL_GOBLIN_IDS } from '../content/constants';

export type EnemyRejection = Rejection | { readonly ok: false; readonly reason: 'notEnemyUnit' };
export type EnemyPlan = { readonly ok: true; readonly commands: readonly Command[] } | EnemyRejection;
export type EnemyRun = ({ readonly ok: true; readonly state: BattleState } |
  (EnemyRejection & { readonly state: BattleState | undefined })) &
  { readonly commands: readonly Command[]; readonly events: readonly BattleEvent[] };

/** The shared reader requires ID order; accept equivalent permutations without mutating the caller's units. */
function readEnemyState(input: unknown, catalog: ContentCatalog) {
  // Check descriptors before copying: spread would erase hidden fields/prototypes and invoke getters.
  if (!isPlainRecord(input) || !Reflect.ownKeys(input).every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(input, key)!;
    return descriptor.enumerable && Object.hasOwn(descriptor, 'value');
  }) || !Object.hasOwn(input, 'units') || !isDenseArray(input.units) || !input.units.every(u => {
    if (!isPlainRecord(u)) return false;
    const id = Object.getOwnPropertyDescriptor(u, 'id');
    return id !== undefined && id.enumerable && Object.hasOwn(id, 'value') && typeof id.value === 'number';
  })) return { ok: false, reason: 'invalidState' } as const;
  // Only IDs are inspected here; the shared reader still owns all remaining state/unit validation.
  const units = [...input.units] as { id: number }[];
  return readBattleState({ ...input, units: units.sort((a, b) => a.id - b.id) }, catalog);
}
type Position = { readonly cell: CellPosition; readonly cost: number; readonly state: BattleState; readonly spikeRisk?:number; readonly hazardRisk?:number; readonly move?: Command };
type AttackCandidate = Position & { readonly command: Extract<Command, { type: 'useAbility' }>; readonly score: number; readonly targetId: number };
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const cellOrder = (a: Position, b: Position) => a.cell.y - b.cell.y || a.cell.x - b.cell.x;
/** Deterministic terrain-hazard exposure for a candidate position: the fixed
 * path damage plus the guaranteed end-of-turn burn when the actor would still
 * be alive at its own turn end on a hazard cell. Hazard damage is content, not
 * chance — no RNG is drawn and no future roll is inspected. */
function hazardExposure(hits: readonly TerrainHazardHit[] | undefined, destination: CellPosition, hp: number,
  map: MapRecord, catalog: ContentCatalog): number {
  const pathDamage = hits ? summarizeTerrainHazardHits(hits).total : 0;
  const burn = endOfTurnHazard({ cell: destination, hp: hp - pathDamage }, map, catalog);
  return pathDamage + (burn?.damage ?? 0);
}
/** Sum damage across all equally likely d20 faces. Previews supply every combat modifier; no RNG is drawn. */
function damageScore(preview: AttackPreview, targetHp: number, capOverkill = false): number {
  let score = 0;
  for (let natural = 1; natural <= D20_SIDES; natural++) {
    const damage = natural === NATURAL_CRITICAL ? preview.criticalDamage :
      natural !== NATURAL_AUTO_MISS && natural + preview.bonus >= preview.armorClass ? preview.damage : 0;
    score += capOverkill ? Math.min(damage,targetHp) : damage;
    if (damage > 0 && damage < targetHp && preview.push?.ok) score++;
  }
  return score;
}
const attackOrder = (a: AttackCandidate, b: AttackCandidate) => b.score - a.score || (a.hazardRisk??0)-(b.hazardRisk??0) || (a.spikeRisk??0)-(b.spikeRisk??0) || a.cost - b.cost ||
  a.targetId - b.targetId || lexical(a.command.abilityId, b.command.abilityId) || cellOrder(a, b);

/** Ordered optional move, optional useful ability, then Wait; reconstructs an accepted plan's remainder. */
export function planEnemyTurn(input: unknown, unitId: number, catalog: ContentCatalog): EnemyPlan {
  const checked = readEnemyState(input, catalog); if (!checked.ok) return checked;
  const state = checked.state;
  const wait = { type: 'endTurn', unitId } as const;
  const intent = previewCommand(state, wait, catalog); if (!intent.ok) return intent;
  const actor = state.units.find(u => u.id === unitId)!;
  if (actor.side !== 'enemy') return { ok: false, reason: 'notEnemyUnit' };
  // An attack commits the last decision before Wait, even when movement was unused.
  if (actor.hasActed) return { ok: true, commands: [wait] };
  const map = catalog.maps[state.mapId];
  // Fixed hazard damage at or above the actor's effective HP is a guaranteed
  // defeat, so those movement positions are never candidates. The origin is
  // retained for a last attack if there is no survivable escape.
  const survivable = (risk: number) => risk < actor.hp + (actor.falseLifeHp ?? 0);
  const originRisk = hazardExposure(undefined, actor.cell, actor.hp + (actor.falseLifeHp ?? 0), map, catalog);
  const positions: Position[] = [{ cell: actor.cell, cost: 0, state, hazardRisk: originRisk }];
  if (!actor.hasMoved) {
    const reachable = previewMovement(state, unitId, catalog); if (!reachable.ok) return reachable;
    for (const { cell, cost } of reachable.cells) {
      if (cost === 0) continue;
      const move = { type: 'move', unitId, to: cell } as const;
      const moved = previewMovePosition(state, move, catalog);
      if (!moved.ok) continue;
      const hazardRisk = hazardExposure(moved.preview.hazardHits, cell, actor.hp + (actor.falseLifeHp ?? 0), map, catalog);
      if (!survivable(hazardRisk)) continue;
      positions.push({ cell, cost, state: moved.projectedState, spikeRisk:moved.preview.spikeCells?.length, hazardRisk, move });
    }
  }
  // Even when all attack goals are blocked, a lethal current tile makes
  // staying put worse than a survivable evacuation. Reuse the screened legal
  // move candidates, without drawing RNG or granting an extra move.
  const evacuation = !survivable(originRisk) ? positions.filter(p => p.move)
    .sort((a,b) => (a.hazardRisk??0)-(b.hazardRisk??0) || (a.spikeRisk??0)-(b.spikeRisk??0) ||
      a.cost-b.cost || cellOrder(a,b))[0] : undefined;
  const source=tauntSource(actor,state.units);
  const targets = state.units.filter(u => u.side === 'player' && u.hp > 0 && (!source || u.id===source.id)).sort((a, b) => a.id - b.id);
  const abilities = Object.values(catalog.abilities).filter(a => ['attack','shieldBash','weakeningHex','healGoblin'].includes(a.kind) && a.owners.includes(actor.defId))
    .sort((a, b) => lexical(a.id, b.id));
  const abilityTargets = (ability: Ability) => ability.kind === 'healGoblin' ? state.units.filter(u =>
    u.id !== actor.id && u.side === actor.side && u.side === 'enemy' && u.hp > 0 && u.hp < catalog.enemies[u.defId].stats.maxHp &&
    HEAL_GOBLIN_IDS.some(id => id === u.defId)).sort((a,b) => a.id - b.id) :
    ability.kind === 'weakeningHex' ? targets.filter(u => u.weakenedBy === undefined && !weakenedImmune(u, catalog)) : targets;
  const supportScore = (snapshot: BattleState, command: Extract<Command,{type:'useAbility'}>, target: UnitState) => {
    const preview = previewSupportAbility(snapshot, command, catalog);
    if (!preview.ok) return 0;
    if (preview.kind === 'healGoblin') return D20_SIDES * preview.healing;
    const power = target.side === 'player' ? catalog.heroes[target.defId].stats.power : catalog.enemies[target.defId].stats.power;
    return preview.failedSaveFaces * Math.max(1, combatStats(target, catalog).accuracy + power);
  };
  const attacks: AttackCandidate[] = [];
  // A charge already includes the entire move. Compare actual HP at stake
  // (no overkill reward) and price −2 AC as two extra d20 faces of one
  // ordinary counterattack. Both attacks use the same 20-face scale.
  if (actor.defId === 'orc_berserker' && !actor.hasMoved) for (const target of targets) {
    const command = {type:'useAbility',unitId,abilityId:recklessCharge.id,target:{unitId:target.id}} as const;
    const preview = previewAttack(state,command,catalog);
    if (!preview.ok || !preview.charge || target.side !== 'player') continue;
    const {cost,command:{to:cell},spikeCells} = preview.charge;
    const hazardRisk = hazardExposure(preview.charge.hazardHits, cell, actor.hp + (actor.falseLifeHp ?? 0), map, catalog);
    if (!survivable(hazardRisk)) continue;
    const counter = catalog.abilities['ability:basic_attack'];
    const exposure = counter?.kind === 'attack' ? 2 * (counter.baseDamage + catalog.heroes[target.defId].stats.power) : 0;
    const score = damageScore(preview,target.hp+(target.falseLifeHp??0),true)-exposure;
    if (score>0) attacks.push({state,cell,cost,spikeRisk:spikeCells?.length,hazardRisk,command,score,targetId:target.id});
  }
  for (const position of positions) for (const ability of abilities) for (const target of abilityTargets(ability)) {
    const command = { type: 'useAbility', unitId, abilityId: ability.id, target: { unitId: target.id } } as const;
    if (ability.kind === 'attack' || ability.kind === 'shieldBash') {
      const preview = previewAttack(position.state, command, catalog);
      if (preview.ok) attacks.push({ ...position, command,
        score: actor.defId==='orc_berserker' ? damageScore(preview,target.hp+(target.falseLifeHp??0),true)
          : damageScore(preview,target.hp), targetId: target.id });
    } else {
      const score = supportScore(position.state, command, target);
      if (score > 0) attacks.push({ ...position, command, score, targetId: target.id });
    }
  }
  const best = attacks.sort(attackOrder).find(candidate => !evacuation || survivable(candidate.hazardRisk??0));
  if (best) return { ok: true, commands: [...(best.move ? [best.move] : []), best.command, wait] };
  const occupied = new Set(state.units.filter(u => u.hp > 0 && u.id !== actor.id).map(u => cellKey(u.cell)));
  const stats = catalog.enemies[actor.defId].stats;
  const fog = activeSolidFogCells(state,catalog);
  // Preserve existing Ice-only pursuit; with active fog price entries in both directions.
  const entryCost = fog.length ? battleEntryCost(state,catalog,fog) : undefined;
  const goals: { cell: CellPosition; targetId: number; abilityId: string }[] = [];
  for (const ability of abilities) for (const target of abilityTargets(ability)) for (const cell of map.cells) {
    const distance = manhattanDistance(cell, target.cell);
    if (occupied.has(cellKey(cell)) || !catalog.terrains[cell.terrainId].walkable || distance < ability.rangeMin ||
      distance > ability.rangeMax || battleLineOfSightBlocked(catalog,state,cell,target.cell,fog)) continue;
    if (ability.kind !== 'attack' && ability.kind !== 'shieldBash' && supportScore({ ...state, units: state.units.map(u => u.id === unitId ? { ...u, cell: { x: cell.x, y: cell.y } } : u) },
      { type: 'useAbility', unitId, abilityId: ability.id, target: { unitId: target.id } }, target) <= 0) continue;
    goals.push({cell, targetId: target.id, abilityId: ability.id});
  }
  const formationAt = (p: Position) => formationAccuracy(p.state.units.find(u => u.id === unitId)!, p.state.units, catalog);
  const pursue = (costOfEntry: typeof entryCost, safeOnly = false) => {
    const fromOrigin = routeDistances(map, catalog, stats, actor.cell, occupied, false, costOfEntry);
    const goal = goals.flatMap(g => {
      const cost = fromOrigin.get(cellKey(g.cell));
      return cost === undefined ? [] : [{...g, cost}];
    }).sort((a,b) => a.cost-b.cost || a.targetId-b.targetId || lexical(a.abilityId,b.abilityId) || a.cell.y-b.cell.y || a.cell.x-b.cell.x)[0];
    if (!goal) return undefined;
    const remaining = routeDistances(map, catalog, stats, goal.cell, occupied,true,costOfEntry);
    return positions.filter(p => p.move && (!safeOnly || !p.hazardRisk) && (remaining.get(cellKey(p.cell)) ?? Infinity) < goal.cost)
      .sort((a,b) => remaining.get(cellKey(a.cell))! - remaining.get(cellKey(b.cell))! ||
        (a.hazardRisk??0)-(b.hazardRisk??0) || (a.spikeRisk??0)-(b.spikeRisk??0) || formationAt(b) - formationAt(a) || a.cost-b.cost || cellOrder(a,b))[0];
  };
  // Pursue a strike cell along hazard-free terrain when such a route exists,
  // even if it requires backing away from the closest (potentially lethal)
  // goal. Infinity excludes hazard entries from both distance searches without
  // modifying movement rules. A waypoint is still selected only from the real
  // move previews above: the canonical path may differ from the safe distance
  // path, so an apparently safe destination is not enough.
  // If no hazard-free route makes progress, search *turn endpoints* rather
  // than walking-distance edges. A tile can be survivable to cross but lethal
  // to stop on. Future edges use the same canonical paths as real movement,
  // charging both path hits and end-of-turn damage against one HP budget.
  // This is spatial lookahead on the current board, not a prediction of
  // intervening player actions or random damage.
  const pursueSurvivable = () => {
    type Step = { cell: CellPosition; risk: number; turns: number; cost: number; first: Position };
    const hp = actor.hp + (actor.falseLifeHp ?? 0);
    const goalCells = new Set(goals.map(g => cellKey(g.cell)));
    const order = (a: Step, b: Step) => a.risk-b.risk || a.turns-b.turns || a.cost-b.cost ||
      (a.first.spikeRisk??0)-(b.first.spikeRisk??0) || formationAt(b.first)-formationAt(a.first) ||
      a.first.cost-b.first.cost || cellOrder(a.first,b.first) || a.cell.y-b.cell.y || a.cell.x-b.cell.x;
    const queue: Step[] = [], best = new Map<string, Step>();
    const offer = (step: Step) => {
      const key = cellKey(step.cell), previous = best.get(key);
      if (step.risk >= hp || (previous && order(previous, step) <= 0)) return;
      best.set(key,step); queue.push(step);
    };
    for (const position of positions) if (position.move)
      offer({cell:position.cell,risk:position.hazardRisk??0,turns:1,cost:position.cost,first:position});
    while (queue.length) {
      queue.sort(order);
      const current = queue.shift()!;
      if (best.get(cellKey(current.cell)) !== current) continue;
      if (goalCells.has(cellKey(current.cell))) return current.first;
      const projected = {...state,units:state.units.map(u => u.id===unitId ? {...u,cell:current.cell} : u)};
      for (const route of movementRoutes(projected,unitId,catalog).values()) {
        if (!route.cost || cellKey(route.cell)===cellKey(actor.cell)) continue;
        const risk = hazardExposure(pathHazardHits(route.path,map,catalog),route.cell,hp-current.risk,map,catalog);
        offer({cell:route.cell,risk:current.risk+risk,turns:current.turns+1,cost:current.cost+route.cost,first:current.first});
      }
    }
    return undefined;
  };
  const hazardCells = new Set(map.cells.filter(cell => catalog.terrains[cell.terrainId].hazard).map(cellKey));
  const safeEntryCost = (base: number, destination: CellPosition) =>
    hazardCells.has(cellKey(destination)) ? Infinity : entryCost?.(base,destination) ?? base;
  const closer = hazardCells.size ? pursue(safeEntryCost, true) ?? pursueSurvivable() : pursue(entryCost);
  const destination = closer ?? evacuation;
  if (destination) return { ok: true, commands: [destination.move!, wait] };
  return { ok: true, commands: [wait] };
}

/** A rejection reports the accepted prefix. The caller adopts that snapshot and records only accepted commands. */
export function runEnemyTurn(input: unknown, unitId: number, catalog: ContentCatalog): EnemyRun {
  const checked = readEnemyState(input, catalog);
  if (!checked.ok) return { ...checked, state: undefined, commands: [], events: [] };
  const plan = planEnemyTurn(checked.state, unitId, catalog);
  if (!plan.ok) return { ...plan, state: checked.state, commands: [], events: [] };
  let state = checked.state;
  const commands: Command[] = [], events: BattleEvent[] = [];
  for (const command of plan.commands) {
    const result = dispatch(state, command, catalog);
    if (!result.ok) return { ...result, state, commands, events };
    state = result.state; commands.push(command); events.push(...result.events);
    if (state.outcome !== 'ongoing' || state.initiative[state.activeIndex]!==unitId) break;
  }
  return { ok: true, state, commands, events };
}
