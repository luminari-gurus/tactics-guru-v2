import { assert, describe, expect, it } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { currentFloor, dungeonMaterialSourcesHere, freshLocalDungeon, materialClaimKey, readDungeon, remainingMaterials,
  settleDungeonMaterialPickup, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { claimMaterialPickup, emptyAccountInventory, grantMaterials, materialQuantity } from '../../src/domain/accountInventory';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { createIsolatedAccountStorage } from '../../src/persistence/accountStorage';
import { dungeonCellMarker, dungeonGatherNodes, dungeonNodeContents } from '../../src/ui/dungeonMap';
import { atCell } from '../helpers/dungeonFixtures';

const good = (result: DungeonResult) => { assert(result.ok, result.ok ? '' : result.reason); return result.state; };
function onNode() {
  for (let seed = 0; seed < 60; seed++) {
    const fresh = freshLocalDungeon(`harvest-${seed}`, seed), node = currentFloor(fresh).nodes![0];
    if (node) return { state: good(readDungeon(atCell(fresh, node.cell))), node };
  }
  throw new Error('No seed with a gathering node');
}
function memory() {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, text: string) => { values.set(key, text); }, removeItem: (key: string) => { values.delete(key); } };
}
async function owned(account: ReturnType<typeof createIsolatedAccountStorage>) {
  const loaded = await account.storage.load(); assert(loaded.ok); return loaded.inventory;
}
function session(state: DungeonState, account = createIsolatedAccountStorage(), data = memory()) {
  const storage = createDungeonStorage(() => data);
  assert(storage.save(state).ok);
  const owner = new DungeonSession(state, storage);
  owner.materialAccount = () => account.storage;
  assert(owner.continue(owner.inspect()));
  return { owner, data, account };
}
const saved = (data: ReturnType<typeof memory>) => {
  const decoded = decodeDungeon(data.getItem(DUNGEON_KEYS.primary)!); assert(decoded.ok); return decoded.state;
};
const savedNode = (data: ReturnType<typeof memory>, id: string) => saved(data).floors.flatMap(f => f.nodes ?? []).find(n => n.id === id)!;

describe('gathering node harvest', () => {
  it('harvests a node once into the account and saves it empty', async () => {
    const { state, node } = onNode(), { owner, data, account } = session(state);
    expect(dungeonMaterialSourcesHere(state).map(source => source.id)).toEqual([node.id]);
    expect(await owner.collectMaterials()).toBe(true); // Joins the claim started by continue().
    expect(await owner.collectMaterials()).toBe(false);
    const inventory = await owned(account);
    for (const pile of node.materials) expect(materialQuantity(inventory, pile.materialId)).toBe(pile.quantity);
    expect(inventory.pickups.map(receipt => receipt.key)).toEqual([materialClaimKey(node)]);
    expect(savedNode(data, node.id).materials.every(pile => pile.remaining === 0)).toBe(true);
    expect(dungeonMaterialSourcesHere(owner.snapshot)).toEqual([]);
    expect(owner.lootStatus).toContain('Gathered');
    expect(owner.snapshot.revision).toBe(state.revision);
  });

  it('leaves overflow on the node when the stack is full', async () => {
    const { state, node } = onNode(), [pile] = node.materials;
    const full = grantMaterials(emptyAccountInventory(), [{ materialId: pile.materialId, quantity: 99 }]); assert(full.ok);
    const { owner, data, account } = session(state, createIsolatedAccountStorage(full.inventory));
    await owner.collectMaterials();
    expect(savedNode(data, node.id).materials[0].remaining).toBe(pile.quantity);
    expect((await owned(account)).pickups).toEqual([]);
    expect(owner.lootStatus).toContain('Material stack full');
  });

  it('settles from the receipt without granting again after a lost dungeon save', async () => {
    const { state, node } = onNode(), account = createIsolatedAccountStorage();
    assert((await account.storage.mutate(inv => {
      const claim = claimMaterialPickup(inv, materialClaimKey(node), remainingMaterials(node)); assert(claim.ok); return claim.inventory;
    })).ok);
    const before = await owned(account), { owner, data } = session(state, account);
    await owner.collectMaterials();
    expect((await owned(account)).materials).toEqual(before.materials);
    expect(savedNode(data, node.id).materials.every(pile => pile.remaining === 0)).toBe(true);
  });

  it('keeps a harvested node empty on reload and rejects a stale settle', async () => {
    const { state, node } = onNode(), { owner, data } = session(state);
    await owner.collectMaterials();
    owner.dispose();
    const reloaded = saved(data);
    expect(currentFloor(reloaded).nodes!.find(n => n.id === node.id)!.materials.every(pile => pile.remaining === 0)).toBe(true);
    expect(dungeonMaterialSourcesHere(reloaded)).toEqual([]);
    expect(settleDungeonMaterialPickup(reloaded, [{ lootId: node.id, before: node.materials, refused: [] }]))
      .toEqual({ ok: false, reason: 'staleLoot' });
  });
});

describe('gathering node map presentation', () => {
  it('marks unharvested nodes and lists their materials', () => {
    const { state, node } = onNode(), floor = currentFloor(state);
    expect([...dungeonGatherNodes(floor).keys()]).toContain(node.cell);
    expect(dungeonNodeContents(node)).toMatch(/^[A-Z][^×]+ ×\d$/);
    const harvested = { ...floor, nodes: floor.nodes!.map(n => ({ ...n, materials: n.materials.map(pile => ({ ...pile, remaining: 0 })) })) };
    expect(dungeonGatherNodes(harvested).size).toBe(0);
    expect(dungeonCellMarker('', undefined, false, true)).toBe('✿');
    expect(dungeonCellMarker('', undefined, true, true)).toBe('◆');
    expect(dungeonCellMarker('↓', undefined, false, true)).toBe('↓');
  });
});
