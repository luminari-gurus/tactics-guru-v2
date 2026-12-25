import { assert, describe, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { recklessCharge } from '../../src/content/abilities';
import { battleCatalog } from '../../src/content/catalog';
import { hobgoblinBattleContent } from '../../src/content/hobgoblin';
import { berserkerBattleContent } from '../../src/content/quarryFamily';
import type { ContentCatalog, MapRecord, TerrainHazardTrigger, TerrainId, TerrainRecord } from '../../src/content/types';
import { NATURAL_AUTO_MISS, NATURAL_CRITICAL, REPLAY_FORMAT_VERSION } from '../../src/domain/constants';
import { previewAttack } from '../../src/domain/combat';
import { previewPush } from '../../src/domain/forcedMovement';
import { previewMove } from '../../src/domain/grid';
import { previewTacticalPlan } from '../../src/domain/tacticalPlan';
import { rollDie } from '../../src/domain/rng';
import { decodeBattleSave, encodeBattleSave } from '../../src/domain/saveEnvelope';
import { createBattle, dispatch, replayBattle } from '../../src/domain/turns';
import type { BattleEvent, BattleState } from '../../src/domain/types';
import { previewText } from '../../src/ui/hud';
import { BattleSelection } from '../../src/ui/battleSelection';
import { terrainEndTurnWarning, terrainHazardWarning, turnSpent, waitPrompt } from '../../src/ui/battleActions';

/** Legacy Quarry Shaft spike_trap parity: 2 damage on crossing/entry at move cost 1. */
const spikeTerrain = (triggers: readonly TerrainHazardTrigger[] = ['crossing', 'entry'], damage = 2): TerrainRecord =>
  ({ id: 'spikes', surfaceAssetId: 'asset:terrain_grass', moveCost: 1, walkable: true, blocksLineOfSight: false, hazard: { triggers: [...triggers], damage } });
/** Legacy Ember lava_burn parity: 3 damage on crossing/entry/end turn at move cost 2. */
const lavaTerrain = (triggers: readonly TerrainHazardTrigger[] = ['crossing', 'entry', 'endOfTurn'], damage = 3): TerrainRecord =>
  ({ id: 'lava', surfaceAssetId: 'asset:terrain_grass', moveCost: 2, walkable: true, blocksLineOfSight: false, hazard: { triggers: [...triggers], damage } });

const MAP_ID = 'map:push_hazard_witness';
/** Hobgoblin at x2 bashes the Fighter at x3; a push lands on x4. */
const BASH_SPAWNS: MapRecord['spawns'] = [
  { id: 1, side: 'heroes', unitId: 'fighter', x: 3, y: 0 },
  { id: 2, side: 'enemies', unitId: 'hobgoblin_warrior', x: 2, y: 0 },
];
/** Fighter at x0 walks the hazard strip; the Hobgoblin never interferes. */
const MOVE_SPAWNS: MapRecord['spawns'] = [
  { id: 1, side: 'heroes', unitId: 'fighter', x: 0, y: 0 },
  { id: 2, side: 'enemies', unitId: 'hobgoblin_warrior', x: 7, y: 0 },
];
/** Orc Berserker at x0 charges the Fighter at x4 across a hazard strip. */
const CHARGE_SPAWNS: MapRecord['spawns'] = [
  { id: 1, side: 'heroes', unitId: 'fighter', x: 4, y: 0 },
  { id: 2, side: 'enemies', unitId: 'orc_berserker', x: 0, y: 0 },
];

const bash = { type: 'useAbility', unitId: 2, abilityId: 'ability:shield_bash', target: { unitId: 1 } } as const;
const active = (state: BattleState, id: number): BattleState => ({ ...state, activeIndex: state.initiative.indexOf(id) });
const unit = (state: BattleState, id: number) => state.units.find(u => u.id === id)!;
type Of<T extends BattleEvent['type']> = Extract<BattleEvent, { type: T }>;

function hazardCatalog(cells: Record<number, TerrainId>, spawns: MapRecord['spawns'],
  base: ContentCatalog, terrains: Record<string, TerrainRecord>): ContentCatalog {
  const map: MapRecord = {
    id: MAP_ID, width: 8, height: 1,
    cells: Array.from({ length: 8 }, (_, x) => ({ x, y: 0, elevation: 0, terrainId: cells[x] ?? 'grass' })),
    spawns,
  };
  return { ...base, maps: { [MAP_ID]: map }, terrains: { ...base.terrains, ...terrains } };
}
const HAZARDS = { spikes: spikeTerrain(), lava: lavaTerrain() };

/** A Hobgoblin-adjacent Fighter with a guaranteed-hitting first attack roll. */
function bashFixture(cells: Record<number, TerrainId> = {}, spawns: MapRecord['spawns'] = BASH_SPAWNS,
  terrains: Record<string, TerrainRecord> = HAZARDS) {
  const catalog = hobgoblinBattleContent(hazardCatalog(cells, spawns, battleCatalog, terrains));
  for (let seed = 0; seed < 1000; seed++) {
    const created = createBattle(MAP_ID, seed, catalog);
    assert(created.ok);
    if (created.state.initiative[0] !== 2) continue;
    const first = rollDie(created.state.rng, 20);
    const preview = previewAttack(created.state, bash, catalog);
    assert(preview.ok && 'bonus' in preview);
    if (first.value !== NATURAL_AUTO_MISS && (first.value === NATURAL_CRITICAL || first.value + preview.bonus >= preview.armorClass))
      return { state: created.state, catalog, preview, damage: preview.damage };
  }
  throw Error('No hitting fixture seed');
}

function startMoveFixture(cells: Record<number, TerrainId> = {}, spawns: MapRecord['spawns'] = MOVE_SPAWNS,
  build: (catalog: ContentCatalog) => ContentCatalog = hobgoblinBattleContent) {
  const catalog = build(hazardCatalog(cells, spawns, battleCatalog, HAZARDS));
  const created = createBattle(MAP_ID, 0, catalog);
  assert(created.ok);
  return { state: active(created.state, 1), catalog };
}

describe('forced movement hazard hooks', () => {
  it('pushes a surviving target into a hazard destination and fires the entry hook after displacement', () => {
    const { state, catalog, preview, damage } = bashFixture({ 4: 'spikes' });
    expect(preview).toMatchObject({ ok: true, push: { ok: true, from: { x: 3, y: 0 }, to: { x: 4, y: 0 },
      hazard: { cell: { x: 4, y: 0 }, trigger: 'entry', damage: 2 } } });
    const result = dispatch(state, bash, catalog);
    assert(result.ok);
    expect(result.events.map(event => event.type))
      .toEqual(['abilityUsed', 'attackRolled', 'damaged', 'pushed', 'terrainHazardTriggered', 'damaged']);
    expect(result.events[4]).toMatchObject({ type: 'terrainHazardTriggered', unitId: 1,
      cell: { x: 4, y: 0 }, trigger: 'entry', damage: 2 });
    expect(result.events[5]).toMatchObject({ type: 'damaged', unitId: 1, damage: 2 });
    expect(unit(result.state, 1)).toMatchObject({ cell: { x: 4, y: 0 }, hp: unit(state, 1).hp - damage - 2 });
  });

  it('keeps preview and resolution in exact agreement for the push hazard', () => {
    const { state, catalog, preview } = bashFixture({ 4: 'spikes' });
    assert(preview.ok && preview.push?.ok);
    const expected = preview.push.hazard;
    assert(expected);
    expect(previewPush(state, unit(state, 2), unit(state, 1), catalog)).toMatchObject({ ok: true, hazard: expected });
    const result = dispatch(state, bash, catalog);
    assert(result.ok);
    const triggered = result.events.find(event => event.type === 'terrainHazardTriggered');
    assert(triggered && triggered.type === 'terrainHazardTriggered');
    expect({ cell: triggered.cell, trigger: triggered.trigger, damage: triggered.damage }).toEqual(expected);
  });

  it('lands a pushed unit on a hazard without an entry trigger unharmed', () => {
    const { state, catalog, damage } = bashFixture({ 4: 'lava' }, BASH_SPAWNS, { lava: lavaTerrain(['endOfTurn']) });
    const result = dispatch(state, bash, catalog);
    assert(result.ok);
    expect(result.events.map(event => event.type)).not.toContain('terrainHazardTriggered');
    expect(unit(result.state, 1)).toMatchObject({ cell: { x: 4, y: 0 }, hp: unit(state, 1).hp - damage });
  });

  it('stops the push at blocked geometry while the attack damage still applies', () => {
    const forest = bashFixture({ 4: 'forest' });
    expect(forest.preview).toMatchObject({ ok: true, push: { ok: false, reason: 'terrain' } });
    const stopped = dispatch(forest.state, bash, forest.catalog);
    assert(stopped.ok);
    expect(stopped.events.map(event => event.type)).toEqual(['abilityUsed', 'attackRolled', 'damaged']);
    expect(unit(stopped.state, 1).cell).toEqual({ x: 3, y: 0 });
    expect(unit(stopped.state, 2).hasActed).toBe(true);

    const edge = bashFixture({}, [
      { id: 1, side: 'heroes', unitId: 'fighter', x: 7, y: 0 },
      { id: 2, side: 'enemies', unitId: 'hobgoblin_warrior', x: 6, y: 0 },
    ]);
    expect(edge.preview).toMatchObject({ ok: true, push: { ok: false, reason: 'edge' } });
    const edgeResult = dispatch(edge.state, bash, edge.catalog);
    assert(edgeResult.ok);
    expect(edgeResult.events.map(event => event.type)).toEqual(['abilityUsed', 'attackRolled', 'damaged']);
    expect(unit(edgeResult.state, 1).cell).toEqual({ x: 7, y: 0 });
  });

  it('settles a defeat on the pushed tile like any other defeat', () => {
    const { state, catalog, damage } = bashFixture({ 4: 'spikes' });
    // One HP above the attack packet: the push lands, and the spike hook is lethal.
    const weakened = { ...state, units: state.units.map(u => u.id === 1 ? { ...u, hp: damage + 1 } : u) };
    const result = dispatch(weakened, bash, catalog);
    assert(result.ok);
    expect(result.events.map(event => event.type))
      .toEqual(['abilityUsed', 'attackRolled', 'damaged', 'pushed', 'terrainHazardTriggered', 'damaged', 'defeated', 'battleEnded']);
    expect((result.events[6] as Of<'defeated'>).unitId).toBe(1);
    expect(result.state.outcome).toBe('playerLoss');
    expect(result.events[7]).toMatchObject({ type: 'battleEnded', outcome: 'playerLoss' });
    expect(unit(result.state, 1)).toMatchObject({ hp: 0, cell: { x: 4, y: 0 } });
  });

  it('charges through a hazard cell with the ordinary movement hooks', () => {
    const { state, catalog } = startMoveFixture({ 2: 'spikes', 3: 'spikes' }, CHARGE_SPAWNS, berserkerBattleContent);
    const charge = { type: 'useAbility', unitId: 2, abilityId: recklessCharge.id, target: { unitId: 1 } } as const;
    const activeCharge = { ...state, activeIndex: state.initiative.indexOf(2) };
    const preview = previewAttack(activeCharge, charge, catalog);
    assert(preview.ok && 'charge' in preview && preview.charge);
    expect(preview.charge.hazardHits).toEqual([
      { cell: { x: 2, y: 0 }, trigger: 'crossing', damage: 2 },
      { cell: { x: 3, y: 0 }, trigger: 'entry', damage: 2 },
    ]);
    const result = dispatch(activeCharge, charge, catalog);
    assert(result.ok);
    expect(result.events.slice(0, 5)).toEqual([
      { type: 'moved', unitId: 2, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }] },
      { type: 'terrainHazardTriggered', unitId: 2, cell: { x: 2, y: 0 }, trigger: 'crossing', damage: 2 },
      { type: 'damaged', unitId: 2, damage: 2, hp: 16 },
      { type: 'terrainHazardTriggered', unitId: 2, cell: { x: 3, y: 0 }, trigger: 'entry', damage: 2 },
      { type: 'damaged', unitId: 2, damage: 2, hp: 14 },
    ]);
    expect(unit(result.state, 2)).toMatchObject({ cell: { x: 3, y: 0 }, hp: 14 });
  });

  it('carries expected hazard hits on the move preview and agrees with moveUnit resolution', () => {
    const { state, catalog } = startMoveFixture({ 2: 'spikes' });
    const arrive = previewMove(state, { type: 'move', unitId: 1, to: { x: 2, y: 0 } }, catalog);
    assert(arrive.ok);
    expect(arrive.hazardHits).toEqual([{ cell: { x: 2, y: 0 }, trigger: 'entry', damage: 2 }]);
    const arriveResult = dispatch(state, { type: 'move', unitId: 1, to: { x: 2, y: 0 } }, catalog);
    assert(arriveResult.ok);
    expect(arriveResult.events[1]).toMatchObject({ type: 'terrainHazardTriggered', trigger: 'entry', damage: 2 });

    const cross = previewMove(state, { type: 'move', unitId: 1, to: { x: 3, y: 0 } }, catalog);
    assert(cross.ok);
    expect(cross.hazardHits).toEqual([{ cell: { x: 2, y: 0 }, trigger: 'crossing', damage: 2 }]);
    const crossResult = dispatch(state, { type: 'move', unitId: 1, to: { x: 3, y: 0 } }, catalog);
    assert(crossResult.ok);
    expect(crossResult.events[1]).toMatchObject({ type: 'terrainHazardTriggered', trigger: 'crossing', damage: 2 });

    const safe = previewMove(state, { type: 'move', unitId: 1, to: { x: 1, y: 0 } }, catalog);
    assert(safe.ok);
    expect(safe).not.toHaveProperty('hazardHits');
  });

  it('hazard-free pushes and moves stay byte-identical to the pre-hazard behavior', () => {
    const { state, catalog, preview } = bashFixture();
    assert(preview.ok && preview.push?.ok);
    expect(preview.push.hazard).toBeUndefined();
    const result = dispatch(state, bash, catalog);
    assert(result.ok);
    expect(result.events.map(event => event.type)).toEqual(['abilityUsed', 'attackRolled', 'damaged', 'pushed']);
    expect(unit(result.state, 1).cell).toEqual({ x: 4, y: 0 });
  });

  it('replays and resumes a hazard push deterministically with zero hazard RNG', () => {
    const { state, catalog } = bashFixture({ 4: 'spikes' });
    const result = dispatch(state, bash, catalog);
    assert(result.ok);
    expect(replayBattle({ format: REPLAY_FORMAT_VERSION, versions: state.versions, initial: state, commands: [bash] }, catalog))
      .toEqual(result);
    const saved = encodeBattleSave(result.state, catalog);
    assert(saved.ok);
    expect(decodeBattleSave(saved.text, catalog)).toEqual({ ok: true, state: result.state });
  });

  it('warns in the preview panel for hazardous moves, charges and pushes', () => {
    const { preview } = bashFixture({ 4: 'spikes' });
    expect(previewText(preview)).toContain('2 terrain hazard damage on entry');
    const blocked = bashFixture({ 4: 'forest' });
    expect(previewText(blocked.preview)).toContain('push blocked (terrain)');
    expect(previewText(blocked.preview)).not.toContain('terrain hazard damage');

    const move = startMoveFixture({ 2: 'spikes' });
    const crossing = previewMove(move.state, { type: 'move', unitId: 1, to: { x: 3, y: 0 } }, move.catalog);
    assert(crossing.ok);
    expect(previewText(crossing)).toContain('terrain hazards can deal up to 2 damage (1 crossing) before temporary HP absorption on this path · Cannot undo');
    const plain = previewMove(move.state, { type: 'move', unitId: 1, to: { x: 1, y: 0 } }, move.catalog);
    assert(plain.ok);
    expect(previewText(plain)).not.toContain('terrain hazards');

    const charge = startMoveFixture({ 2: 'spikes', 3: 'spikes' }, CHARGE_SPAWNS, berserkerBattleContent);
    const chargePreview = previewAttack({ ...charge.state, activeIndex: charge.state.initiative.indexOf(2) },
      { type: 'useAbility', unitId: 2, abilityId: recklessCharge.id, target: { unitId: 1 } }, charge.catalog);
    assert(chargePreview.ok && 'charge' in chargePreview);
    expect(previewText(chargePreview)).toContain('terrain hazards can deal up to 4 damage (1 crossing and 1 entry) before temporary HP absorption on the charge path');
  });
});

describe('hazardous move-and-ability plans', () => {
  const spawns: MapRecord['spawns'] = [
    { id: 1, side: 'heroes', unitId: 'fighter', x: 0, y: 0 },
    { id: 2, side: 'enemies', unitId: 'hobgoblin_warrior', x: 4, y: 0 },
  ];
  const move = { type: 'move', unitId: 1, to: { x: 3, y: 0 } } as const;
  const ability = { type: 'useAbility', unitId: 1, abilityId: 'ability:basic_attack', target: { unitId: 2 } } as const;

  it.each([['crossing', 2], ['entry', 3]] as const)('requires a separate reviewed move for a %s hazard', (trigger, x) => {
    const { state, catalog } = startMoveFixture({ [x]: 'spikes' }, spawns);
    const session = new BattleSession(catalog, state, 0, undefined, true);
    const selection = new BattleSelection(session);
    const before = structuredClone(session.state);
    const rejection = { ok: false, reason: 'terrainHazardMoveFirst' };
    const preview = previewMove(session.state, move, catalog);
    assert(preview.ok);
    expect(preview.hazardHits).toEqual([{ cell: { x, y: 0 }, trigger, damage: 2 }]);
    expect(previewTacticalPlan(session.state, move, ability, catalog)).toEqual(rejection);
    expect(session.preparePlan(move, ability)).toEqual(rejection);
    expect(session.pendingPlan).toBeNull();
    expect(session.confirmPlan()).toBeNull();

    selection.startPlan();
    expect(selection.choosePlanDestination(move.to)).toBe(false);
    expect(selection.planMove).toBeNull();
    expect(selection.message).toContain('choose Move to cross it separately');
    expect(selection.canConfirm()).toBe(false);
    expect(session.state).toEqual(before);
    expect(session.replay?.commands).toEqual([]);

    // Cancel the plan, then ordinary movement remains legal and carries the warning.
    selection.clear();
    selection.setAction('move');
    selection.selectCell(move.to);
    expect(session.pending).toEqual(move);
    expect(selection.message).toContain(`up to 2 damage (1 ${trigger}) before temporary HP absorption`);
    expect(terrainHazardWarning(session, move)).toContain(`up to 2 damage (1 ${trigger}) before temporary HP absorption`);
    expect(terrainHazardWarning(session, move)).toContain('This move cannot be undone.');
    expect(terrainHazardWarning(session, ability)).toBe('');
    const step = session.confirm();
    assert(step);
    expect(step.events).toContainEqual({ type: 'terrainHazardTriggered', unitId: 1, cell: { x, y: 0 }, trigger, damage: 2 });
    session.finishPresentation(step.token);
    expect(session.canUndoMove).toBe(false);
    expect(session.preview(ability).ok).toBe(true);
  });

  it('rejects a lethal route without staging the ability and warns about the full-route maximum', () => {
    const { state, catalog } = startMoveFixture({ 2: 'spikes', 3: 'spikes' }, spawns);
    const weakened = { ...state, units: state.units.map(row => row.id === 1 ? { ...row, hp: 1 } : row) };
    const session = new BattleSession(catalog, weakened, 0, undefined, true);
    const rejection = { ok: false, reason: 'terrainHazardMoveFirst' };
    expect(session.preparePlan(move, ability)).toEqual(rejection);
    expect(session.confirmPlan()).toBeNull();
    expect(session.state).toEqual(weakened);
    expect(terrainHazardWarning(session, move)).toContain('up to 4 damage (1 crossing and 1 entry)');
    assert(session.prepare(move).ok);
    const step = session.confirm();
    assert(step);
    expect(step.events.filter(event => event.type === 'terrainHazardTriggered')).toHaveLength(1);
    expect(step.events.some(event => event.type === 'abilityUsed')).toBe(false);
    expect(step.after.outcome).toBe('playerLoss');
    expect(unit(step.after, 1)).toMatchObject({ hp: 0, cell: { x: 2, y: 0 } });
  });

  it('warns separately about lethal lava landing and turn-end burn even with movement and action spent', () => {
    const { state, catalog } = startMoveFixture({ 2: 'lava' }, spawns);
    const wounded = {...state,units:state.units.map(u=>u.id===1?{...u,hp:4,hasActed:true}:u)};
    const session = new BattleSession(catalog,wounded,0,undefined,true);
    const landing = {...move,to:{x:2,y:0}};
    const selection = new BattleSelection(session);
    selection.setAction('move'); selection.selectCell(landing.to);
    expect(selection.message).toContain('up to 3 damage (1 entry)');
    expect(selection.message).toContain('3 additional terrain hazard damage');
    expect(selection.message).toContain('would defeat the unit');
    expect(terrainHazardWarning(session,landing)).toContain('3 additional terrain hazard damage');
    expect(terrainHazardWarning(session,landing)).toContain('would defeat the unit');
    expect(terrainEndTurnWarning(session)).toBe('');
    const step=session.confirm(); assert(step);
    expect(unit(step.after,1)).toMatchObject({hp:1,hasMoved:true,hasActed:true});
    session.finishPresentation(step.token);
    expect(terrainEndTurnWarning(session)).toMatch(/3 terrain hazard damage.*would defeat the unit/);
    expect(waitPrompt(session)).toBe(`${terrainEndTurnWarning(session)} End turn anyway?`);
    // Automatic turn ending leaves this choice to the player.
    expect(turnSpent(session)).toBe(false);
    assert(session.prepare({type:'endTurn',unitId:1}).ok);
    const ended=session.confirm(); assert(ended);
    expect(ended.events).toContainEqual({type:'terrainHazardTriggered',unitId:1,cell:landing.to,trigger:'endOfTurn',damage:3});
    expect(ended.after.outcome).toBe('playerLoss');
  });

  it('does not warn about a turn-end burn when safely crossing lava to another tile', () => {
    const { state, catalog } = startMoveFixture({ 2: 'lava' }, spawns);
    const session = new BattleSession(catalog,state,0,undefined,true);
    expect(terrainHazardWarning(session,move)).toContain('3 damage (1 crossing)');
    expect(terrainHazardWarning(session,move)).not.toContain('Ending the turn');
    assert(session.prepare(move).ok);
    const step=session.confirm(); assert(step);
    session.finishPresentation(step.token);
    expect(terrainEndTurnWarning(session)).toBe('');
  });

  it('allows a safe move-and-ability plan on a map containing hazards elsewhere', () => {
    const { state, catalog } = startMoveFixture({ 5: 'spikes' }, spawns);
    const session = new BattleSession(catalog, state, 0, undefined, true);
    const selection = new BattleSelection(session);
    expect(terrainHazardWarning(session, move)).toBe('');
    expect(previewTacticalPlan(session.state, move, ability, catalog).ok).toBe(true);
    selection.startPlan();
    expect(selection.choosePlanDestination(move.to)).toBe(true);
    selection.setAction('basic');
    selection.selectCell({ x: 4, y: 0 });
    expect(session.pendingPlan).toEqual({ move, ability });
  });
});
