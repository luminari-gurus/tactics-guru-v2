import { assert, describe, expect, it } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { classGearCatalog, itemCatalog } from '../../src/content/items';
import type { EquipmentSlot, ItemId, ItemOwnership } from '../../src/content/itemTypes';
import type { HeroId } from '../../src/content/types';
import { changePreparation, preparationItemTarget, projectOwnedCatalog, readItemOwnership, refitParty, wornMaxHp } from '../../src/domain/items';
import { awardHero, progressHero, readProgressHero, type ProgressHero } from '../../src/domain/progression';
import { itemCatalogIdentity } from '../../src/domain/rewards';
import { dungeonBattle, dungeonBoundary, dungeonItem, dungeonLootReward, freshLocalDungeon, readDungeon, startDungeonBattle, stepDungeon,
  acceptDungeonBattle, currentFloor, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { ENCOUNTER_KINDS } from '../../src/content/encounterKinds';
import { atEncounter, checkedDungeon, clearedLocalDungeon, contactBattle } from '../helpers/dungeonFixtures';
import { itemEffectText } from '../../src/ui/itemEffectText';

const items = classGearCatalog, base = dungeonContent.catalog;
const boundary = { runId: 'gear', revision: 0, encounterId: 'e', boundaryId: 'b', itemRevision: 0 };
interface Party { readonly party: readonly ProgressHero[]; readonly ownership: ItemOwnership }
/** One owned copy of each item, with its item ID as the instance ID. */
const start = (...itemIds: ItemId[]): Party => ({
  party: (['fighter', 'ranger', 'mage'] as const).map(id => progressHero(id, 0, base.heroes[id].stats.maxHp, base)),
  ownership: { consumables: [], equipment: itemIds.map(itemId => ({ itemId, instanceId: itemId })), assignments: [] },
});
function change({ party, ownership }: Party, type: 'equipItem' | 'unequipItem', itemId: ItemId, heroId: HeroId) {
  const def = items[itemId];
  assert(def.kind === 'equipment');
  return changePreparation(ownership, party, { ...boundary, type, instanceId: itemId, heroId, slot: def.slot }, base, items);
}
function accepted(state: Party, type: 'equipItem' | 'unequipItem', itemId: ItemId, heroId: HeroId): Party {
  const result = change(state, type, itemId, heroId);
  assert(result.ok, JSON.stringify(result));
  return result;
}
const worn = (state: Party, heroId: HeroId) => state.ownership.assignments.filter(a => a.heroId === heroId).map(a => [a.slot, a.instanceId]);
const stats = (state: Party, heroId: HeroId) => projectOwnedCatalog(state.ownership, state.party, base, items).heroes[heroId].stats;
const mage = (state: Party) => state.party[2];

describe('equipment slots and class gear (#173)', () => {
  it('keeps the existing item catalog, and gives each class item one hero and one described effect', () => {
    expect(itemCatalogIdentity(itemCatalog)).toBe('sha256:ce7d3c77deae70f4f73e00e86e2e99178567daec0a4cd0e284b1d3af00a4129b');
    const added = Object.values(classGearCatalog).filter(item => !Object.hasOwn(itemCatalog, item.id));
    expect(added).toHaveLength(9);
    for (const item of added) expect(item).toMatchObject({ kind: 'equipment', eligibleHeroes: [expect.any(String)] });
    expect(added.map(itemEffectText)).toEqual(['+1 power', '+2 power', '+1 armor class', '+1 power', '+1 accuracy', '+1 armor class',
      '+1 movement', '+1 power', '+2 max HP']);
  });

  it('fills three slots independently and replaces only the matching one', () => {
    let state = start('item:training_blade', 'item:iron_sword', 'item:padded_cuirass', 'item:whetstone');
    for (const item of ['item:training_blade', 'item:padded_cuirass', 'item:whetstone'] as const) state = accepted(state, 'equipItem', item, 'fighter');
    expect(stats(state, 'fighter')).toEqual({ ...base.heroes.fighter.stats, power: base.heroes.fighter.stats.power + 2, armorClass: base.heroes.fighter.stats.armorClass + 1 });
    state = accepted(state, 'equipItem', 'item:iron_sword', 'fighter');
    expect(worn(state, 'fighter')).toEqual([['armor', 'item:padded_cuirass'], ['charm', 'item:whetstone'], ['weapon', 'item:iron_sword']]);
    expect(stats(state, 'fighter').power).toBe(base.heroes.fighter.stats.power + 3);
    state = accepted(state, 'unequipItem', 'item:padded_cuirass', 'fighter');
    expect(worn(state, 'fighter')).toEqual([['charm', 'item:whetstone'], ['weapon', 'item:iron_sword']]);
    // Projecting twice from the base gives the same numbers.
    expect(stats(state, 'fighter')).toEqual(stats(state, 'fighter'));
    expect(stats(accepted(start('item:trail_kit'), 'equipItem', 'item:trail_kit', 'ranger'), 'ranger').move).toBe(base.heroes.ranger.stats.move + 1);
  });

  it('refuses another class, the wrong slot and saved duplicates of a slot', () => {
    const state = start('item:iron_sword', 'item:training_blade');
    expect(change(state, 'equipItem', 'item:iron_sword', 'mage').ok).toBe(false);
    expect(changePreparation(state.ownership, state.party, { ...boundary, type: 'equipItem', instanceId: 'item:iron_sword', heroId: 'fighter', slot: 'charm' }, base, items).ok).toBe(false);
    const read = (assignments: { heroId: HeroId; slot: EquipmentSlot; instanceId: string }[]) =>
      readItemOwnership({ ...state.ownership, assignments }, 'gear', items, () => true).ok;
    const sword = { heroId: 'fighter', slot: 'weapon', instanceId: 'item:iron_sword' } as const;
    expect(read([sword])).toBe(true);
    expect(read([sword, { ...sword, instanceId: 'item:training_blade' }])).toBe(false);
    expect(read([{ ...sword, slot: 'armor' }])).toBe(false);
    expect(read([{ ...sword, heroId: 'mage' }])).toBe(false);
  });

  it('raises max HP without healing, and never gains HP from swapping', () => {
    const bare = start('item:traveling_garb');
    let state = accepted(bare, 'equipItem', 'item:traveling_garb', 'mage');
    expect(mage(state)).toMatchObject({ hp: 11, maxHp: 13 });
    expect(stats(state, 'mage').maxHp).toBe(13);
    const draught = items['item:healing_draught'];
    expect(preparationItemTarget(draught, mage(state), state.party)).toEqual({ ok: true, hp: 13 });
    // Taking it off at full HP lowers current HP to the old maximum.
    state = { ...state, party: state.party.map(hero => ({ ...hero, hp: hero.maxHp })) };
    for (let i = 0; i < 3; i++) {
      state = accepted(state, 'unequipItem', 'item:traveling_garb', 'mage');
      expect(mage(state)).toMatchObject({ hp: 11, maxHp: 11 });
      state = accepted(state, 'equipItem', 'item:traveling_garb', 'mage');
      expect(mage(state)).toMatchObject({ hp: 11, maxHp: 13 });
    }
    const discarded = { ...state.ownership, equipment: [], assignments: [] };
    expect(refitParty(state.party, state.ownership, discarded, items)).toEqual(bare.party);
  });

  it('revives, levels up and reads saves with the worn maximum', () => {
    const { party, ownership } = accepted(start('item:traveling_garb'), 'equipItem', 'item:traveling_garb', 'mage');
    const hero = party[2], fallen = { ...hero, hp: 0 };
    expect(preparationItemTarget(items['item:revive_kit'], fallen, party)).toEqual({ ok: true, hp: Math.floor(13 * 0.35) });
    const levelled = awardHero({ ...hero, hp: 1 }, 90, base), plain = awardHero(progressHero('mage', 0, 1, base), 90, base);
    expect(levelled).toMatchObject({ level: 2, maxHp: plain.maxHp + 2, hp: plain.maxHp + 2 });
    const bonus = wornMaxHp('mage', ownership, items);
    expect(bonus).toBe(2);
    expect(readProgressHero({ ...hero, hp: 13 }, 'mage', base, bonus)).toEqual({ ...hero, hp: 13 });
    expect(readProgressHero({ ...hero, hp: 14 }, 'mage', base, bonus)).toBeNull();
    // The bonus and the equipment that gives it always travel together.
    expect(readProgressHero(hero, 'mage', base)).toBeNull();
    expect(readProgressHero({ ...hero, maxHp: 11 }, 'mage', base, bonus)).toBeNull();
  });
});

describe('class gear drops in new local dungeons (#173)', () => {
  it('pins the catalog behind class-gear-v1', () => {
    // Saved drops are checked against this catalog. Changing it needs a new version, not a new hash here.
    expect(itemCatalogIdentity(classGearCatalog)).toBe('sha256:b5ce69910f8f05e4d1d9a43a8da606236943931889dcf6463e7af6c8ae8ef4cf');
  });

  it('keeps every consumable drop and the odds of equipment, and can drop every piece', () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 400; seed++) for (const kind of ENCOUNTER_KINDS) {
      const floor = { id: 'drops', seed, depth: 1 };
      const without = dungeonLootReward(floor, 0, 0, 0, kind), withGear = dungeonLootReward({ ...floor, classGear: 'class-gear-v1' }, 0, 0, 0, kind);
      if (itemCatalog[without.itemId].kind === 'consumable') expect(withGear).toEqual(without);
      else expect(classGearCatalog[withGear.itemId].kind).toBe('equipment');
      seen.add(withGear.itemId);
    }
    expect([...seen].sort()).toEqual(Object.keys(classGearCatalog).sort());
  });

  /** Win a first fight whose drop is `itemId`, then step onto it. */
  function found(itemId: ItemId): DungeonState {
    for (let seed = 0; seed < 512; seed++) {
      const id = `gear-${seed}`;
      if (dungeonLootReward({ id, seed, depth: 1, classGear: 'class-gear-v1' }, 0, 0, 0, 'normal').itemId !== itemId) continue;
      const fresh = freshLocalDungeon(id, seed);
      const fight = contactBattle(fresh, 0), battle = fight.activeBattle!;
      const won = checkedDungeon(acceptDungeonBattle(fight, { ...battle, outcome: 'playerWin',
        units: battle.units.map(unit => unit.side === 'enemy' ? { ...unit, hp: 0 } : unit) }));
      const loot = currentFloor(won).loot![0];
      expect(loot.itemId).toBe(itemId);
      return checkedDungeon(stepDungeon(won, { id: won.id, depth: 1, revision: won.revision, destination: loot.cell }));
    }
    throw Error(`No seed drops ${itemId}`);
  }
  const command = (state: DungeonState, type: 'equipItem' | 'unequipItem', heroId: HeroId, slot: EquipmentSlot) =>
    dungeonItem(state, { ...dungeonBoundary(state), type, heroId, slot, instanceId: state.ownership.equipment[0].instanceId });
  const reload = (state: DungeonState) => {
    const saved = encodeDungeon(state);
    assert(saved.ok);
    expect(JSON.parse(saved.text).format).toBe(24);
    return checkedDungeon(decodeDungeon(saved.text));
  };

  it('carries a found weapon through pickup, equip, reload and battle', () => {
    const state = found('item:iron_sword');
    expect(command(state, 'equipItem', 'mage', 'weapon')).toEqual({ ok: false, reason: 'invalidTarget' });
    const armed = checkedDungeon(command(state, 'equipItem', 'fighter', 'weapon'));
    expect(reload(armed)).toEqual(armed);
    expect(dungeonBattle(atEncounter(reload(armed), 1))!.catalog.heroes.fighter.stats.power).toBe(base.heroes.fighter.stats.power + 2);
  });

  it('saves HP above the class maximum only while the garb is worn', () => {
    const worn = checkedDungeon(command(found('item:traveling_garb'), 'equipItem', 'mage', 'armor'));
    const healed = checkedDungeon(readDungeon({ ...worn, party: worn.party.map(hero => ({ ...hero, hp: hero.maxHp })) }));
    const mageRow = healed.party[2];
    expect(reload(healed).party[2]).toEqual(mageRow);
    const fight = checkedDungeon(startDungeonBattle(atEncounter(healed, 1)));
    expect(fight.activeBattle!.units.find(unit => unit.defId === 'mage')!.hp).toBe(mageRow.maxHp);
    expect(reload(fight)).toEqual(fight);
    const { assignments: _, ...unworn } = healed.ownership;
    expect(readDungeon({ ...healed, ownership: { ...unworn, assignments: [] } })).toEqual({ ok: false, reason: 'invalidParty' });
    const bare = checkedDungeon(dungeonItem(healed, { ...dungeonBoundary(healed), type: 'discardEquipment', instanceId: healed.ownership.equipment[0].instanceId }));
    expect(bare.party[2]).toMatchObject({ maxHp: mageRow.maxHp - 2, hp: mageRow.maxHp - 2 });
  });

  it('rejects class gear attributed to a legacy reward choice', () => {
    const state = clearedLocalDungeon(4, [[0]]);
    const equipment = [{ instanceId: `${state.id}:floor:1:reward:0:option:0`, itemId: 'item:training_blade' }];
    expect(readDungeon({ ...state, ownership: { ...state.ownership, equipment } })).toEqual({ ok: false, reason: 'invalidOwnership' });
  });

  it('rejects class gear in a dungeon without it', () => {
    const { classGear: _, ...plain } = found('item:iron_sword');
    expect(readDungeon(plain).ok).toBe(false);
    expect(readDungeon({ ...found('item:iron_sword'), classGear: 'class-gear-v2' })).toEqual({ ok: false, reason: 'invalidState' });
  });
});
