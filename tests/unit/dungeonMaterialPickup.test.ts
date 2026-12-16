import { assert, describe, expect, it } from 'vitest';
import { DungeonSession, materialPickupFeedback } from '../../src/app/DungeonSession';
import { victoryAutoCollectIntent } from '../../src/domain/dungeonAutoCollect';
import { acceptDungeonBattle, currentFloor, DUNGEON_MATERIAL_LOOT, DUNGEON_VICTORY_RECOVERY, readDungeon, settleDungeonMaterialPickup,
  startDungeonBattle, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { emptyAccountInventory, grantMaterials, materialQuantity } from '../../src/domain/accountInventory';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { createIsolatedAccountStorage } from '../../src/persistence/accountStorage';
import { atCell, dungeonContactApproach } from '../helpers/dungeonFixtures';
import type { MaterialId } from '../../src/content/craftingMaterials';

const good = (result: DungeonResult) => { assert(result.ok, result.ok ? '' : result.reason); return result.state; };
function victory(seed = 13) {
  const { state, approach, target } = dungeonContactApproach(0, seed);
  const flagged = good(readDungeon({ ...atCell(state, approach), victoryRecovery: DUNGEON_VICTORY_RECOVERY, materialLoot: DUNGEON_MATERIAL_LOOT }));
  const entry = good(startDungeonBattle(flagged, target)), battle = entry.activeBattle!;
  const won = good(acceptDungeonBattle(entry, { ...battle, outcome: 'playerWin',
    units: battle.units.map(unit => unit.side === 'enemy' ? { ...unit, hp: 0 } : unit) }));
  const intent = victoryAutoCollectIntent(entry, won); assert(intent);
  return { won, intent, pile: currentFloor(won).loot![0] };
}
function memory() {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, text: string) => { values.set(key, text); }, removeItem: (key: string) => { values.delete(key); } };
}
async function owned(account: ReturnType<typeof createIsolatedAccountStorage>) {
  const loaded = await account.storage.load(); assert(loaded.ok); return loaded.inventory;
}
function session(won: DungeonState, data = memory(), account: ReturnType<typeof createIsolatedAccountStorage> | null = createIsolatedAccountStorage()) {
  const storage = createDungeonStorage(() => data);
  if (data.getItem(DUNGEON_KEYS.primary) === null) assert(storage.save(won).ok);
  const owner = new DungeonSession(won, storage);
  owner.materialAccount = account ? () => account.storage : null;
  assert(owner.continue(owner.inspect()));
  return { owner, data, account };
}
const savedPile = (data: ReturnType<typeof memory>, lootId: string) => {
  const saved = JSON.parse(data.getItem(DUNGEON_KEYS.primary)!).payload as DungeonState;
  return saved.floors.flatMap(floor => floor.loot ?? []).find(loot => loot.id === lootId)!;
};

describe('dungeon material pickup', () => {
  it('collects the pile into the account, then saves the emptied pile', async () => {
    const { won, intent, pile } = victory(), { owner, data, account } = session(won);
    expect(await owner.autoCollect(intent, () => true)).toBe(true);
    expect(await owner.collectMaterials()).toBe(true); // Joins the step's in-flight claim.
    expect(await owner.collectMaterials()).toBe(false); // Nothing left under the party.
    const inventory = await owned(account!);
    for (const drop of pile.materials!) expect(materialQuantity(inventory, drop.materialId)).toBe(drop.quantity);
    expect(inventory.pickups).toHaveLength(1);
    expect(currentFloor(owner.snapshot).loot![0].materials!.every(m => m.remaining === 0)).toBe(true);
    expect(savedPile(data, pile.id).materials!.every(m => m.remaining === 0)).toBe(true);
    expect(owner.lootStatus).toContain('Gathered');
    expect(JSON.stringify(owner.snapshot.ownership)).not.toContain('material:');
  });

  it('leaves overflow on the pile, and a later visit with room takes it under a new receipt', async () => {
    const { won, intent, pile } = victory(), target = pile.materials![0];
    const full = grantMaterials(emptyAccountInventory(), [{ materialId: target.materialId, quantity: 99 }]); assert(full.ok);
    const account = createIsolatedAccountStorage(full.inventory), { owner, data } = session(won, memory(), account);
    expect(await owner.autoCollect(intent, () => true)).toBe(true);
    await owner.collectMaterials();
    const left = savedPile(data, pile.id).materials!.find(m => m.materialId === target.materialId)!;
    expect(left.remaining).toBe(target.quantity);
    expect(owner.lootStatus).toContain('Material stack full');
    // Spend some, then claim again from the same cell: the pile has fewer units, so the key is new.
    assert((await account.storage.mutate(inv => ({ ...inv, materials: inv.materials.map(s => s.materialId === target.materialId ? { ...s, quantity: 50 } : s) }))).ok);
    expect(await owner.collectMaterials()).toBe(true);
    expect(materialQuantity(await owned(account), target.materialId)).toBe(50 + target.quantity);
    expect(savedPile(data, pile.id).materials!.every(m => m.remaining === 0)).toBe(true);
  });

  it('never grants twice when the dungeon save is lost after the account write', async () => {
    const { won, intent, pile } = victory();
    const first = session(won);
    expect(await first.owner.autoCollect(intent, () => true)).toBe(true);
    const before = await owned(first.account!);
    // Simulate a crash before the dungeon save: put back the stepped-onto save whose pile is still full.
    const stepped = first.owner.snapshot, unsettled = { ...stepped, floors: stepped.floors.map(floor => ({ ...floor,
      loot: floor.loot?.map(loot => loot.id === pile.id ? { ...loot, materials: pile.materials } : loot) })) };
    first.owner.dispose();
    const data = memory(); assert(createDungeonStorage(() => data).save(good(readDungeon(unsettled))).ok);
    const second = session(good(readDungeon(unsettled)), data, first.account);
    await second.owner.collectMaterials();
    const after = await owned(first.account!);
    expect(after.materials).toEqual(before.materials);
    expect(savedPile(data, pile.id).materials!.every(m => m.remaining === 0)).toBe(true);
  });

  it('leaves materials on the ground when no account storage is available', async () => {
    for (const account of [null, undefined]) {
      const { won, intent, pile } = victory(), { owner, data } = session(won, memory(), account ?? null);
      if (account === undefined) owner.materialAccount = () => null;
      expect(await owner.autoCollect(intent, () => true)).toBe(true);
      expect(await owner.collectMaterials()).toBe(false);
      expect(savedPile(data, pile.id).materials).toEqual(pile.materials);
      expect(owner.lootStatus).toContain('Crafting materials stay on the ground');
    }
  });

  it('testing sessions without dungeon storage never touch account storage', async () => {
    const { won, intent, pile } = victory(), account = createIsolatedAccountStorage();
    const owner = new DungeonSession(won, null);
    owner.materialAccount = () => account.storage;
    expect(await owner.autoCollect(intent, () => true)).toBe(true);
    await owner.collectMaterials();
    expect(account.inspectBytes().size).toBe(0);
    expect(currentFloor(owner.snapshot).loot![0].materials).toEqual(pile.materials);
  });
});

describe('settleDungeonMaterialPickup', () => {
  it('rejects stale piles and refusals larger than what is left', () => {
    const { won, pile } = victory();
    const id = pile.materials![0].materialId as MaterialId;
    expect(settleDungeonMaterialPickup(won, [{ lootId: pile.id, before: pile.materials!, refused: [] }]).ok).toBe(true);
    expect(settleDungeonMaterialPickup(won, [{ lootId: pile.id, before: [], refused: [] }])).toEqual({ ok: false, reason: 'staleLoot' });
    expect(settleDungeonMaterialPickup(won, [{ lootId: 'nope', before: pile.materials!, refused: [] }])).toEqual({ ok: false, reason: 'staleLoot' });
    expect(settleDungeonMaterialPickup(won, [{ lootId: pile.id, before: pile.materials!, refused: [{ materialId: id, quantity: 99 }] }]))
      .toEqual({ ok: false, reason: 'invalidLoot' });
  });

  it('describes gathered and refused materials', () => {
    const amounts = [{ materialId: 'material:arcane-dust' as MaterialId, quantity: 2 }];
    expect(materialPickupFeedback(amounts, [])).toBe('Gathered Arcane Dust ×2.');
    expect(materialPickupFeedback([], amounts)).toBe('Material stack full: Arcane Dust ×2 remain on the ground.');
  });
});


describe('map pile presentation', () => {
  it('keeps a pile visible while only materials remain and lists them after items', async () => {
    const { dungeonLootContents, dungeonLootPiles } = await import('../../src/ui/dungeonMap');
    const { won, pile } = victory(), floor = currentFloor(won);
    const itemTaken = { ...floor, loot: [{ ...pile, remaining: 0 as const }] };
    const piles = dungeonLootPiles(itemTaken);
    expect([...piles.keys()]).toEqual([pile.cell]);
    expect(dungeonLootContents(piles.get(pile.cell)!)).not.toMatch(/Charm|Draught|Kit/);
    expect(dungeonLootContents(piles.get(pile.cell)!)).toMatch(/×\d/);
    const empty = { ...floor, loot: [{ ...pile, remaining: 0 as const, materials: pile.materials!.map(m => ({ ...m, remaining: 0 })) }] };
    expect(dungeonLootPiles(empty).size).toBe(0);
  });
});
