import { assert, describe, expect, it } from 'vitest';
import type { BlessingId } from '../../src/content/blessings';
import type { ItemOwnership } from '../../src/content/itemTypes';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { previewAttack } from '../../src/domain/combat';
import { availableBlessings, dungeonBattle, dungeonBoundary, dungeonItem, freshLocalDungeon, projectDungeonHeroes, readDungeon,
  startDungeonBattle, SURVIVOR_VICTORY_RECOVERY, travelDungeon, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { dungeonContent } from '../../src/content/dungeon';
import { atDownstairs, atEncounter, checkedDungeon, clearedLocalDungeon } from '../helpers/dungeonFixtures';

const MEDICINE = 'blessing:field_medicine', AIM = 'blessing:aim', WARDING = 'blessing:warding';
const DRAUGHT = 'item:healing_draught', refused = { ok: false, reason: 'unavailableBlessing' };
const charm = (state: DungeonState, reward: number) => `${state.id}:floor:1:reward:${reward}:option:0`;
/** A dungeon with these encounters cleared on each floor (2 is the guardian); two draughts, one worn charm and one spare charm. */
function rewarded(cleared: readonly (readonly number[])[]): DungeonState {
  const state = clearedLocalDungeon(4, cleared);
  const ownership: ItemOwnership = { consumables: [{ itemId: DRAUGHT, quantity: 2 }],
    equipment: [0, 1].map(reward => ({ instanceId: charm(state, reward), itemId: 'item:warding_charm' as const })),
    assignments: [{ heroId: 'fighter', slot: 'charm', instanceId: charm(state, 0) }] };
  return checkedDungeon(readDungeon({ ...state, ownership, blessings: [] }));
}
const first = rewarded([[1, 2]]);
const take = (state: DungeonState, blessingId: BlessingId, payment: string = DRAUGHT) =>
  dungeonItem(state, { ...dungeonBoundary(state), type: 'takeBlessing', blessingId, payment });
const neighborCell = (units: readonly { readonly cell: { readonly x: number; readonly y: number } }[], { x, y }: { readonly x: number; readonly y: number }) =>
  [{ x: x - 1, y }, { x: x + 1, y }, { x, y: y - 1 }, { x, y: y + 1 }].find(cell => !units.some(unit => unit.cell.x === cell.x && unit.cell.y === cell.y))!;
const offered = (state: DungeonState) => availableBlessings(state).map(({ id }) => id);

describe('guardian blessings (#174)', () => {
  it('offers one blessing per beaten guardian, including after returning to the floor', () => {
    expect(offered({ ...freshLocalDungeon('no-guardian', 4), blessings: [] })).toEqual([]);
    expect(offered(rewarded([[0, 1]]))).toEqual([]);
    expect(offered(first)).toEqual([AIM, WARDING]);
    const blessed = checkedDungeon(take(first, AIM));
    expect(offered(blessed)).toEqual([]);
    expect(take(blessed, WARDING)).toEqual(refused);

    // The unspent offer follows the party down and back up.
    const cleared = rewarded([[0, 1, 2]]);
    const below = checkedDungeon(travelDungeon(atDownstairs(cleared), 'descend', cleared.revision));
    expect(offered(below)).toEqual([AIM, WARDING]);
    const back = checkedDungeon(travelDungeon(below, 'ascend', below.revision));
    expect(offered(checkedDungeon(take(back, AIM)))).toEqual([]);
  });

  it('gives each blessing once per run, so bonuses stop growing', () => {
    let state = rewarded([[0, 1, 2], [1, 2]]);
    state = checkedDungeon(take(state, AIM));
    expect(offered(state)).toEqual([WARDING]);
    expect(take(state, AIM)).toEqual(refused);
    state = checkedDungeon(take(state, WARDING));
    expect(state.blessings).toEqual([AIM, WARDING]);
    expect(offered(state)).toEqual([]);
  });

  it('trades exactly one consumable or unworn charm, and changes nothing when refused', () => {
    const before = canonical(first);
    expect(checkedDungeon(take(first, AIM)).ownership).toEqual({ ...first.ownership, consumables: [{ itemId: DRAUGHT, quantity: 1 }] });
    expect(checkedDungeon(take(first, AIM, charm(first, 1))).ownership).toEqual({ ...first.ownership, equipment: [first.ownership.equipment[0]] });
    for (const payment of [charm(first, 0), charm(first, 2), 'item:revive_kit', 'item:warding_charm', ''])
      expect(take(first, AIM, payment)).toEqual({ ok: false, reason: 'notOwned' });
    const { blessings: _, ...disabled } = first;
    expect(take(disabled, AIM)).toEqual(refused);
    expect(dungeonItem(first, { ...dungeonBoundary(first), revision: 99, type: 'takeBlessing', blessingId: AIM, payment: DRAUGHT }))
      .toEqual({ ok: false, reason: 'staleBoundary' });
    expect(canonical(first)).toBe(before);
  });

  it('restores injured and defeated heroes once, and is not offered to a healthy party', () => {
    expect(take(first, MEDICINE)).toEqual(refused);
    const hurt = checkedDungeon(readDungeon({ ...first, party: first.party.map((hero, index) => ({ ...hero, hp: [1, 0, hero.hp][index] })) }));
    expect(offered(hurt)).toEqual([MEDICINE, AIM, WARDING]);
    const healed = checkedDungeon(take(hurt, MEDICINE));
    expect(healed.party).toEqual(first.party);
    expect(healed.blessings).toEqual([MEDICINE]);
  });

  it('raises accuracy and armor class in the sheet and in battle without stacking', () => {
    const plain = dungeonBattle(atEncounter(first, 0))!;
    const stats = (catalog: typeof plain.catalog) => Object.values(catalog.heroes).map(hero => hero.stats);
    for (const [blessing, stat] of [[AIM, 'accuracy'], [WARDING, 'armorClass']] as const) {
      const state = checkedDungeon(take(first, blessing));
      const [built, again] = [1, 2].map(() => dungeonBattle(atEncounter(state, 0))!);
      expect(stats(built.catalog)).toEqual(stats(plain.catalog).map(hero => ({ ...hero, [stat]: hero[stat] + 1 })));
      expect(canonical(again.catalog)).toBe(canonical(built.catalog));
      expect(projectDungeonHeroes(state, dungeonContent.catalog).heroes.ranger.stats[stat])
        .toBe(projectDungeonHeroes(first, dungeonContent.catalog).heroes.ranger.stats[stat] + 1);
      // Enemy maps, rolls and stats are untouched.
      expect(built.state.rng).toEqual(plain.state.rng);
      expect(built.catalog.enemies).toEqual(plain.catalog.enemies);
    }
    // The attack preview uses the bonus, not only the sheet.
    const bonus = (dungeon: DungeonState) => {
      const { state: battle, catalog } = dungeonBattle(atEncounter(dungeon, 0))!;
      const enemy = battle.units.find(unit => unit.side === 'enemy')!, beside = neighborCell(battle.units, enemy.cell);
      const active = { ...battle, activeIndex: battle.initiative.indexOf(1), units: battle.units.map(unit => unit.id === 1 ? { ...unit, cell: beside } : unit) };
      const preview = previewAttack(active, { type: 'useAbility', unitId: 1, abilityId: 'ability:basic_attack', target: { unitId: enemy.id } }, catalog);
      assert(preview.ok, JSON.stringify(preview));
      return preview.bonus;
    };
    expect(bonus(checkedDungeon(take(first, AIM)))).toBe(bonus(first) + 1);
  });

  it('saves blessings and rejects more than the guardians beaten, repeats and unknown ones', () => {
    const blessed = checkedDungeon(take(first, AIM));
    const saved = encodeDungeon(blessed);
    assert(saved.ok);
    expect(JSON.parse(saved.text).format).toBe(24);
    expect(decodeDungeon(saved.text)).toEqual({ ok: true, state: blessed });
    expect(offered(checkedDungeon(decodeDungeon(saved.text)))).toEqual([]);
    const { digest: _digest, ...body } = JSON.parse(saved.text);
    const signed = (payload: unknown) => {
      const next = { ...body, payload };
      return decodeDungeon(canonical({ ...next, digest: hashJson(next) }));
    };
    const { blessings: _, ...without } = blessed;
    expect(signed(without)).toEqual({ ok: false, reason: 'incompatible' });
    const invalid = { ok: false, reason: 'invalidBlessings' };
    for (const blessings of [[AIM, WARDING], ['blessing:unknown'], [{ id: AIM }]]) expect(signed({ ...blessed, blessings })).toEqual(invalid);
    const two = rewarded([[0, 1, 2], [1, 2]]);
    expect(readDungeon({ ...two, blessings: [AIM, AIM] })).toEqual(invalid);
    expect(readDungeon({ ...blessed, victoryRecovery: SURVIVOR_VICTORY_RECOVERY }).ok).toBe(false);
    expect(checkedDungeon(startDungeonBattle(atEncounter(blessed, 0))).blessings).toEqual([AIM]);
  });
});
