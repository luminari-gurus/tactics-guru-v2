import { readFileSync } from 'node:fs';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { ITEM_BOUNDS } from '../../src/content/itemTypes';
import { victoryAutoCollectIntent, type DungeonAutoCollectIntent } from '../../src/domain/dungeonAutoCollect';
import { acceptDungeonBattle, currentFloor, dungeonBoundary, floorMap, freshDungeon, readDungeon, startDungeonBattle,
  type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { movableExploration, neighbors } from '../../src/domain/exploration';
import { createDungeonStorage } from '../../src/persistence/dungeonStorage';
import { boundaryLedger, resolveKeyedEvent } from '../../src/telemetry/ledger';
import { sanitizeEvent } from '../../src/telemetry/privacy';
import { bindTelemetry, type Properties, type TelemetryEvent } from '../../src/telemetry/telemetry';
import { atCell, atEncounter, dungeonContactApproach, guardianFirstRewardFixture } from '../helpers/dungeonFixtures';

afterEach(() => bindTelemetry());

const good = (result: DungeonResult) => { assert(result.ok, result.ok ? '' : result.reason); return result.state; };
function memory() {
  const entries = new Map<string, string>();
  return { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); } };
}
function continued(state: DungeonState, data = memory()) {
  const storage = createDungeonStorage(() => data);
  assert(storage.save(state).ok);
  const session = new DungeonSession(state, storage);
  assert(session.continue(session.inspect()));
  return { session, data };
}
/** Records what the browser sink would send, through the same bounded ledger it uses. */
function sink() {
  const sent: { name: TelemetryEvent; properties: Properties; key?: string }[] = [], once = boundaryLedger();
  bindTelemetry({ event: (name, properties, key, duplicate) => {
    const chosen = resolveKeyedEvent(once, name, properties, key, duplicate);
    if (chosen) sent.push({ name, properties: chosen, key: chosen === properties ? key : undefined });
  }, error: vi.fn() });
  return sent;
}
const named = (sent: ReturnType<typeof sink>, ...names: TelemetryEvent[]) => sent.filter(item => names.includes(item.name));
const encounterEvents = ['dungeon_encounter_started', 'dungeon_encounter_resumed', 'dungeon_encounter_outcome'] as const;
const lootEvents = ['dungeon_loot_dropped', 'dungeon_loot_collected'] as const;

/** A contact battle at the given slot, so a victory leaves ground loot and an automatic-collection intent. */
function contactEntry(slot: number, seed = 13) {
  const { state, approach, target } = dungeonContactApproach(slot, seed);
  return good(startDungeonBattle(atCell(state, approach), target));
}
const finished = (entry: DungeonState, outcome: 'playerWin' | 'playerLoss') => ({ ...entry, activeBattle: { ...entry.activeBattle!, outcome,
  units: entry.activeBattle!.units.map(unit => unit.side === (outcome === 'playerWin' ? 'enemy' : 'player') ? { ...unit, hp: 0 } : unit) } });
/** Continue at a decided battle and let the session accept it, capturing the victory intent. */
async function accepted(entry: DungeonState, data = memory()) {
  const { session } = continued(entry, data);
  let intent: DungeonAutoCollectIntent | undefined;
  session.onVictory = value => { intent = value; };
  expect(await session.startEncounter()).toBeNull();
  return { session, intent, data };
}

it('sends only allowlisted encounter and loot properties', () => {
  const result = sanitizeEvent({ uuid: 'e', event: 'dungeon_loot_collected', properties: { route: 'dungeon', encounter_slot: 3,
    encounter_kind: 'vault', dungeon_biome: 'storm-coast', item_kind: 'equipment', pickup_mode: 'stairs', itemId: 'item:aiming_charm', lootId: 'secret' } },
  '', '', false)!;
  expect(result.properties).toMatchObject({ encounter_slot: 3, encounter_kind: 'vault', dungeon_biome: 'storm-coast', item_kind: 'equipment', pickup_mode: 'stairs' });
  expect(JSON.stringify(result)).not.toMatch(/secret|aiming|itemId|lootId/);
  const invalid = sanitizeEvent({ uuid: 'e', event: 'dungeon_encounter_started', properties: { encounter_slot: 4, encounter_kind: 'dragon',
    dungeon_biome: 'storm-coast-v1', pickup_mode: 'teleport' } }, '', '', false)!;
  for (const key of ['encounter_slot', 'encounter_kind', 'dungeon_biome', 'pickup_mode']) expect(invalid.properties).not.toHaveProperty(key);
});

it('allowlists encounter kinds without loading dungeon content into the telemetry transport', () => {
  // The transport imports the sanitizer; a content import would make every event wait on (and fail with) catalog building.
  expect(readFileSync('src/telemetry/privacy.ts', 'utf8')).not.toMatch(/content\/dungeon/);
  expect(readFileSync('src/content/encounterKinds.ts', 'utf8')).not.toMatch(/^import /m);
});

it('reports a fresh encounter entry once, and opening that battle is not a resume', async () => {
  const state = atEncounter(freshDungeon('telemetry-encounter-fresh', 13));
  const sent = sink();
  const { session } = continued(state);
  sent.length = 0;
  expect(await session.startEncounter()).not.toBeNull();
  expect(named(sent, ...encounterEvents)).toEqual([{ name: 'dungeon_encounter_started', key: undefined, properties: {
    route: 'dungeon', mode: 'local', phase: 'battle', floor_band: '1', encounter_slot: 0,
    encounter_kind: currentFloor(state).descriptor.encounters[0].selection.kind, dungeon_biome: expect.any(String) } }]);
});

it('reports a restored active battle once per opening, again after a reload, never as a fresh entry', async () => {
  const restored = good(startDungeonBattle(atEncounter(freshDungeon('telemetry-encounter-restored', 13))));
  const sent = sink();
  const { session, data } = continued(restored);
  expect(await session.startEncounter()).not.toBeNull();
  expect(await session.startEncounter()).not.toBeNull();
  expect(named(sent, ...encounterEvents).map(item => item.name)).toEqual(['dungeon_encounter_resumed']);
  session.dispose();
  const reloaded = new DungeonSession(restored, createDungeonStorage(() => data));
  assert(reloaded.continue(reloaded.inspect()));
  expect(await reloaded.startEncounter()).not.toBeNull();
  expect(named(sent, ...encounterEvents).map(item => item.name)).toEqual(['dungeon_encounter_resumed', 'dungeon_encounter_resumed']);
  expect(named(sent, 'dungeon_encounter_resumed')[0].properties).toMatchObject({ phase: 'battle', encounter_slot: 0, floor_band: '1' });
});

it('reports an accepted victory by its actual slot with the ground loot it dropped, once across a replay', async () => {
  // Slot 1 is won before slot 0, so the reported slot cannot be the completion count.
  const entry = contactEntry(1), decided = finished(entry, 'playerWin');
  const sent = sink();
  await accepted(decided);
  await accepted(decided);
  expect(named(sent, 'dungeon_encounter_outcome', ...lootEvents)).toEqual([
    { name: 'dungeon_encounter_outcome', key: expect.stringMatching(new RegExp(`^${entry.id}:1:1:outcome:.+`)), properties: expect.objectContaining({ outcome: 'victory', encounter_slot: 1, floor_band: '1' }) },
    { name: 'dungeon_loot_dropped', key: expect.stringMatching(new RegExp(`^${currentFloor(good(acceptDungeonBattle(entry, decided.activeBattle))).loot![0].id}:dropped:.+`)),
      properties: expect.objectContaining({ encounter_slot: 1, floor_band: '1', item_kind: expect.stringMatching(/^(consumable|equipment)$/) }) },
  ]);
});

it('counts a re-fight after a backup rollback as a new start, outcome and drop', async () => {
  const ready = atEncounter(freshDungeon('telemetry-encounter-refight', 13));
  const sent = sink();
  for (let attempt = 0; attempt < 2; attempt++) {
    const { session } = continued(ready);
    expect(await session.startEncounter()).not.toBeNull();
    session.dispose();
  }
  expect(named(sent, ...encounterEvents).map(item => item.name)).toEqual(['dungeon_encounter_started', 'dungeon_encounter_started']);

  // Encounter seeds are deterministic, so the re-fight shares the slot; only the decided battle differs.
  const entry = contactEntry(1), won = finished(entry, 'playerWin');
  const closer = { ...won, activeBattle: { ...won.activeBattle!, commandCount: won.activeBattle!.commandCount + 3 } };
  sent.length = 0;
  await accepted(won);
  await accepted(finished(entry, 'playerLoss'));
  await accepted(closer);
  await accepted(closer);
  expect(named(sent, 'dungeon_encounter_outcome', 'dungeon_loot_dropped').map(item => [item.name, item.properties.outcome ?? item.properties.encounter_slot]))
    .toEqual([['dungeon_encounter_outcome', 'victory'], ['dungeon_loot_dropped', 1], ['dungeon_encounter_outcome', 'defeat'],
      ['dungeon_encounter_outcome', 'victory'], ['dungeon_loot_dropped', 1]]);
});

it('reports an accepted defeat as a defeat outcome', async () => {
  const entry = contactEntry(0);
  const sent = sink();
  await accepted(finished(entry, 'playerLoss'));
  expect(named(sent, 'dungeon_encounter_outcome', ...lootEvents)).toEqual([{ name: 'dungeon_encounter_outcome', key: expect.stringMatching(new RegExp(`^${entry.id}:1:0:outcome:.+`)),
    properties: expect.objectContaining({ outcome: 'defeat', phase: 'defeat', encounter_slot: 0 }) }]);
});

it('distinguishes a manual pickup from a successful automatic collection', async () => {
  const sent = sink();
  const manual = await accepted(finished(contactEntry(0), 'playerWin'));
  assert(manual.intent);
  expect(await manual.session.step({ ...manual.session.spatialBoundary, destination: manual.intent.destination })).toBe(true);
  const auto = await accepted(finished(contactEntry(0, 28), 'playerWin'));
  assert(auto.intent);
  expect(await auto.session.autoCollect(auto.intent, () => true)).toBe(true);
  expect(named(sent, 'dungeon_loot_collected').map(item => item.properties.pickup_mode)).toEqual(['manual', 'auto']);
});

it('reports nothing for a refused pickup or full inventory, then the pickup once capacity frees', async () => {
  const entry = contactEntry(0), won = good(acceptDungeonBattle(entry, finished(entry, 'playerWin').activeBattle));
  const intent = victoryAutoCollectIntent(entry, won); assert(intent);
  expect(currentFloor(won).loot![0].itemId).toBe('item:revive_kit');
  const full = good(readDungeon({ ...won, party: won.party.map(hero => hero.heroId === 'mage' ? { ...hero, hp: 0 } : hero),
    ownership: { ...won.ownership, consumables: [{ itemId: 'item:revive_kit', quantity: ITEM_BOUNDS.stack.max }] } }));
  const sent = sink();
  const { session, data } = continued(full);
  expect(await session.autoCollect(intent, () => true)).toBe(false);
  expect(await session.step({ ...session.spatialBoundary, destination: intent.destination })).toBe(true);
  expect(currentFloor(session.snapshot).loot![0].remaining).toBe(1);
  expect(named(sent, ...lootEvents)).toEqual([]);

  // A refused save publishes nothing, so it reports nothing either.
  createDungeonStorage(() => data).save(freshDungeon('telemetry-loot-conflict', 2));
  expect(await session.dispatch({ ...dungeonBoundary(session.snapshot), type: 'useItem', itemId: 'item:revive_kit', heroId: 'mage' })).toBe(false);
  expect(named(sent, ...lootEvents)).toEqual([]);

  const { session: retry } = continued(session.snapshot);
  expect(await retry.dispatch({ ...dungeonBoundary(retry.snapshot), type: 'useItem', itemId: 'item:revive_kit', heroId: 'mage' })).toBe(true);
  expect(named(sent, ...lootEvents)).toEqual([{ name: 'dungeon_loot_collected', key: undefined,
    properties: expect.objectContaining({ pickup_mode: 'manual', item_kind: 'consumable' }) }]);
});

it('reports a pickup that accompanies a stair transition as a stairs pickup', async () => {
  const base = freshDungeon('telemetry-loot-stairs', 13), floor = currentFloor(base), map = floorMap(floor.descriptor), contact = floor.descriptor.downstairs;
  const origin = neighbors(contact, map.width, map.height).find(cell => map.cells[cell])!;
  const exploration = movableExploration(floor.exploration, floor.descriptor.seed, 2, 'ready');
  const staged = atCell({ ...base, floors: [{ ...floor, completed: 2, exploration: { ...exploration,
    pois: exploration.pois.map(poi => poi.encounterSlot === 2 ? { ...poi, x: contact % map.width, y: Math.floor(contact / map.width) } : poi) } }] }, origin);
  const entry = good(startDungeonBattle(good(readDungeon(staged)), contact));
  const won = good(acceptDungeonBattle(entry, finished(entry, 'playerWin').activeBattle));
  const sent = sink();
  const { session } = continued(won);
  expect(await session.step({ ...session.spatialBoundary, destination: contact })).toBe(true);
  expect(session.snapshot.depth).toBe(2);
  expect(named(sent, 'dungeon_loot_collected', 'dungeon_floor_entered').map(item => [item.name, item.properties.pickup_mode ?? item.properties.direction]))
    .toEqual([['dungeon_loot_collected', 'stairs'], ['dungeon_floor_entered', 'descend']]);
});

it('a legacy saved reward claim invents no ground-loot events', async () => {
  const legacy = guardianFirstRewardFixture();
  const sent = sink();
  const { session } = continued(legacy);
  const offer = session.snapshot.offer!;
  expect(await session.dispatch({ ...dungeonBoundary(session.snapshot), type: 'claimReward', offerId: offer.id, itemId: offer.options[0].itemId })).toBe(true);
  expect(named(sent, ...lootEvents)).toEqual([]);
});
