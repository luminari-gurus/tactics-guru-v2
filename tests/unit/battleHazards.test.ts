import { assert, describe, expect, it } from 'vitest';
import { battleCatalog } from '../../src/content/catalog';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord, TerrainHazardTrigger, TerrainId, TerrainRecord } from '../../src/content/types';
import { canonical } from '../../src/domain/contentIdentity';
import { projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { DRIVING_BASH_CANDIDATE } from '../../src/domain/drivingBash';
import { FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { moveUnit, previewMovement } from '../../src/domain/grid';
import { MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { rollDie } from '../../src/domain/rng';
import { undoRecordedMove } from '../../src/domain/movementUndo';
import { encodeBattleSave, decodeBattleSave } from '../../src/domain/saveEnvelope';
import { SPIKE_GROWTH, SPIKE_GROWTH_CANDIDATE } from '../../src/domain/spikeGrowth';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleEvent, BattleState, Command } from '../../src/domain/types';

/** Legacy Quarry Shaft spike_trap parity: 2 damage on crossing/entry at move cost 1. */
const spikeTerrain = (triggers: readonly TerrainHazardTrigger[] = ['crossing', 'entry'], damage = 2): TerrainRecord =>
  ({ id: 'spikes', surfaceAssetId: 'asset:terrain_grass', moveCost: 1, walkable: true, blocksLineOfSight: false, hazard: { triggers: [...triggers], damage } });
/** Legacy Ember lava_burn parity: 3 damage on crossing/entry/end turn at move cost 2. */
const lavaTerrain = (triggers: readonly TerrainHazardTrigger[] = ['crossing', 'entry', 'endOfTurn'], damage = 3): TerrainRecord =>
  ({ id: 'lava', surfaceAssetId: 'asset:terrain_grass', moveCost: 2, walkable: true, blocksLineOfSight: false, hazard: { triggers: [...triggers], damage } });

const MAP_ID = 'map:hazard_witness';
function witnessCatalog(cells: Record<number, TerrainId> = {}, terrains: Record<string, TerrainRecord> = {}): ContentCatalog {
  const map: MapRecord = {
    id: MAP_ID, width: 8, height: 1,
    cells: Array.from({ length: 8 }, (_, x) => ({ x, y: 0, elevation: 0, terrainId: cells[x] ?? 'grass' })),
    spawns: [{ id: 1, side: 'heroes', unitId: 'fighter', x: 0, y: 0 }, { id: 2, side: 'enemies', unitId: 'goblin_grunt', x: 7, y: 0 }],
  };
  return { ...battleCatalog, maps: { [MAP_ID]: map }, terrains: { ...battleCatalog.terrains, ...terrains } };
}
function start(cells: Record<number, TerrainId> = {}, terrains: Record<string, TerrainRecord> = {}) {
  const catalog = witnessCatalog(cells, terrains);
  const created = createBattle(MAP_ID, 11, catalog);
  assert(created.ok);
  return { catalog, state: created.state };
}
const active = (state: BattleState, id: number): BattleState => ({ ...state, activeIndex: state.initiative.indexOf(id) });
const unit = (state: BattleState, id: number) => state.units.find(u => u.id === id)!;
const moveTo = (unitId: number, x: number) => ({ type: 'move', unitId, to: { x, y: 0 } }) as const;
const wait = (unitId: number): Command => ({ type: 'endTurn', unitId });
/** Wait on the active unit until `id` holds the initiative slot with a fresh move. */
function freshTurn(state: BattleState, catalog: ContentCatalog, id: number): BattleState {
  let current = state;
  for (let turns = 0; turns < 4; turns++) {
    if (current.initiative[current.activeIndex] === id && !unit(current, id).hasMoved) return current;
    const result = dispatch(current, wait(current.initiative[current.activeIndex]), catalog);
    assert(result.ok);
    current = result.state;
  }
  assert(current.initiative[current.activeIndex] === id && !unit(current, id).hasMoved);
  return current;
}
type Of<T extends BattleEvent['type']> = Extract<BattleEvent, { type: T }>;

describe('terrain hazard movement hooks', () => {
  it('fires crossing once per intermediate hazard cell and entry only at the destination', () => {
    const { catalog, state } = start({ 2: 'spikes' }, { spikes: spikeTerrain() });
    const result = dispatch(active(state, 1), moveTo(1, 3), catalog);
    assert(result.ok);
    expect(result.events).toEqual([
      { type: 'moved', unitId: 1, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }] },
      { type: 'terrainHazardTriggered', unitId: 1, cell: { x: 2, y: 0 }, trigger: 'crossing', damage: 2 },
      { type: 'damaged', unitId: 1, damage: 2, hp: 16 },
    ]);
    expect(unit(result.state, 1).hp).toBe(16);
    expect(unit(result.state, 1).cell).toEqual({ x: 3, y: 0 });
  });

  it('fires entry at a hazard destination and never also fires crossing there', () => {
    const { catalog, state } = start({ 2: 'spikes' }, { spikes: spikeTerrain() });
    const result = dispatch(active(state, 1), moveTo(1, 2), catalog);
    assert(result.ok);
    expect(result.events).toEqual([
      { type: 'moved', unitId: 1, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }] },
      { type: 'terrainHazardTriggered', unitId: 1, cell: { x: 2, y: 0 }, trigger: 'entry', damage: 2 },
      { type: 'damaged', unitId: 1, damage: 2, hp: 16 },
    ]);
  });

  it('keeps trigger subsets exact: crossing-only ignores the stop cell, entry-only ignores passes', () => {
    const crossOnly = start({ 2: 'spikes' }, { spikes: spikeTerrain(['crossing']) });
    const stop = dispatch(active(crossOnly.state, 1), moveTo(1, 2), crossOnly.catalog);
    assert(stop.ok);
    expect(stop.events).toEqual([{ type: 'moved', unitId: 1, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }] }]);
    const pass = dispatch(active(crossOnly.state, 1), moveTo(1, 3), crossOnly.catalog);
    assert(pass.ok);
    expect(pass.events[1]).toMatchObject({ type: 'terrainHazardTriggered', cell: { x: 2, y: 0 }, trigger: 'crossing', damage: 2 });

    const entryOnly = start({ 2: 'spikes' }, { spikes: spikeTerrain(['entry']) });
    const passThrough = dispatch(active(entryOnly.state, 1), moveTo(1, 3), entryOnly.catalog);
    assert(passThrough.ok);
    expect(passThrough.events).toEqual([{ type: 'moved', unitId: 1, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }] }]);
    const arrive = dispatch(active(entryOnly.state, 1), moveTo(1, 2), entryOnly.catalog);
    assert(arrive.ok);
    expect(arrive.events[1]).toMatchObject({ type: 'terrainHazardTriggered', cell: { x: 2, y: 0 }, trigger: 'entry', damage: 2 });
  });

  it('charges hazard move costs through the shared edge rule', () => {
    const plain = start({}, {});
    const spiky = start({ 1: 'spikes' }, { spikes: spikeTerrain() });
    const molten = start({ 1: 'lava' }, { lava: lavaTerrain() });
    const costAt = (fixture: { state: BattleState; catalog: ContentCatalog }, x: number) => {
      const reach = previewMovement(active(fixture.state, 1), 1, fixture.catalog);
      assert(reach.ok);
      return reach.cells.find(cell => cell.cell.x === x)?.cost;
    };
    expect(costAt(plain, 1)).toBe(1);
    expect(costAt(spiky, 1)).toBe(1);
    expect(costAt(molten, 1)).toBe(2);
  });

  it('fires entry again on every later arrival without per-battle memory', () => {
    const { catalog, state } = start({ 2: 'spikes' }, { spikes: spikeTerrain() });
    let current = active(state, 1);
    const first = dispatch(current, moveTo(1, 2), catalog);
    assert(first.ok); current = first.state;
    expect(unit(current, 1).hp).toBe(16);
    current = freshTurn(current, catalog, 1);
    const away = dispatch(current, moveTo(1, 1), catalog);
    assert(away.ok);
    // The origin of a move never fires, even when it is a hazard cell.
    expect(away.events).toEqual([{ type: 'moved', unitId: 1, path: [{ x: 2, y: 0 }, { x: 1, y: 0 }] }]);
    expect(unit(away.state, 1).hp).toBe(16);
    current = freshTurn(away.state, catalog, 1);
    const again = dispatch(current, moveTo(1, 2), catalog);
    assert(again.ok);
    expect(again.events).toEqual([
      { type: 'moved', unitId: 1, path: [{ x: 1, y: 0 }, { x: 2, y: 0 }] },
      { type: 'terrainHazardTriggered', unitId: 1, cell: { x: 2, y: 0 }, trigger: 'entry', damage: 2 },
      { type: 'damaged', unitId: 1, damage: 2, hp: 14 },
    ]);
  });

  it('burns an entering unit at turn end for the legacy enter-plus-end-turn total', () => {
    const { catalog, state } = start({ 1: 'lava' }, { lava: lavaTerrain() });
    const entered = dispatch(active(state, 1), moveTo(1, 1), catalog);
    assert(entered.ok);
    expect(entered.events).toEqual([
      { type: 'moved', unitId: 1, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }] },
      { type: 'terrainHazardTriggered', unitId: 1, cell: { x: 1, y: 0 }, trigger: 'entry', damage: 3 },
      { type: 'damaged', unitId: 1, damage: 3, hp: 15 },
    ]);
    const ended = dispatch(entered.state, wait(1), catalog);
    assert(ended.ok);
    expect(ended.events[0]).toEqual({ type: 'terrainHazardTriggered', unitId: 1, cell: { x: 1, y: 0 }, trigger: 'endOfTurn', damage: 3 });
    expect(ended.events[1]).toEqual({ type: 'damaged', unitId: 1, damage: 3, hp: 12 });
    expect(ended.events[2]).toMatchObject({ type: 'turnEnded', unitId: 1 });
    expect(ended.events[ended.events.length - 1]).toMatchObject({ type: 'turnStarted', unitId: 2 });
    expect(unit(ended.state, 1).hp).toBe(12); // legacy enter (3) plus end turn (3)
  });

  it('burns a waiting unit occupying lava at its own turn end only', () => {
    const { catalog, state } = start({ 0: 'lava' }, { lava: lavaTerrain() });
    const ended = dispatch(active(state, 1), wait(1), catalog);
    assert(ended.ok);
    expect(ended.events[0]).toEqual({ type: 'terrainHazardTriggered', unitId: 1, cell: { x: 0, y: 0 }, trigger: 'endOfTurn', damage: 3 });
    expect(ended.events[1]).toEqual({ type: 'damaged', unitId: 1, damage: 3, hp: 15 });
    expect(unit(ended.state, 1).hp).toBe(15);
  });

  it('stops a lethal crossing at the hazard cell and settles a player loss', () => {
    const { catalog, state } = start({ 2: 'spikes' }, { spikes: spikeTerrain() });
    const weak = { ...active(state, 1), units: state.units.map(u => u.id === 1 ? { ...u, hp: 2 } : u) };
    const result = dispatch(weak, moveTo(1, 3), catalog);
    assert(result.ok);
    expect(result.events).toEqual([
      { type: 'moved', unitId: 1, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }] },
      { type: 'terrainHazardTriggered', unitId: 1, cell: { x: 2, y: 0 }, trigger: 'crossing', damage: 2 },
      { type: 'damaged', unitId: 1, damage: 2, hp: 0 },
      { type: 'defeated', unitId: 1 },
      { type: 'battleEnded', outcome: 'playerLoss' },
    ]);
    expect(result.state.outcome).toBe('playerLoss');
    expect(unit(result.state, 1).cell).toEqual({ x: 2, y: 0 });
    expect(unit(result.state, 2).cell).toEqual({ x: 7, y: 0 }); // the untouched enemy
  });

  it('settles a player win when a hazard defeats the last enemy mid-path', () => {
    const { catalog, state } = start({ 5: 'spikes' }, { spikes: spikeTerrain() });
    const weak = { ...active(state, 2), units: state.units.map(u => u.id === 2 ? { ...u, hp: 2 } : u) };
    const result = dispatch(weak, moveTo(2, 5), catalog);
    assert(result.ok);
    expect(result.events).toEqual([
      { type: 'moved', unitId: 2, path: [{ x: 7, y: 0 }, { x: 6, y: 0 }, { x: 5, y: 0 }] },
      { type: 'terrainHazardTriggered', unitId: 2, cell: { x: 5, y: 0 }, trigger: 'entry', damage: 2 },
      { type: 'damaged', unitId: 2, damage: 2, hp: 0 },
      { type: 'defeated', unitId: 2 },
      { type: 'battleEnded', outcome: 'playerWin' },
    ]);
    expect(result.state.outcome).toBe('playerWin');
  });

  it('settles the battle when end-of-turn burn defeats the outgoing unit', () => {
    const { catalog, state } = start({ 0: 'lava' }, { lava: lavaTerrain() });
    const weak = { ...active(state, 1), units: state.units.map(u => u.id === 1 ? { ...u, hp: 3 } : u) };
    const ended = dispatch(weak, wait(1), catalog);
    assert(ended.ok);
    expect(ended.events).toEqual([
      { type: 'terrainHazardTriggered', unitId: 1, cell: { x: 0, y: 0 }, trigger: 'endOfTurn', damage: 3 },
      { type: 'damaged', unitId: 1, damage: 3, hp: 0 },
      { type: 'defeated', unitId: 1 },
      { type: 'battleEnded', outcome: 'playerLoss' },
    ]);
    expect(ended.state.outcome).toBe('playerLoss');
    expect(ended.state.commandCount).toBe(weak.commandCount+1);
    expect(replayCommandSequence(weak,[wait(1)],catalog)).toEqual(ended);
    const save=encodeBattleSave(ended.state,catalog);
    assert(save.ok);
    const decoded=decodeBattleSave(save.text,catalog);
    assert(decoded.ok);
    expect(decoded.state).toEqual(ended.state);
  });

  it('counts a lethal enemy end turn exactly once and settles victory', () => {
    const { catalog, state } = start({ 7: 'lava' }, { lava: lavaTerrain() });
    const weak = { ...active(state, 2), units: state.units.map(u => u.id === 2 ? { ...u, hp: 3 } : u) };
    const ended = dispatch(weak, wait(2), catalog);
    assert(ended.ok);
    expect(ended.state.outcome).toBe('playerWin');
    expect(ended.state.commandCount).toBe(weak.commandCount+1);
    expect(ended.state.rng).toEqual(weak.rng);
    expect(replayCommandSequence(weak,[wait(2)],catalog)).toEqual(ended);
  });

  it('applies no hazard damage or events to rejected commands', () => {
    const { catalog, state } = start({ 2: 'spikes' }, { spikes: spikeTerrain() });
    const current = active(state, 1);
    const before = canonical(current);
    expect(dispatch(current, moveTo(1, 5), catalog)).toEqual({ ok: false, reason: 'unreachable' });
    expect(dispatch(current, moveTo(1, 0), catalog)).toEqual({ ok: false, reason: 'sameCell' });
    expect(canonical(current)).toBe(before);
  });

  it('refuses undo after a hazard move but still undoes a clean move', () => {
    const { catalog, state } = start({ 2: 'spikes' }, { spikes: spikeTerrain() });
    const before = active(state, 1);
    const move = moveTo(1, 3);
    const after = moveUnit(before, move, catalog);
    assert(after.ok);
    expect(undoRecordedMove(before, after.state, move, catalog)).toEqual({ ok: false, reason: 'invalidState' });
    const clean = start({}, {});
    const cleanBefore = active(clean.state, 1);
    const cleanMove = moveTo(1, 3);
    const cleanAfter = moveUnit(cleanBefore, cleanMove, clean.catalog);
    assert(cleanAfter.ok);
    const undone = undoRecordedMove(cleanBefore, cleanAfter.state, cleanMove, clean.catalog);
    assert(undone.ok);
    expect(undone.events).toEqual([{ type: 'moveUndone', unitId: 1, path: [{ x: 3, y: 0 }, { x: 0, y: 0 }] }]);
  });

  it('keeps hazard resolution deterministic across replay and save round-trips without consuming RNG', () => {
    const { catalog, state } = start({ 2: 'spikes' }, { spikes: spikeTerrain() });
    // The creation boundary keeps the rolled initiative; open with whoever acts first.
    const opening = state.initiative[state.activeIndex];
    const commands: Command[] = opening === 1
      ? [moveTo(1, 3), wait(1), wait(2)]
      : [wait(2), moveTo(1, 3), wait(1), wait(2)];
    let live = state;
    const liveEvents: BattleEvent[] = [];
    for (const command of commands) {
      const result = dispatch(live, command, catalog);
      assert(result.ok);
      live = result.state;
      liveEvents.push(...result.events);
    }
    // Fixed hazard damage consumes no draws: the RNG is exactly the creation RNG.
    expect(canonical(live.rng)).toBe(canonical(state.rng));
    const replayed = replayCommandSequence(state, commands, catalog);
    assert(replayed.ok);
    expect(canonical(replayed.state)).toBe(canonical(live));
    expect(replayed.events).toEqual(liveEvents);
    const save = encodeBattleSave(live, catalog);
    assert(save.ok);
    const decoded = decodeBattleSave(save.text, catalog);
    assert(decoded.ok);
    expect(canonical(decoded.state)).toBe(canonical(live));
    const resumed = dispatch(decoded.state, wait(1), catalog);
    assert(resumed.ok); // the saved battle continues on the decoded state
  });
});

describe('terrain hazards alongside Spike Growth', () => {
  const scope = { policy: CLASS_FEAT_PROGRESSION_VERSION, mode: 'local-dungeon', runId: 'spike-witness', revision: 8 } as const;
  const MIX_MAP = 'map:hazard_mix';
  /** One row: spikes at x2, the Spike Growth center at x4, the fighter route crossing both. */
  function mixBase(terrainX: number, terrain: TerrainRecord): ContentCatalog {
    const map: MapRecord = {
      id: MIX_MAP, width: 10, height: 1,
      cells: Array.from({ length: 10 }, (_, x) => ({ x, y: 0, elevation: 0, terrainId: x === terrainX ? terrain.id : 'grass' })),
      spawns: [
        { id: 1, side: 'heroes', unitId: 'fighter', x: 0, y: 0 },
        { id: 2, side: 'heroes', unitId: 'ranger', x: 5, y: 0 },
        { id: 3, side: 'heroes', unitId: 'mage', x: 9, y: 0 },
        { id: 4, side: 'enemies', unitId: 'goblin_grunt', x: 7, y: 0 },
      ],
    };
    return { ...battleCatalog, maps: { [MIX_MAP]: map }, terrains: { ...battleCatalog.terrains, [terrain.id]: terrain } };
  }
  function mixFixture(seed = 19, terrainX = 2, terrain = spikeTerrain()) {
    const xp = { fighter: 840, ranger: 1320, mage: 360 };
    const party = HERO_IDS.map(heroId => ({ heroId, xp: xp[heroId], hp: 12 }));
    const context = { ...scope, party: party.map(({ heroId, xp: heroXp }) => ({ heroId, xp: heroXp })) };
    const save = encodeClassFeatSave(party.map(({ heroId, xp: heroXp }) => ({
      ...freshClassFeatLedger(heroId), xp: heroXp,
      picks: heroId === 'ranger' ? [
        { earnedTier: 2, candidateId: 'class-feat:ranger:mark-target' },
        { earnedTier: 4, candidateId: 'class-feat:ranger:point-blank-shot' },
        { earnedTier: 6, candidateId: 'class-feat:ranger:manyshot' },
        { earnedTier: 8 as const, candidateId: SPIKE_GROWTH_CANDIDATE },
      ] : heroId === 'mage' ? [
        { earnedTier: 2, candidateId: MAGE_SHIELD_CANDIDATE },
        { earnedTier: 4, candidateId: FALSE_LIFE_CANDIDATE },
      ] : [
        { earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' },
        { earnedTier: 4, candidateId: 'class-feat:fighter:total-defense' },
        { earnedTier: 6, candidateId: DRIVING_BASH_CANDIDATE },
      ],
    })), context);
    assert(save.ok);
    const admission = { ...scope, checkpoint: 'isolated-spike-growth-selected-checkpoint' };
    const source = { context, party, phase: 'ready', hasActiveBattle: false, featText: save.text, checkpoint: admission.checkpoint } as const;
    const projected = projectClassFeatBattle(admission, source, mixBase(terrainX,terrain));
    assert(projected);
    const initial = initializeDungeonBattle(MIX_MAP, seed, projected.catalog, projected.party,
      { consumables: [], equipment: [], assignments: [] }, false);
    assert(initial);
    return { catalog: projected.catalog, initial };
  }

  it('resolves an earlier terrain crossing before later Spike Growth cells', () => {
    const { catalog, initial } = mixFixture();
    // Ranger seeds Spike Growth at the grass center (4,0); the fighter route
    // crosses the spikes tile at (2,0) on the way to the (4,0) center cell.
    let current = freshTurn(initial, catalog, 2);
    const cast = dispatch(current, { type: 'useAbility', unitId: 2, abilityId: SPIKE_GROWTH.id, target: { cell: { x: 4, y: 0 } } }, catalog);
    assert(cast.ok);
    current = freshTurn(cast.state, catalog, 1);
    const moved = dispatch(current, { type: 'move', unitId: 1, to: { x: 4, y: 0 } }, catalog);
    assert(moved.ok);
    const events = moved.events;
    expect(events[0]).toEqual({ type: 'moved', unitId: 1, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }, { x: 4, y: 0 }] });
    const terrain = events.filter((e): e is Of<'terrainHazardTriggered'> => e.type === 'terrainHazardTriggered');
    const spikes = events.filter((e): e is Of<'spikeGrowthTriggered'> => e.type === 'spikeGrowthTriggered');
    expect(terrain).toEqual([{ type: 'terrainHazardTriggered', unitId: 1, cell: { x: 2, y: 0 }, trigger: 'crossing', damage: 2 }]);
    expect(spikes.map(spike => spike.cell)).toEqual([{ x: 3, y: 0 }, { x: 4, y: 0 }]);
    expect(events.findIndex(e => e.type === 'terrainHazardTriggered'))
      .toBeLessThan(events.findIndex(e => e.type === 'spikeGrowthTriggered'));
    // The Fighter has no piercing response: each d4 roll deals max(1, natural).
    const spikeDamage = spikes.map(spike => Math.max(1, spike.natural));
    expect(events.filter((e): e is Of<'damaged'> => e.type === 'damaged' && e.unitId === 1).map(damage => damage.damage))
      .toEqual([2, ...spikeDamage]);
    expect(unit(moved.state, 1).hp).toBe(12 - 2 - spikeDamage.reduce((sum, value) => sum + value, 0));
    expect(events.some(e => e.type === 'saveRolled' && e.unitId === 1)).toBe(true);
  });

  function afterCast(fixture: ReturnType<typeof mixFixture>, center: number): BattleState {
    const { catalog, initial }=fixture;
    const cast=dispatch(freshTurn(initial,catalog,2),{type:'useAbility',unitId:2,abilityId:SPIKE_GROWTH.id,target:{cell:{x:center,y:0}}},catalog);
    assert(cast.ok);
    return freshTurn(cast.state,catalog,1);
  }
  const triggers=(events:readonly BattleEvent[])=>events.filter(event=>event.type==='terrainHazardTriggered'||event.type==='spikeGrowthTriggered');

  it('does not trigger a later terrain hazard when Spike Growth defeats the mover first',()=>{
    const fixture=mixFixture(19,4), {catalog}=fixture;
    const ready=afterCast(fixture,2);
    const weak={...ready,units:ready.units.map(u=>u.id===1?{...u,hp:1}:u)};
    const moved=dispatch(weak,moveTo(1,4),catalog);assert(moved.ok);
    const draw=rollDie(weak.rng,SPIKE_GROWTH.die);
    expect(triggers(moved.events)).toEqual([{type:'spikeGrowthTriggered',unitId:1,cell:{x:1,y:0},natural:draw.value}]);
    expect(moved.events[0]).toEqual({type:'moved',unitId:1,path:[{x:0,y:0},{x:1,y:0}]});
    expect(unit(moved.state,1)).toMatchObject({hp:0,cell:{x:1,y:0}});
    expect(moved.state.rng).toEqual(draw.rng);
    expect(moved.state.commandCount).toBe(weak.commandCount+1);
    expect(moved.events.some(event=>event.type==='saveRolled')).toBe(false);
    expect(replayCommandSequence(weak,[moveTo(1,4)],catalog)).toEqual(moved);
  });

  it('resolves earlier Spike Growth cells before lethal terrain entry',()=>{
    const fixture=mixFixture(19,4,spikeTerrain(['crossing','entry'],10)), {catalog}=fixture;
    const ready=afterCast(fixture,3);
    const first=rollDie(ready.rng,SPIKE_GROWTH.die), second=rollDie(first.rng,SPIKE_GROWTH.die);
    const moved=dispatch(ready,moveTo(1,4),catalog);assert(moved.ok);
    expect(triggers(moved.events)).toEqual([
      {type:'spikeGrowthTriggered',unitId:1,cell:{x:2,y:0},natural:first.value},
      {type:'spikeGrowthTriggered',unitId:1,cell:{x:3,y:0},natural:second.value},
      {type:'terrainHazardTriggered',unitId:1,cell:{x:4,y:0},trigger:'entry',damage:10},
    ]);
    expect(unit(moved.state,1)).toMatchObject({hp:0,cell:{x:4,y:0}});
    expect(moved.state.rng).toEqual(second.rng);
    expect(moved.events.some(event=>event.type==='saveRolled')).toBe(false);
  });

  it('resolves terrain before Spike Growth on the same cell and skips the roll on lethal terrain',()=>{
    // Hazard metadata can also appear on vegetation, so both effects can hit
    // the very same cell. Terrain damage wins the per-cell tie.
    const fixture=mixFixture(19,2,{...spikeTerrain(),id:'grass_path'}), {catalog}=fixture;
    const ready=afterCast(fixture,3);
    const moved=dispatch(ready,moveTo(1,2),catalog);assert(moved.ok);
    const draw=rollDie(ready.rng,SPIKE_GROWTH.die);
    expect(triggers(moved.events)).toEqual([
      {type:'terrainHazardTriggered',unitId:1,cell:{x:2,y:0},trigger:'entry',damage:2},
      {type:'spikeGrowthTriggered',unitId:1,cell:{x:2,y:0},natural:draw.value},
    ]);
    expect(moved.state.rng).toEqual(rollDie(draw.rng,20).rng);
    const weak={...ready,units:ready.units.map(u=>u.id===1?{...u,hp:2}:u)};
    const lethal=dispatch(weak,moveTo(1,2),catalog);assert(lethal.ok);
    expect(triggers(lethal.events)).toEqual([{type:'terrainHazardTriggered',unitId:1,cell:{x:2,y:0},trigger:'entry',damage:2}]);
    expect(lethal.state.rng).toEqual(weak.rng);
    expect(unit(lethal.state,1)).toMatchObject({hp:0,cell:{x:2,y:0}});
  });
});
