import { clearDefeatedDefenses, guardedEffect, removeDefenses, removeMovementBlock, removeTaunt, removeWeakened } from './effects';
import type { ContentCatalog, MapId } from '../content/types';
import { contentVersion, previewCommand, readBattleState, readReplay, type ReplayRead } from './battle';
import { resolveAttack } from './combat';
import { canonical } from './contentIdentity';
import { D20_SIDES, RNG_VERSION, RULES_VERSION, RULE_BOUNDS, STATE_FORMAT_VERSION } from './constants';
import { moveUnit } from './grid';
import { undoRecordedMove } from './movementUndo';
import { isIntegerIn, rollDie, seedRng } from './rng';
import type { BattleEvent, BattleState, Command, CommandResult, ReplayCommand, RejectionReason, UnitState } from './types';
import { HEALING_DRAUGHT_HP } from '../content/items';
import { draughtsSpent } from './draughts';
import { removeEntangled } from './entangle';
import { onMageShieldTurn } from './mageShield';
import { removeProne } from './trippingStrike';

export type InitiativeEntry = { readonly unitId: number; readonly side: UnitState['side']; readonly natural: number; readonly dexterity: number };
/** Legacy TurnManager.gd:101-108: total, Dexterity, player side, lower ID. IDs are unique, so the order is total. */
export function orderInitiative(entries: readonly InitiativeEntry[]): number[] {
  return [...entries].sort((a, b) => (b.natural + b.dexterity) - (a.natural + a.dexterity) || b.dexterity - a.dexterity ||
    Number(b.side === 'player') - Number(a.side === 'player') || a.unitId - b.unitId).map(e => e.unitId);
}
/**
 * Fresh battle at the replay `initial` boundary: one d20 + Dexterity per unit, rolled in ID order. Restart is a new
 * battle too (D7): the session calls this with a new seed, where legacy reused the seed (BattleController.gd:124,1336-1346).
 */
export function createBattle(mapId: MapId, seed: number, catalog: ContentCatalog): CommandResult {
  if (!isIntegerIn(seed, RULE_BOUNDS.uint32) || !Object.hasOwn(catalog.maps, mapId)) return { ok: false, reason: 'invalidState' };
  const units: UnitState[] = [...catalog.maps[mapId].spawns].sort((a, b) => a.id - b.id).map(s => {
    const common = { id: s.id, cell: { x: s.x, y: s.y }, hasMoved: false, hasActed: false };
    return s.side === 'heroes' ? { ...common, side: 'player', defId: s.unitId, hp: catalog.heroes[s.unitId].stats.maxHp }
      : { ...common, side: 'enemy', defId: s.unitId, hp: catalog.enemies[s.unitId].stats.maxHp };
  });
  let rng = seedRng(seed);
  const rolls = units.map(u => {
    const roll = rollDie(rng, D20_SIDES); rng = roll.rng;
    const stats = u.side === 'player' ? catalog.heroes[u.defId].stats : catalog.enemies[u.defId].stats;
    return { unitId: u.id, side: u.side, natural: roll.value, dexterity: stats.dexterity };
  });
  const initiative = orderInitiative(rolls);
  const checked = readBattleState({ format: STATE_FORMAT_VERSION, versions: { rules: RULES_VERSION, rng: RNG_VERSION, content: contentVersion(catalog) },
    seed, rng, mapId, units, initiative, activeIndex: 0, round: RULE_BOUNDS.round.min, outcome: 'ongoing', commandCount: 0 }, catalog);
  if (!checked.ok) return checked;
  return { ok: true, state: checked.state, events: [
    ...rolls.map((r): BattleEvent => ({ type: 'initiativeRolled', unitId: r.unitId, natural: r.natural, total: r.natural + r.dexterity })),
    { type: 'turnStarted', unitId: initiative[0], round: checked.state.round },
  ] };
}
/**
 * Wait: the only way a turn ends, for both sides. Advances past defeated units, adding a round on each wrap,
 * and clears the next unit's flags. An ongoing battle has a living unit on each side, so this ends within one wrap.
 */
export function endTurn(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const intent = previewCommand(state, input, catalog); if (!intent.ok) return intent;
  if (intent.command.type !== 'endTurn') return { ok: false, reason: 'malformedCommand' };
  const checked = readBattleState(state, catalog); if (!checked.ok) return checked;
  const snapshot = checked.state;
  let index = snapshot.activeIndex, round = snapshot.round;
  do {
    index = (index + 1) % snapshot.initiative.length;
    if (index === 0) {
      if (round === RULE_BOUNDS.round.max) return { ok: false, reason: 'invalidState' };
      round++;
    }
  } while (snapshot.units.find(u => u.id === snapshot.initiative[index])!.hp === 0);
  const next = snapshot.initiative[index];
  const nextUnit=snapshot.units.find(u => u.id === next)!;
  const expires = guardedEffect(nextUnit) !== null;
  const stands = nextUnit.prone!==undefined;
  const tauntedBy = snapshot.units.find(u=>u.id===intent.command.unitId)!.tauntedBy;
  const movementBlock = snapshot.units.find(u=>u.id===intent.command.unitId)!.movementBlock;
  const entangled = snapshot.units.find(u=>u.id===intent.command.unitId)!.entangled;
  const weakenedBy = snapshot.units.find(u => u.id === intent.command.unitId)!.weakenedBy;
  return { ok: true, state: { ...snapshot, activeIndex: index, round, commandCount: snapshot.commandCount + 1,
    units: snapshot.units.map(u => {
      if (u.id===intent.command.unitId) u=removeEntangled(removeWeakened(removeMovementBlock(removeTaunt(u))));
      if (u.id !== next) return clearDefeatedDefenses(u);
      return { ...onMageShieldTurn(removeDefenses(removeProne(u))), hasMoved: stands, hasActed: false };
    }) },
    events: [{ type: 'turnEnded', unitId: intent.command.unitId },
      ...(tauntedBy!==undefined?[{type:'tauntExpired' as const,unitId:intent.command.unitId,sourceId:tauntedBy}]:[]),
      ...(movementBlock!==undefined?[{type:'movementBlockExpired' as const,unitId:intent.command.unitId,...movementBlock}]:[]),
      ...(entangled ? [{type:'entangleExpired' as const,unitId:intent.command.unitId,...entangled}]:[]),
      ...(weakenedBy !== undefined ? [{ type: 'weakenedExpired' as const, unitId: intent.command.unitId, sourceId: weakenedBy }] : []),
      ...(expires ? [{ type: 'guardExpired' as const, unitId: next }] : []), { type: 'turnStarted', unitId: next, round },
      ...(stands ? [{type:'stoodFromProne' as const,unitId:next}] : [])] };
}
/** One entry point for every command; the type is read only after the shared intent check. */
export function dispatch(state: unknown, input: unknown, catalog: ContentCatalog): CommandResult {
  const intent = previewCommand(state, input, catalog); if (!intent.ok) return intent;
  if (intent.command.type === 'drinkDraught') {
    const snapshot = state as BattleState; // Shared intent validation checked this exact snapshot and actor.
    const preview = draughtEffect(snapshot, intent.command.unitId, catalog);
    if (!preview.ok) return preview;
    const { actor, healing, hp, ledger } = preview;
    return { ok: true, state: { ...snapshot, commandCount: snapshot.commandCount + 1,
      draughts: { ...ledger, used: { ...ledger.used, [actor.defId]: ledger.used[actor.defId] + 1 } },
      units: snapshot.units.map(unit => unit.id === actor.id ? { ...unit, hp, hasActed: true } : unit) },
      events: [{ type: 'healed', unitId: actor.id, healing, hp }] };
  }
  const resolve = { move: moveUnit, useAbility: resolveAttack, endTurn }[intent.command.type];
  return resolve(state, intent.command, catalog);
}

function draughtEffect(state: BattleState, unitId: number, catalog: ContentCatalog) {
  const actor = state.units.find(unit => unit.id === unitId)!;
  if (actor.side !== 'player' || !state.draughts) return { ok: false, reason: 'noDraught' } as const;
  const remaining = state.draughts.stock - draughtsSpent(state.draughts);
  if (!remaining) return { ok: false, reason: 'noDraught' } as const;
  if (actor.hasActed) return { ok: false, reason: 'alreadyActed' } as const;
  const healing = Math.min(HEALING_DRAUGHT_HP, catalog.heroes[actor.defId].stats.maxHp - actor.hp);
  if (!healing) return { ok: false, reason: 'fullHealth' } as const;
  return { ok: true, kind: 'drinkDraught', actor, healing, hp: actor.hp + healing, remaining, ledger: state.draughts } as const;
}

export function previewDraught(state: BattleState, command: Extract<Command, { type: 'drinkDraught' }>, catalog: ContentCatalog) {
  const intent = previewCommand(state, command, catalog);
  return intent.ok ? draughtEffect(state, command.unitId, catalog) : intent;
}
export type ReplayRun = { readonly ok: true; readonly state: BattleState; readonly events: readonly BattleEvent[] } | Extract<ReplayRead, { ok: false }> |
  { readonly ok: false; readonly reason: 'invalidReplay'; readonly index: number; readonly rejection: RejectionReason };
/**
 * Re-executes recorded commands from the initial boundary; creation's initiative events are not repeated. `initial` must be
 * exactly the battle its map and seed create, so a replay cannot start from chosen HP, dice, order or flags.
 */
export function replayBattle(input: unknown, catalog: ContentCatalog): ReplayRun {
  const read = readReplay(input, catalog); if (!read.ok) return read;
  const created = createBattle(read.replay.initial.mapId, read.replay.initial.seed, catalog);
  if (!created.ok || canonical(created.state) !== canonical(read.replay.initial)) return { ok: false, reason: 'invalidReplay' };
  return replayCommandSequence(created.state,read.replay.commands,catalog);
}
/** Reconstruct a validated history from its known entry boundary. */
export function replayCommandSequence(initial: BattleState, commands: readonly ReplayCommand[], catalog: ContentCatalog): ReplayRun {
  let state = initial; const events: BattleEvent[] = [];
  let previous: {before:BattleState;move:Extract<Command,{type:'move'}>} | null = null;
  for (const [index, command] of commands.entries()) {
    const before = state;
    const result = command.type === 'undoMove'
      ? previous && previous.move.unitId === command.unitId ? undoRecordedMove(previous.before,state,previous.move,catalog) : {ok:false,reason:'invalidState'} as const
      : dispatch(state, command, catalog);
    if (!result.ok) return { ok: false, reason: 'invalidReplay', index, rejection: result.reason };
    previous = command.type === 'move' ? {before,move:command} : null;
    state = result.state; events.push(...result.events);
  }
  return { ok: true, state, events };
}
