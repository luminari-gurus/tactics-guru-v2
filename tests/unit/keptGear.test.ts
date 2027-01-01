import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKSHOPS } from '../../src/content/recipes';
import { craftDungeon, workshopLocation } from '../../src/domain/dungeon';
import { dungeonContent } from '../../src/content/dungeon';
import { classGearCatalog } from '../../src/content/items';
import { ACCOUNT_INVENTORY_MAX_CODE_UNITS, decodeAccountInventory, emptyAccountInventory, encodeAccountInventory, grantMaterials,
  readAccountInventory, stashGear } from '../../src/domain/accountInventory';
import { hashJson } from '../../src/domain/contentIdentity';
import { acceptDungeonBattle, availableBlessings, currentFloor, DUNGEON_GEAR_RARITY, dungeonBoundary, dungeonItem, floorMap, freshLocalDungeon, readDungeon,
  startDungeonBattle, stepDungeon, withMaterials, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon, LOCAL_RULES_SAVE_FORMAT } from '../../src/domain/dungeonSaveEnvelope';
import { neighbors, poiCell } from '../../src/domain/exploration';
import * as items from '../../src/domain/items';
import type { KeptGear } from '../../src/domain/keptGear';
import { createIsolatedAccountStorage, type AccountStorage } from '../../src/persistence/accountStorage';
import { deliverDungeonGear, dungeonAccountClosedKey, keepDungeonGear } from '../../src/persistence/dungeonEndReceipt';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { atCell } from '../helpers/dungeonFixtures';

const good = (result: DungeonResult) => { assert(result.ok, result.ok ? '' : result.reason); return result.state; };
const rated = (id: string, seed: number): DungeonState => ({ ...withMaterials(freshLocalDungeon(id, seed)), gearRarity: DUNGEON_GEAR_RARITY });
const charm: KeptGear = { instanceId: 'older-run:floor:2:reward:1:loot', itemId: 'item:warding_charm', rarity: 'rare' };
const take = (state: DungeonState, gear: KeptGear) => dungeonItem(state, { ...dungeonBoundary(state), type: 'takeFromStash', gear });

/** Walk up to this encounter and start it. Null when nothing beside it can be stood on. */
function enter(state: DungeonState, slot: number) {
  const floor = currentFloor(state), map = floorMap(floor.descriptor);
  const target = poiCell(floor.exploration.pois.find(poi => poi.encounterSlot === slot)!, map.width);
  for (const approach of neighbors(target, map.width, map.height)) {
    const placed = readDungeon(atCell(state, approach)), entered = placed.ok ? startDungeonBattle(placed.state, target) : placed;
    if (entered.ok) return entered.state;
  }
  return null;
}
const settle = (state: DungeonState, outcome: 'playerWin' | 'playerLoss') => good(acceptDungeonBattle(state, { ...state.activeBattle!, outcome,
  units: state.activeBattle!.units.map(unit => unit.side === (outcome === 'playerWin' ? 'enemy' : 'player') ? { ...unit, hp: 0 } : unit) }));
/** A dungeon that has really won a fight and picked up a piece of equipment. */
const found = (() => {
  for (let seed = 0; seed < 80; seed++) {
    const entered = enter(rated(`kept-${seed}`, seed), 0);
    if (!entered) continue;
    const won = settle(entered, 'playerWin'), { cell } = currentFloor(won).loot![0];
    const stepped = stepDungeon(won, { id: won.id, depth: won.depth, revision: won.revision, destination: cell });
    if (stepped.ok && stepped.state.phase === 'ready' && stepped.state.ownership.equipment.length) return stepped.state;
  }
  throw Error('No seed drops equipment');
})();

function memory() {
  const data = new Map<string, string>(), refused = new Set<string>();
  const storage = new Proxy({
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, text: string) => { if (refused.has(key)) throw new DOMException('full', 'QuotaExceededError'); data.set(key, text); },
    removeItem: (key: string) => { data.delete(key); },
  }, { ownKeys: () => [...data.keys()], getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }) }) as unknown as Storage;
  return { data, refused, storage };
}
const gearIn = async (account: AccountStorage) => { const loaded = await account.load(); assert(loaded.ok); return loaded.inventory.gear ?? []; };

describe('gear stash in the account', () => {
  const sign = (format: number, inventory: unknown) => {
    const body = { kind: 'tactics-guru/account-inventory', format, inventory };
    return JSON.stringify({ ...body, digest: hashJson(body) });
  };
  it('writes format 4 only once there is gear, and keeps gear beside materials', () => {
    const empty = emptyAccountInventory(), stocked = stashGear(empty, [charm]);
    expect(JSON.parse(encodeAccountInventory(empty)!).format).toBe(3);
    const text = encodeAccountInventory(stocked)!;
    expect(JSON.parse(text).format).toBe(4);
    expect(decodeAccountInventory(text)).toEqual({ ok: true, inventory: stocked });
    const granted = grantMaterials(stocked, [{ materialId: 'material:arcane-dust', quantity: 1 }]); assert(granted.ok);
    expect(granted.inventory.gear).toEqual([charm]);
    expect(decodeAccountInventory(sign(3, stocked))).toEqual({ ok: false, reason: 'invalid' });
    expect(decodeAccountInventory(sign(4, empty))).toEqual({ ok: false, reason: 'invalid' });
  });
  it('never stores one piece twice', () => {
    const once = stashGear(emptyAccountInventory(), [charm]);
    expect(stashGear(once, [charm])).toBe(once);
  });
  it('rejects unknown, low or malformed gear, and consumables', () => {
    for (const gear of [[], [charm, charm], [{ ...charm, rarity: 'uncommon' }], [{ ...charm, rarity: 'mythic' }], [{ ...charm, itemId: 'item:nope' }],
      [{ ...charm, itemId: 'item:healing_draught' }], [{ ...charm, instanceId: 'no-place' }], [{ ...charm, extra: 1 }], {}])
      expect(readAccountInventory({ ...emptyAccountInventory(), gear }), JSON.stringify(gear)).toBeNull();
  });
  it('holds two thousand pieces', () => {
    const gear = Array.from({ length: 2000 }, (_, i) => ({ ...charm, instanceId: `${crypto.randomUUID()}:floor:${i + 1}:reward:3:loot`, rarity: 'legendary' as const }));
    const text = encodeAccountInventory({ ...emptyAccountInventory(), gear }); assert(text);
    expect(text.length).toBeLessThanOrEqual(ACCOUNT_INVENTORY_MAX_CODE_UNITS);
  });
});

describe('gear at the end of a dungeon', () => {
  const piece = found.ownership.equipment[0], next = rated('next-run', 4);
  const endings = {
    'End Run': (storage: ReturnType<typeof createDungeonStorage>) => storage.end(found, storage.inspect().primary.text, undefined, null).status === 'committed',
    'New Game': (storage: ReturnType<typeof createDungeonStorage>) => storage.replace(storage.inspect(), next).ok,
    'an overwriting save': (storage: ReturnType<typeof createDungeonStorage>) => storage.save(next).ok,
    'removing the save': (storage: ReturnType<typeof createDungeonStorage>) => storage.remove('primary', storage.inspect().primary.text).ok,
    defeat: (storage: ReturnType<typeof createDungeonStorage>) => storage.save(lost).ok,
  };
  // Lost a later fight with the piece still held.
  const lost = settle(enter(found, 1)!, 'playerLoss');
  const setup = () => {
    const { data, refused, storage } = memory(), dungeons = createDungeonStorage(() => storage);
    assert(dungeons.save(found).ok);
    return { data, refused, storage, dungeons, account: createIsolatedAccountStorage().storage, key: dungeonAccountClosedKey(found.id) };
  };
  beforeEach(() => { vi.restoreAllMocks(); });
  it.each(['End Run','New Game','defeat'])('keeps only the crafted rare piece after %s', async ending => {
    let crafted: DungeonState | undefined;
    for (let seed=0; seed<64; seed++) {
      const state={...rated('forge',seed),workshops:WORKSHOPS} as const;
      const cell=workshopLocation(currentFloor(state));
      if(cell===null) continue;
      const result=good(craftDungeon(atCell(state,cell),'recipe:warding-charm'));
      if(result.ownership.equipment[0].rarity!=='rare') continue;
      crafted=good(craftDungeon(result,'recipe:healing-draught'));
      if(enter(crafted,0)) break;
    }
    assert(crafted);
    const {storage}=memory(), dungeons=createDungeonStorage(()=>storage);
    assert(dungeons.save(crafted).ok);
    if (ending==='End Run') expect(dungeons.end(crafted,dungeons.inspect().primary.text,undefined,null).status).toBe('committed');
    else if (ending==='New Game') expect(dungeons.replace(dungeons.inspect(),next).ok).toBe(true);
    else expect(dungeons.save(settle(enter(crafted,0)!,'playerLoss')).ok).toBe(true);
    const account=createIsolatedAccountStorage().storage;
    await deliverDungeonGear(storage,account);
    await deliverDungeonGear(storage,account);
    expect(await gearIn(account)).toEqual([{instanceId:'forge:craft:0',itemId:'item:warding_charm',rarity:'rare'}]);
  });
  // Keep the independent found-item boundary test even though found loot is Common.
  const makeRare = () => vi.spyOn(items, 'keptEquipment').mockImplementation(({ equipment }) => equipment.map(owned => ({ ...owned, rarity: 'rare' })));

  it.each(Object.entries(endings))('%s leaves Common gear and consumables behind', async (_name, finish) => {
    const { data, storage, dungeons, account, key } = setup();
    expect(finish(dungeons)).toBe(true);
    expect(data.has(key)).toBe(false);
    await deliverDungeonGear(storage, account);
    expect(await gearIn(account)).toEqual([]);
  });
  it.each(Object.entries(endings))('%s sends Rare gear to the stash exactly once', async (_name, finish) => {
    makeRare();
    const { data, storage, dungeons, account, key } = setup();
    expect(finish(dungeons)).toBe(true);
    const waiting = data.get(key)!;
    // A tab that closed between the account write and clearing the key repeats the delivery.
    for (let i = 0; i < 2; i++) {
      data.set(key, waiting);
      await deliverDungeonGear(storage, account);
      expect(data.get(key)).toBe('1');
      expect(await gearIn(account)).toEqual([{ ...piece, rarity: 'rare' }]);
    }
  });
  it.each(Object.entries(endings))('%s is refused when the gear cannot be kept', (_name, finish) => {
    makeRare();
    const { data, refused, dungeons, key } = setup(), saved = data.get(DUNGEON_KEYS.primary);
    refused.add(key);
    expect(finish(dungeons)).toBe(false);
    expect(data.get(DUNGEON_KEYS.primary)).toBe(saved);
    refused.clear();
    expect(finish(dungeons)).toBe(true);
  });
  it('keeps every waiting piece when an ending is retried from an older save', async () => {
    makeRare();
    const { data, storage, account, key } = setup(), later = { ...piece, instanceId: `${found.id}:floor:2:reward:0:loot` };
    const holding = (...equipment: (typeof piece)[]) => ({ id: found.id, ownership: { ...found.ownership, equipment } });
    expect(keepDungeonGear(storage, holding(piece, later))).toBe(true);
    // That ending never reached its save. An older copy, holding only the first piece, ends instead.
    expect(keepDungeonGear(storage, holding(piece))).toBe(true);
    await deliverDungeonGear(storage, account);
    expect(await gearIn(account)).toEqual([piece, later].map(owned => ({ ...owned, rarity: 'rare' })));
    expect(data.get(key)).toBe('1');
  });
  it('keeps gear waiting while the account cannot be written', async () => {
    makeRare();
    const { data, storage, dungeons, account, key } = setup();
    assert(endings['End Run'](dungeons));
    const waiting = data.get(key);
    await deliverDungeonGear(storage, { ...account, mutate: async () => ({ ok: false, reason: 'unavailable' }) });
    expect(data.get(key)).toBe(waiting);
    await deliverDungeonGear(storage, account);
    expect(await gearIn(account)).toHaveLength(1);
  });
});

describe('stash gear in a dungeon', () => {
  it('is saved, reloaded, worn, and returned without going back through the account', () => {
    const fresh = rated('borrower', 5), held = good(take(fresh, charm));
    expect(held.ownership.equipment).toEqual([charm]);
    const saved = encodeDungeon(held); assert(saved.ok);
    expect(JSON.parse(saved.text).format).toBe(LOCAL_RULES_SAVE_FORMAT);
    expect(decodeDungeon(saved.text)).toEqual({ ok: true, state: held });
    const worn = good(dungeonItem(held, { ...dungeonBoundary(held), type: 'equipItem', instanceId: charm.instanceId, heroId: 'fighter', slot: 'charm' }));
    expect(items.projectOwnedCatalog(worn.ownership, worn.party, dungeonContent.catalog, classGearCatalog).heroes.fighter.stats.armorClass)
      .toBe(dungeonContent.catalog.heroes.fighter.stats.armorClass + 1);
    const { data, storage } = memory(), dungeons = createDungeonStorage(() => storage);
    assert(dungeons.save(worn).ok);
    expect(dungeons.end(worn, dungeons.inspect().primary.text, undefined, null).status).toBe('committed');
    expect(data.has(dungeonAccountClosedKey(worn.id))).toBe(false);
    const returned = good(dungeonItem(worn, { ...dungeonBoundary(worn), type: 'discardEquipment', instanceId: charm.instanceId }));
    expect(returned.ownership).toEqual(fresh.ownership);
  });
  it('refuses a seventh item, a second copy and gear made in the same dungeon', () => {
    let state = rated('borrower', 5);
    for (let i = 1; i <= 6; i++) state = good(take(state, { ...charm, instanceId: `older-run:floor:${i}:reward:0:loot` }));
    expect(take(state, charm)).toEqual({ ok: false, reason: 'capacity' });
    const one = good(take(rated('borrower', 5), charm));
    expect(take(one, charm).ok).toBe(false);
    expect(take(one, { ...charm, instanceId: 'borrower:floor:1:reward:0:loot' })).toEqual({ ok: false, reason: 'wrongContext' });
  });
  it('is refused below Rare, and in dungeons that do not track rarity', () => {
    const state = rated('borrower', 5);
    expect(take(state, { ...charm, rarity: 'common' })).toEqual({ ok: false, reason: 'invalidCommand' });
    expect(take(freshLocalDungeon('borrower', 5), charm)).toEqual({ ok: false, reason: 'wrongContext' });
    const held = good(take(state, charm));
    for (const equipment of [[{ ...charm, rarity: 'common' }], [{ ...charm, rarity: 'mythic' }], [charm, charm]])
      expect(readDungeon({ ...held, ownership: { ...held.ownership, equipment } }).ok).toBe(false);
  });
  it('cannot be traded for a blessing, because the stash would keep it', () => {
    // Slot 2 is the guardian.
    const held = good(take(settle(enter(rated('blessed', 5), 2)!, 'playerWin'), charm));
    expect(availableBlessings(held).map(({ id }) => id)).toContain('blessing:aim');
    expect(dungeonItem(held, { ...dungeonBoundary(held), type: 'takeBlessing', blessingId: 'blessing:aim', payment: charm.instanceId })).toEqual({ ok: false, reason: 'notOwned' });
  });
});
