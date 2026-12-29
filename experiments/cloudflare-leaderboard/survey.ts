import { rankedDungeonV3 as pins } from '../../src/domain/rankedDungeonVersions';
import { BattleSession } from '../../src/app/BattleSession';
import { acceptDungeonBattle, currentFloor, dungeonBattle, dungeonItem, floorMap, freshRankedDungeon,
  stepDungeon, type DungeonState } from '../../src/domain/dungeon';
import { neighbors } from '../../src/domain/exploration';
import { type RankedDungeonReplayInput } from '../../src/domain/rankedDungeonReplay';
import { journeyPreparation, walkWitness } from '../../tests/helpers/dungeonFixtures';
import { fighterDecision } from '../../tests/helpers/playerPolicy';

function pathTo(state: DungeonState, target: number): number[] {
  const floor = currentFloor(state), map = floorMap(floor.descriptor);

  const parents = new Map<number, number>([[floor.position, -1]]);
  const queue = [floor.position];
  for (let i = 0; i < queue.length && !parents.has(target); i++) {
    for (const cell of neighbors(queue[i], map.width, map.height)) {
      if (!map.cells[cell] || parents.has(cell) || cell === floor.descriptor.upstairs ||
        cell === floor.descriptor.downstairs && cell !== target) continue;
      parents.set(cell, queue[i]);
      queue.push(cell);
    }
  }
  if (!parents.has(target)) throw Error('Unreachable survey destination');
  const path: number[] = [];
  for (let cell = target; cell !== floor.position; cell = parents.get(cell)!) path.push(cell);
  return path.reverse();
}

// One mask per encounter, grouped by floor. Bit n spends player turn n
// waiting for enemies to approach before using the Fighter policy.
const waits = [
  1, 2, 0, 0,
  6, 0, 5, 0,
  4, 6, 0,
  0, 0, 0, 3,
  0, 0, 2, 2,
  0, 0, 4,
  3, 0, 2,
  0, 0, 0,
  4, 0, 0,
  0,
];

export function surveyReplay() {
  const seed = 1761, runId = 'fictional-survey-v3';
  let state = freshRankedDungeon(runId, seed, pins);
  const inputs: RankedDungeonReplayInput[] = [];

  function walk(cells: number[]) {
    if (!cells.length) return;
    for (const destination of cells) {
      const moved = stepDungeon(state, { id: state.id, depth: state.depth, revision: state.revision, destination });
      if (!moved.ok) throw Error(moved.reason);
      state = moved.state;
    }
    inputs.push({ type: 'walk', cells });
  }

  for (const mask of waits) {
    const cells: number[] = [];
    state = walkWitness(state, destination => cells.push(destination));
    inputs.push({ type: 'walk', cells });
    const source = dungeonBattle(state)!;
    let turn = 0;
    const battle = new BattleSession(source.catalog, state.activeBattle!, state.activeBattle!.seed, undefined, true, source.battlefield);
    const decisions: Extract<RankedDungeonReplayInput, { type: 'combat' }>['decisions'][number][] = [];
    for (let action = 0; action < 160 && battle.state.outcome === 'ongoing'; action++) {
      if (battle.phase === 'enemy') {
        const accepted = battle.nextEnemy();
        if (!accepted) throw Error('Survey enemy stalled');
        battle.finishPresentation(accepted.token);
        continue;
      }
      // Exercise active battle restoration before continuing the same fight.
      if (decisions.length === 4) decisions.push({ type: 'reload' });
      const actor = battle.state.units.find(u => u.id === battle.state.initiative[battle.state.activeIndex])!;
      const wait = turn < 3 && (mask & (1 << turn)) !== 0;
      const command = wait && !actor.hasActed && !actor.hasMoved
        ? { type: 'endTurn', unitId: actor.id } as const
        : fighterDecision(battle.state, source.catalog, true);
      if (command.type === 'endTurn') turn++;
      if (!battle.prepare(command).ok) throw Error('Survey player command rejected');
      const accepted = battle.confirm();
      if (!accepted) throw Error('Survey player stalled');
      battle.finishPresentation(accepted.token);
      decisions.push(command);
    }
    if (battle.state.outcome === 'ongoing') throw Error('Unfinished survey battle');
    inputs.push({ type: 'combat', decisions });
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
    if (floor.completed !== floor.descriptor.encounters.length) continue;
    // Scan the open interiors of four cleared arenas in alternating rows.
    // Leave the two stair rows for arrival and departure.
    if (state.depth >= 4 && state.depth <= 7) {
      const { width, height } = floorMap(floor.descriptor);
      walk(pathTo(state, 2 * width + 1));
      for (let row = 2; row < height - 2; row++) {
        const cells = Array.from({ length: width - 2 }, (_, i) => row * width + i + 1);
        if (row % 2) cells.reverse();
        walk(row === 2 ? cells.slice(1) : cells);
      }
    }
    walk(pathTo(state, floor.descriptor.downstairs));
  }
  if (state.phase !== 'defeat') throw Error('Survey needs a terminal defeat');
  return {
    version: pins.replayVersion,
    versions: { rules: pins.rulesVersion, rng: pins.rngVersion, content: pins.contentVersion },
    rulesetId: pins.id, encounterPolicy: pins.encounterPolicy, runId, seed, inputs,
  };
}
