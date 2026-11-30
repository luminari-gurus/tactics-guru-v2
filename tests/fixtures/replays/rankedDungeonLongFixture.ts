import { BattleSession } from '../../../src/app/BattleSession';
import { acceptDungeonBattle, currentFloor, dungeonBattle, dungeonItem, floorMap, freshDungeon,
  stepDungeon, type DungeonState } from '../../../src/domain/dungeon';
import { ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY } from '../../../src/domain/dungeonEncounters';
import { neighbors } from '../../../src/domain/exploration';
import { type RankedDungeonReplayInput } from '../../../src/domain/rankedDungeonReplay';
import { journeyPreparation, walkWitness } from '../../helpers/dungeonFixtures';
import { fighterDecision } from '../../helpers/playerPolicy';
import { rankedDungeonFixture } from './rankedDungeonFixture';

function walkToDownstairs(state: DungeonState): number[] {
  const floor = currentFloor(state), map = floorMap(floor.descriptor);
  const stairs = floor.descriptor.downstairs;
  const parents = new Map<number, number>([[floor.position, -1]]);
  const queue = [floor.position];
  for (let i = 0; i < queue.length && !parents.has(stairs); i++) {
    for (const cell of neighbors(queue[i], map.width, map.height)) {
      if (!map.cells[cell] || parents.has(cell) || state.depth > 1 && cell === floor.descriptor.upstairs) continue;
      parents.set(cell, queue[i]);
      queue.push(cell);
    }
  }
  if (!parents.has(stairs)) throw Error('Benchmark cannot reach downstairs');
  const path: number[] = [];
  for (let cell = stairs; cell !== floor.position; cell = parents.get(cell)!) path.push(cell);
  return path.reverse();
}

/** Generate a legal four-floor replay using the existing Fighter acceptance policy. */
export function rankedDungeonLongFixture(backtrackPairs: number) {
  const runId = 'ranked-dungeon-long-v1';
  let state = freshDungeon(runId, rankedDungeonFixture.seed, ALL_PROCEDURAL_DUNGEON_ENCOUNTER_POLICY);
  const inputs: RankedDungeonReplayInput[] = [];
  let taunted = false, resolvedBattleCommands = 0;

  function walk(cells: number[]) {
    if (!cells.length) return;
    for (const destination of cells) {
      const moved = stepDungeon(state, { id: state.id, depth: state.depth, revision: state.revision, destination });
      if (!moved.ok) throw Error(moved.reason);
      state = moved.state;
    }
    inputs.push({ type: 'walk', cells });
  }

  for (let encounter = 0; encounter < 12; encounter++) {
    const cells: number[] = [];
    state = walkWitness(state, destination => cells.push(destination));
    inputs.push({ type: 'walk', cells });
    const source = dungeonBattle(state)!;
    const battle = new BattleSession(source.catalog, state.activeBattle!, state.activeBattle!.seed, undefined, true, source.battlefield);
    const decisions: Extract<RankedDungeonReplayInput, { type: 'combat' }>['decisions'][number][] = [];
    for (let action = 0; action < 500 && battle.state.outcome === 'ongoing'; action++) {
      if (battle.phase === 'enemy') {
        const accepted = battle.nextEnemy();
        if (!accepted) throw Error('Benchmark enemy stalled');
        battle.finishPresentation(accepted.token);
        continue;
      }
      // Record one active battle reload per floor. The policy uses no undo.
      if (encounter % 3 === 0 && decisions.length === 4) decisions.push({ type: 'reload' });
      const command = fighterDecision(battle.state, source.catalog, taunted);
      if (!battle.prepare(command).ok) throw Error('Benchmark player command rejected');
      const accepted = battle.confirm();
      if (!accepted) throw Error('Benchmark player stalled');
      battle.finishPresentation(accepted.token);
      taunted ||= command.type === 'useAbility' && command.abilityId === 'ability:taunt';
      decisions.push(command);
    }
    if (battle.state.outcome === 'ongoing') throw Error('Benchmark battle did not end');
    inputs.push({ type: 'combat', decisions });
    resolvedBattleCommands += battle.state.commandCount;
    const entry = state.encounterEntry!;
    const settled = acceptDungeonBattle(state, battle.state);
    if (!settled.ok) throw Error(settled.reason);
    state = settled.state;
    if (state.phase === 'defeat') break;

    const floor = currentFloor(state);
    if (floor.loot?.some(loot => loot.cell === entry.contact && loot.remaining) &&
      !(state.depth > 1 && entry.contact === floor.descriptor.upstairs) &&
      !(floor.completed === 3 && entry.contact === floor.descriptor.downstairs)) walk([entry.contact]);
    for (let choice = journeyPreparation(state); choice; choice = journeyPreparation(state)) {
      const next = dungeonItem(state, choice);
      if (!next.ok) throw Error(next.reason);
      state = next.state;
      const { runId, revision, itemRevision, encounterId, boundaryId, ...intent } = choice;
      inputs.push({ type: 'item', choice: intent });
    }
    if (floor.completed !== 3) continue;
    const path = walkToDownstairs(state);
    if (state.depth === 1 && backtrackPairs) {
      if (path.length < 2) throw Error('Benchmark needs a safe backtracking step');
      const origin = currentFloor(state).position;
      walk(Array.from({ length: backtrackPairs * 2 }, (_, i) => i % 2 ? origin : path[0]));
    }
    walk(path);
  }
  if (state.phase !== 'defeat') throw Error('Benchmark fixture needs a terminal defeat');
  return { replay: { ...rankedDungeonFixture, runId, inputs }, resolvedBattleCommands };
}
