import { assert, describe, expect, it } from 'vitest';
import { recklessCharge } from '../../src/content/abilities';
import { generatedBattlefieldSources } from '../../src/content/battlefieldTypes';
import { lessonCatalog } from '../../src/content/lessons';
import { battleCatalog } from '../../src/content/catalog';
import { dungeonEncounterCatalog, hobgoblinDungeonEncounterCatalog } from '../../src/content/dungeonEncounters';
import { berserkerBattleContent } from '../../src/content/quarryFamily';
import { regionalTerrainContent } from '../../src/content/regionalTerrain';
import type { ContentCatalog, HeroTactic, MapRecord, TerrainId } from '../../src/content/types';
import { previewAttack } from '../../src/domain/combat';
import { CURRENT_DUNGEON_ENCOUNTER_POLICY, encounterBattleCatalog, selectDungeonEncounter } from '../../src/domain/dungeonEncounters';
import { openingAccuracy } from '../../src/domain/effects';
import { previewMove } from '../../src/domain/grid';
import { decodeBattleSave, encodeBattleSave } from '../../src/domain/saveEnvelope';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleEvent, BattleState, Command, UnitState } from '../../src/domain/types';

// Each effect has its own tests. These cover the order in docs/combat-effects.md where
// terrain hazards (#171) meet statuses, typed traits and the Orc's charge (#166, #168, #169).
const MAP_ID = 'map:combat_effects';
type Spawns = MapRecord['spawns'];
function battle(base: ContentCatalog, spawns: Spawns, cells: Record<number, TerrainId>) {
  const map: MapRecord = { id: MAP_ID, width: 8, height: 1, spawns,
    cells: Array.from({ length: 8 }, (_, x) => ({ x, y: 0, elevation: 0, terrainId: cells[x] ?? 'grass' })) };
  // The shipped Quarry spikes and Ember lava, on one strip.
  const catalog = (['quarry-v2', 'ember-wastes-v2'] as const).reduce<ContentCatalog>(
    (content, profile) => regionalTerrainContent(content, generatedBattlefieldSources[profile]), { ...base, maps: { [MAP_ID]: map } });
  const created = createBattle(MAP_ID, 7, catalog);
  assert(created.ok);
  return { catalog, state: created.state };
}
/** Give one unit the turn and patch units to an accepted mid-battle boundary. */
const at = (state: BattleState, actor: number, patches: Record<number, Partial<UnitState>> = {}): BattleState => ({ ...state,
  commandCount: 1, activeIndex: state.initiative.indexOf(actor),
  units: state.units.map(unit => ({ ...unit, ...patches[unit.id] }) as UnitState) });
const unit = (state: BattleState, id: number) => state.units.find(candidate => candidate.id === id)!;
const types = (events: readonly BattleEvent[]) => events.map(event => event.type);
const wait = (unitId: number): Command => ({ type: 'endTurn', unitId });
function accept(state: BattleState, command: Command, catalog: ContentCatalog) {
  const result = dispatch(state, command, catalog);
  assert(result.ok, JSON.stringify(result));
  // Every accepted boundary replays and survives a save.
  expect(replayCommandSequence(state, [command], catalog)).toEqual(result);
  const saved = encodeBattleSave(result.state, catalog);
  assert(saved.ok);
  expect(decodeBattleSave(saved.text, catalog)).toMatchObject({ ok: true, state: result.state });
  return result;
}

describe('combat effects contract', () => {
  it('terrain damage is untyped and ignores resistance, vulnerability and status immunity', () => {
    const graveyard = encounterBattleCatalog(selectDungeonEncounter(66, 1, 0, CURRENT_DUNGEON_ENCOUNTER_POLICY));
    const { catalog, state } = battle(graveyard, [
      { id: 1, side: 'heroes', unitId: 'fighter', x: 7, y: 0 }, { id: 2, side: 'enemies', unitId: 'skeleton_archer', x: 0, y: 0 },
    ], { 1: 'spikes', 2: 'lava_flow' });
    const archer = catalog.enemies.skeleton_archer;
    expect(archer).toMatchObject({ damageTraits: { piercing: 'resistant' }, immunities: ['weakened', 'debuff'] });
    const ready = at(state, 2), move = { type: 'move', unitId: 2, to: { x: 2, y: 0 } } as const;
    expect(previewMove(ready, move, catalog)).toMatchObject({ ok: true, hazardHits: [{ trigger: 'crossing', damage: 2 }, { trigger: 'entry', damage: 3 }] });
    const moved = accept(ready, move, catalog);
    expect(moved.events.filter(event => event.type === 'damaged')).toEqual([
      { type: 'damaged', unitId: 2, damage: 2, hp: archer.stats.maxHp - 2 },
      { type: 'damaged', unitId: 2, damage: 3, hp: archer.stats.maxHp - 5 },
    ]);
    expect(unit(accept(moved.state, wait(2), catalog).state, 2).hp).toBe(archer.stats.maxHp - 8);
    expect(moved.state.rng).toEqual(ready.rng);
  });

  const hexed: Spawns = [
    { id: 1, side: 'heroes', unitId: 'fighter', x: 0, y: 0 }, { id: 2, side: 'heroes', unitId: 'ranger', x: 2, y: 0 },
    { id: 3, side: 'enemies', unitId: 'goblin_shaman', x: 5, y: 0 }, { id: 4, side: 'enemies', unitId: 'goblin_grunt', x: 7, y: 0 },
  ];
  it('burns the outgoing unit before its turn-end statuses expire', () => {
    const { catalog, state } = battle(battleCatalog, hexed, { 0: 'lava_flow' });
    const ready = at(state, 1, { 1: { weakenedBy: 3 } });
    const ended = accept(ready, wait(1), catalog);
    expect(types(ended.events)).toEqual(['terrainHazardTriggered', 'damaged', 'turnEnded', 'weakenedExpired', 'turnStarted']);
    expect(unit(ended.state, 1)).toMatchObject({ hp: unit(ready, 1).hp - 3 });
    expect(unit(ended.state, 1).weakenedBy).toBeUndefined();
  });

  it('a lethal burn also ends the statuses its victim caused, then passes the turn once', () => {
    const { catalog, state } = battle(battleCatalog, hexed, { 5: 'lava_flow' });
    const ready = at(state, 3, { 1: { weakenedBy: 3 }, 3: { hp: 3, markedBy: 2 } });
    const ended = accept(ready, wait(3), catalog);
    expect(ended.events.filter(event => event.type === 'weakenedExpired')).toEqual([{ type: 'weakenedExpired', unitId: 1, sourceId: 3 }]);
    expect(ended.events.filter(event => event.type === 'markExpired')).toEqual([{ type: 'markExpired', unitId: 3, sourceId: 2 }]);
    expect(types(ended.events).filter(type => ['terrainHazardTriggered', 'damaged', 'defeated', 'turnEnded', 'turnStarted'].includes(type)))
      .toEqual(['terrainHazardTriggered', 'damaged', 'defeated', 'turnEnded', 'turnStarted']);
    expect(ended.state).toMatchObject({ outcome: 'ongoing', commandCount: ready.commandCount + 1 });
    expect(unit(ended.state, 1).weakenedBy).toBeUndefined();
    expect(unit(ended.state, 3)).toMatchObject({ hp: 0 });
    expect(unit(ended.state, 3).markedBy).toBeUndefined();
  });

  it('a lethal crossing cancels the rest of a charge without a roll, Exposure or Frenzy', () => {
    const { catalog, state } = battle(berserkerBattleContent(battleCatalog), [
      { id: 1, side: 'heroes', unitId: 'fighter', x: 4, y: 0 },
      { id: 2, side: 'enemies', unitId: 'orc_berserker', x: 0, y: 0 }, { id: 3, side: 'enemies', unitId: 'goblin_grunt', x: 7, y: 0 },
    ], { 2: 'spikes' });
    const charge = { type: 'useAbility', unitId: 2, abilityId: recklessCharge.id, target: { unitId: 1 } } as const;
    const healthy = at(state, 2), ready = at(state, 2, { 2: { hp: 2 } });
    expect(previewAttack(healthy, charge, catalog)).toMatchObject({ ok: true, charge: { hazardHits: [{ trigger: 'crossing', damage: 2 }] } });
    const survived = accept(healthy, charge, catalog);
    expect(types(survived.events)).toContain('attackRolled');
    expect(unit(survived.state, 2)).toMatchObject({ cell: { x: 3, y: 0 }, recklessExposure: healthy.round });

    const fell = accept(ready, charge, catalog);
    expect(fell.events[0]).toEqual({ type: 'moved', unitId: 2, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }] });
    expect(types(fell.events).filter(type => type === 'attackRolled' || type === 'recklessExposure' || type === 'bloodFrenzy')).toEqual([]);
    expect(types(fell.events)).toContain('defeated');
    expect(unit(fell.state, 1).hp).toBe(unit(ready, 1).hp);
    expect(unit(fell.state, 2)).toMatchObject({ hp: 0, cell: { x: 2, y: 0 } });
    expect(unit(fell.state, 2)).not.toHaveProperty('recklessExposure');
    expect(fell.state.rng).toEqual(ready.rng);
    expect(fell.state.initiative[fell.state.activeIndex]).not.toBe(2);
  });
});

describe('learned lessons (#641)', () => {
  const spawns: Spawns = [
    { id: 1, side: 'heroes', unitId: 'fighter', x: 2, y: 0 }, { id: 2, side: 'heroes', unitId: 'ranger', x: 1, y: 0 },
    { id: 3, side: 'heroes', unitId: 'mage', x: 0, y: 0 }, { id: 4, side: 'enemies', unitId: 'goblin_grunt', x: 3, y: 0 },
  ];
  const strike: Command = { type: 'useAbility', unitId: 1, abilityId: 'ability:basic_attack', target: { unitId: 4 } };
  function setup(...tactics: HeroTactic[]) {
    return battle({ ...battleCatalog, heroes: { ...battleCatalog.heroes,
      fighter: { ...battleCatalog.heroes.fighter, ...(tactics.length ? { tactics } : {}) } } }, spawns, {});
  }
  const accuracy = (state: BattleState, catalog: ContentCatalog) => {
    const preview = previewAttack(state, strike, catalog);
    assert(preview.ok);
    const rolled = accept(state, strike, catalog).events.find(event => event.type === 'attackRolled');
    expect(rolled).toMatchObject({ bonus: preview.bonus, ...(preview.bonusBreakdown ? { bonusBreakdown: preview.bonusBreakdown } : {}) });
    return preview.bonus - catalog.heroes.fighter.stats.accuracy;
  };

  it('grants formation accuracy only to the hero who learned it, beside a living ally', () => {
    const learned = setup('formationFighting'), untaught = setup();
    expect(accuracy(at(learned.state, 1), learned.catalog)).toBe(1);
    expect(accuracy(at(untaught.state, 1), untaught.catalog)).toBe(0);
    expect(accuracy(at(learned.state, 1, { 2: { hp: 0 } }), learned.catalog)).toBe(0);
    // Grunts never form up, even beside each other.
    expect(learned.catalog.enemies.goblin_grunt).not.toHaveProperty('tactics');
  });

  it.each([
    ['Taunted', { tauntedBy: 1 }], ['Pinned', { movementBlock: { sourceId: 2, abilityId: 'ability:pinning_shot' } }],
    ['Snared', { movementBlock: { sourceId: 3, abilityId: 'ability:frost_snare' } }],
  ] as [string, Partial<UnitState>][])('exploits a %s enemy until its source falls', (_, control) => {
    const { state } = setup();
    const target = { ...unit(state, 4), ...control } as UnitState;
    const units = state.units.map(candidate => candidate.id === 4 ? target : candidate);
    const { catalog } = setup('exploitOpening');
    const actor = unit(state, 1);
    expect(openingAccuracy(actor, target, units, catalog)).toBe(1);
    expect(openingAccuracy(actor, unit(state, 4), units, catalog)).toBe(0);
    expect(openingAccuracy(actor, target, units, setup().catalog)).toBe(0);
    expect(openingAccuracy(unit(state, 2), target, units, catalog)).toBe(0);
    expect(openingAccuracy(actor, target, units.map(candidate => ({ ...candidate, ...(candidate.id === 4 ? {} : { hp: 0 }) }) as UnitState), catalog)).toBe(0);
  });

  it('names real encounters', () => {
    const compositions = [...dungeonEncounterCatalog.compositions, ...hobgoblinDungeonEncounterCatalog.compositions].map(({ id }) => id);
    for (const [id, lesson] of Object.entries(lessonCatalog)) {
      expect(lesson.id).toBe(id);
      expect(compositions).toContain(lesson.source);
    }
  });
});
