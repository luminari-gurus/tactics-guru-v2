import { MATERIAL_SHOP } from '../../src/domain/materialTrade';
import { assert, describe, expect, it, vi } from 'vitest';
import { DungeonSession, materialPickupFeedback } from '../../src/app/DungeonSession';
import { victoryAutoCollectIntent } from '../../src/domain/dungeonAutoCollect';
import { acceptDungeonBattle, currentFloor, DUNGEON_GATHERING, DUNGEON_GEAR_RARITY, DUNGEON_MATERIAL_LOOT, DUNGEON_VICTORY_RECOVERY, dungeonGatherNodes,
  dungeonMaterialSourcesHere, floorMap, readDungeon, settleDungeonMaterialPickup, stepDungeon, freshLocalDungeon,
  startDungeonBattle, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { emptyAccountInventory, grantMaterials, materialQuantity } from '../../src/domain/accountInventory';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';
import { dungeonAccountClosedKey, dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { ACCOUNT_INVENTORY_KEYS, createIsolatedAccountStorage, createLocalAccountStorage, type AccountStorage } from '../../src/persistence/accountStorage';
import { decodeDungeon, encodeDungeon, GATHERING_SAVE_FORMAT } from '../../src/domain/dungeonSaveEnvelope';
import { neighbors, poiCell } from '../../src/domain/exploration';
import { format20Dungeon, atCell, dungeonContactApproach } from '../helpers/dungeonFixtures';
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
function stagedPile() {
  const { won, pile } = victory();
  return { source: pile, state: good(stepDungeon(won, { id: won.id, depth: won.depth,
    revision: won.revision, destination: pile.cell })) };
}
function stagedNode() {
  for (let seed = 0; seed < 40; seed++) {
    const local = format20Dungeon(`gathering-pickup-${seed}`, seed), floor = currentFloor(local);
    const nodes = dungeonGatherNodes(local.id, seed, floor.descriptor);
    const source = nodes.find(node => node.materials[0].quantity >= 2);
    if (source) return { source, state: good(readDungeon(atCell({ ...local, materialLoot: DUNGEON_MATERIAL_LOOT,
      gathering: DUNGEON_GATHERING, floors: [{ ...floor, nodes }] }, source.cell))) };
  }
  throw new Error('No deterministic partial-harvest fixture');
}
const sourceCases = [['pile', stagedPile], ['node', stagedNode]] as const;
function memory() {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, text: string) => { values.set(key, text); }, removeItem: (key: string) => { values.delete(key); } };
}
async function owned(account: {storage:AccountStorage}) {
  const loaded = await account.storage.load(); assert(loaded.ok); return loaded.inventory;
}
const direct:typeof serializeBrowserDungeonWrite = task => { void task(); };
function session(won: DungeonState, data = memory(), account: {storage:AccountStorage} | null = createIsolatedAccountStorage(),
  serialize:typeof serializeBrowserDungeonWrite=direct) {
  const storage = createDungeonStorage(() => data);
  if (data.getItem(DUNGEON_KEYS.primary) === null) assert(storage.save(won).ok);
  const owner = new DungeonSession(won,storage,null,undefined,serialize);
  owner.setMaterialAccount(account ? () => account.storage : null);
  assert(owner.continue(owner.inspect()));
  return { owner, data, account };
}
const sourceKey = (state: DungeonState, source: { readonly id: string }) => source.id.slice(state.id.length + 1);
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
    expect(inventory.dungeons).toEqual([{ id: won.id, taken: { [sourceKey(won, pile)]: pile.materials!.map(m => m.quantity) } }]);
    expect(currentFloor(owner.snapshot).loot![0].materials!.every(m => m.remaining === 0)).toBe(true);
    expect(savedPile(data, pile.id).materials!.every(m => m.remaining === 0)).toBe(true);
    expect(owner.lootStatus).toContain('Gathered');
    expect(JSON.stringify(owner.snapshot.ownership)).not.toContain('material:');
  });

  it('leaves overflow on the pile, and a later visit with room takes it', async () => {
    const { won, intent, pile } = victory(), target = pile.materials![0];
    const full = grantMaterials(emptyAccountInventory(), [{ materialId: target.materialId, quantity: 99 }]); assert(full.ok);
    const bytes=memory(), provider=()=>({storage:createLocalAccountStorage(()=>bytes,async action=>action())});
    const account=provider();
    assert((await account.storage.mutate(()=>full.inventory)).ok);
    const { owner, data } = session(won, memory(), account);
    expect(await owner.autoCollect(intent, () => true)).toBe(true);
    await owner.collectMaterials();
    const left = savedPile(data, pile.id).materials!.find(m => m.materialId === target.materialId)!;
    expect(left.remaining).toBe(target.quantity);
    const text=data.getItem(DUNGEON_KEYS.primary)!;
    const partial=decodeDungeon(text);assert(partial.ok);
    expect(currentFloor(partial.state).loot).toEqual(currentFloor(owner.snapshot).loot);
    const roundtrip=encodeDungeon(partial.state);assert(roundtrip.ok);expect(roundtrip.text).toBe(text);
    expect(owner.lootStatus).toContain('Material stack full');
    const beforeAccount=bytes.getItem(ACCOUNT_INVENTORY_KEYS.primary), durable=new Map(data.values);
    owner.dispose();
    const reloadedAccount=provider(), resumed=session(partial.state,data,reloadedAccount).owner;
    expect(await resumed.collectMaterials()).toBe(false);
    expect(bytes.getItem(ACCOUNT_INVENTORY_KEYS.primary)).toBe(beforeAccount);
    expect(data.values).toEqual(durable);
    // Spend some, then claim again from the same cell.
    assert((await reloadedAccount.storage.mutate(inv => ({ ...inv, materials: inv.materials.map(s => s.materialId === target.materialId ? { ...s, quantity: 50 } : s) }))).ok);
    expect(await resumed.collectMaterials()).toBe(true);
    expect(materialQuantity(await owned(reloadedAccount), target.materialId)).toBe(50 + target.quantity);
    expect(savedPile(data, pile.id).materials!.every(m => m.remaining === 0)).toBe(true);
  });

  it('leaves materials on the ground when no account storage is available', async () => {
    for (const account of [null, undefined]) {
      const { won, intent, pile } = victory(), { owner, data } = session(won, memory(), account ?? null);
      if (account === undefined) owner.setMaterialAccount(() => null);
      expect(await owner.autoCollect(intent, () => true)).toBe(true);
      expect(await owner.collectMaterials()).toBe(false);
      expect(savedPile(data, pile.id).materials).toEqual(pile.materials);
      expect(owner.lootStatus).toContain('Crafting materials stay on the ground');
    }
  });

  it('testing sessions without dungeon storage never touch account storage', async () => {
    const { won, intent, pile } = victory(), account = createIsolatedAccountStorage();
    const owner = new DungeonSession(won, null);
    owner.setMaterialAccount(() => account.storage);
    expect(await owner.autoCollect(intent, () => true)).toBe(true);
    await owner.collectMaterials();
    expect(account.inspectBytes().size).toBe(0);
    expect(currentFloor(owner.snapshot).loot![0].materials).toEqual(pile.materials);
  });
});

it('never defaults a new ordinary run to the material or gathering format', () => {
  const ordinary = encodeDungeon(freshLocalDungeon('ordinary-no-materials', 73)); assert(ordinary.ok);
  expect(JSON.parse(ordinary.text).format).toBe(24);
});

describe.each(sourceCases)('durable %s pickup', (_label, staged) => {
  it.each(['backup', 'primary'] as const)('grants once after a failed %s write and both providers reload', async failedSlot => {
    const { state, source } = staged(), world = memory(), bytes = memory();
    assert(createDungeonStorage(() => world).save(state).ok);
    const priorPrimary = world.getItem(DUNGEON_KEYS.primary)!;
    let fail = true;
    const attempts: string[] = [];
    const access = { ...world, setItem(key: string, text: string) {
      attempts.push(key);
      if (fail && key === DUNGEON_KEYS[failedSlot]) throw Error('test write failed');
      world.setItem(key, text);
    } };
    const firstAccount = { storage: createLocalAccountStorage(() => bytes, async action => action()) };
    const first = session(state, access, firstAccount);
    expect(await first.owner.collectMaterials()).toBe(false);
    const committed = await owned(firstAccount);
    expect(committed.dungeons).toEqual([{ id: state.id, taken: { [sourceKey(state, source)]: source.materials!.map(m => m.quantity) } }]);
    expect(world.getItem(DUNGEON_KEYS.primary)).toBe(priorPrimary);
    expect(attempts).toEqual(failedSlot === 'backup' ? [DUNGEON_KEYS.backup] : [DUNGEON_KEYS.backup, DUNGEON_KEYS.primary]);
    first.owner.dispose();
    fail = false;
    const reloadedAccount = { storage: createLocalAccountStorage(() => bytes, async action => action()) };
    const reload = decodeDungeon(priorPrimary); assert(reload.ok);
    const reloaded = session(reload.state, access, reloadedAccount);
    const beforeAccount = new Map(bytes.values);
    expect(await reloaded.owner.collectMaterials()).toBe(true);
    expect(await owned(reloadedAccount)).toEqual(committed);
    expect(bytes.values).toEqual(beforeAccount);
    expect(reloaded.owner.lootStatus).toContain('had already reached your account');
    const written = world.getItem(DUNGEON_KEYS.primary)!, saved = decodeDungeon(written); assert(saved.ok);
    expect(dungeonMaterialSourcesHere(saved.state)).toEqual([]);
    expect(saved.state.revision).toBe(state.revision);
    expect(encodeDungeon(saved.state)).toEqual({ ok: true, text: written });
    expect(await reloaded.owner.collectMaterials()).toBe(false);
  });

  it('keeps exact slot bytes and inventory unchanged when nothing fits',async()=>{
    const {state,source:pile}=staged(), data=memory();
    assert(createDungeonStorage(()=>data).save(state).ok);
    const full=grantMaterials(emptyAccountInventory(),pile.materials!.map(({materialId})=>({materialId,quantity:99})));assert(full.ok);
    const account=createIsolatedAccountStorage(full.inventory), accountBefore=account.inspectBytes(), before=new Map(data.values);
    const {owner}=session(state,data,account);
    expect(await owner.collectMaterials()).toBe(false);
    expect(owner.lootStatus).toContain('stack full');
    expect(account.inspectBytes()).toEqual(accountBefore);
    expect(data.values).toEqual(before);
  });

  it('takes nothing extra when the player goes back to a save from before the pickup',async()=>{
    const {state}=staged(), data=memory();
    const {owner,account}=session(state,data);
    const before=data.getItem(DUNGEON_KEYS.primary)!;
    expect(await owner.collectMaterials()).toBe(true);
    const once=await owned(account!);
    owner.dispose();
    data.values.clear();data.setItem(DUNGEON_KEYS.primary,before);
    const again=session(state,data,account).owner;
    expect(await again.collectMaterials()).toBe(true);
    expect(await owned(account!)).toEqual(once);
    expect(dungeonMaterialSourcesHere(again.snapshot)).toEqual([]);
  });

  it('closes a replaced dungeon before forgetting it, and refuses it if an old tab brings it back',async()=>{
    const {state:old}=staged(), {state}=staged(), next={...state,id:'successor'} as DungeonState;
    const successor=good(readDungeon(JSON.parse(JSON.stringify(next).replaceAll(old.id,'successor'))));
    const data=memory(), account=createIsolatedAccountStorage();
    const first=session(old,data,account).owner;
    expect(await first.collectMaterials()).toBe(true);
    first.dispose();
    const given=await owned(account);
    // Both slots now hold the successor, as New Game leaves them.
    const replaced=encodeDungeon(successor);assert(replaced.ok);
    data.values.clear();
    for(const slot of [DUNGEON_KEYS.primary,DUNGEON_KEYS.backup]) data.setItem(slot,replaced.text);

    // The key cannot be written: the new dungeon still collects, and the old ledger stays.
    const blocked={...data,setItem(key:string,text:string){if(key===dungeonAccountClosedKey(old.id))throw Error('QuotaExceededError');data.setItem(key,text);}};
    const saved=new Map(data.values);
    expect(await session(successor,blocked,account).owner.collectMaterials()).toBe(true);
    expect((await owned(account)).dungeons.map(ledger=>ledger.id)).toEqual([old.id,'successor']);

    // With room for the key, the same pickup from the same start closes the old dungeon and forgets it.
    data.values.clear();for(const [key,text] of saved) data.setItem(key,text);
    const retry=createIsolatedAccountStorage(given);
    expect(await session(successor,data,retry).owner.collectMaterials()).toBe(true);
    expect(data.getItem(dungeonAccountClosedKey(old.id))).toBe('1');
    expect((await owned(retry)).dungeons.map(ledger=>ledger.id)).toEqual(['successor']);

    const total=await owned(retry), returned=encodeDungeon(old);assert(returned.ok);
    for(const slot of [DUNGEON_KEYS.primary,DUNGEON_KEYS.backup]) data.setItem(slot,returned.text);
    const stale=session(old,data,retry).owner;
    expect(await stale.collectMaterials()).toBe(false);
    expect(stale.lootStatus).toContain('replaced by a newer one');
    expect(await owned(retry)).toEqual(total);
    expect(dungeonMaterialSourcesHere(stale.snapshot)).not.toEqual([]);
  });

  it('needs no closing key for a dungeon that End Run already ended',async()=>{
    const {state}=staged(), data=memory();
    const given={...emptyAccountInventory(),dungeons:[{id:'ended-run',taken:{'floor:1:node:0':[1]}}]};
    const account=createIsolatedAccountStorage(given);
    data.setItem(dungeonEndKey('ended-run'),'1');
    expect(await session(state,data,account).owner.collectMaterials()).toBe(true);
    expect((await owned(account)).dungeons.map(ledger=>ledger.id)).toEqual([state.id]);
    expect(data.getItem(dungeonAccountClosedKey('ended-run'))).toBeNull();
  });

  it('keeps both Dungeon locks while awaiting the account, waits for the primary one and refuses a held writer lock',async()=>{
    for(const denied of [DUNGEON_KEYS.primary+':writer',null]){
      const {state}=staged(), data=memory();assert(createDungeonStorage(()=>data).save(state).ok);
      const first=new Map(data.values), active=new Set<string>();
      const backing=createIsolatedAccountStorage();
      const account={storage:{...backing.storage,async mutate(update:Parameters<AccountStorage['mutate']>[0]){
        await Promise.resolve();
        expect(active).toEqual(new Set([DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]));
        return backing.storage.mutate(update);
      }}};
      vi.stubGlobal('navigator',{locks:{request:async(name:string,...rest:unknown[])=>{
        const run=rest.at(-1) as (lock:object|null)=>unknown;
        // Without `ifAvailable`, the browser queues the request instead of refusing it.
        if(name===DUNGEON_KEYS.primary) expect(rest).toHaveLength(1);
        if(name===denied) return run(null);
        active.add(name);try{return await run({});}finally{active.delete(name);}
      }}});
      try {
        const {owner}=session(state,data,account,serializeBrowserDungeonWrite);
        expect(await owner.collectMaterials()).toBe(denied===null);
        if(denied) {expect(owner.lootStatus).toContain('busy in another tab');expect(data.values).toEqual(first);expect(backing.inspectBytes().size).toBe(0);}
      } finally {vi.unstubAllGlobals();}
    }
  });

  it('rechecks provider and durable world inside the queued account updater',async()=>{
    for(const cause of ['signed-in','provider','stale'] as const) {
      const {state}=staged(), data=memory();assert(createDungeonStorage(()=>data).save(state).ok);
      const backing=createIsolatedAccountStorage(), other=createIsolatedAccountStorage();
      let release!:()=>void, requested!:()=>void;
      const gate=new Promise<void>(resolve=>{release=resolve;}), queued=new Promise<void>(resolve=>{requested=resolve;});
      const account={...backing.storage,async mutate(update:Parameters<AccountStorage['mutate']>[0]){
        requested();await gate;return backing.storage.mutate(update);
      }};
      let actor:AccountStorage|null=account;
      const owner=new DungeonSession(state,createDungeonStorage(()=>data),null,undefined,direct);
      owner.setMaterialAccount(()=>actor);
      assert(owner.continue(owner.inspect()));
      const pending=owner.collectMaterials();await queued;
      if(cause==='signed-in') actor=null;
      else if(cause==='provider') actor=other.storage;
      else {
        const newer=encodeDungeon({...state,revision:state.revision+1});assert(newer.ok);
        data.setItem(DUNGEON_KEYS.primary,newer.text);
      }
      const durable=new Map(data.values);
      release();
      expect(await pending).toBe(false);
      expect(backing.inspectBytes().size).toBe(0);
      expect(other.inspectBytes().size).toBe(0);
      expect(data.values).toEqual(durable);
    }
  });

  it('collects on Continue after a recovered play clock is saved first',async()=>{
    const {state,source}=staged(), data=memory(), storage=createDungeonStorage(()=>data);
    assert(storage.save(state).ok);
    // The page closed before this clock reached the save.
    expect(storage.clockCheckpoint(state.id,data.getItem(DUNGEON_KEYS.primary),undefined,5_000)).toBe(5_000);
    let tail:Promise<unknown>=Promise.resolve();
    const queued:typeof serializeBrowserDungeonWrite=task=>{tail=tail.then(()=>task());};
    const account=createIsolatedAccountStorage(), owner=new DungeonSession(state,createDungeonStorage(()=>data),null,undefined,queued);
    owner.setMaterialAccount(()=>account.storage);
    assert(owner.continue(owner.inspect()));
    expect(await owner.collectMaterials()).toBe(true); // Joins the claim Continue started.
    for(const drop of source.materials!) expect(materialQuantity(await owned(account),drop.materialId)).toBe(drop.quantity);
    const saved=decodeDungeon(data.getItem(DUNGEON_KEYS.primary)!);assert(saved.ok);
    expect(dungeonMaterialSourcesHere(saved.state)).toEqual([]);
    expect(saved.state.stats?.activeMs).toBe(5_000);
  });

  it('closes no older dungeon once ownership is lost while the account loads',async()=>{
    for(const cause of ['signed-in','provider','disposed'] as const) {
      const {state}=staged(), data=memory();assert(createDungeonStorage(()=>data).save(state).ok);
      const backing=createIsolatedAccountStorage({...emptyAccountInventory(),dungeons:[{id:'older-run',taken:{'floor:1:node:0':[1]}}]});
      let release!:()=>void, requested!:()=>void;
      const gate=new Promise<void>(resolve=>{release=resolve;}), queued=new Promise<void>(resolve=>{requested=resolve;});
      const account={...backing.storage,async load(){requested();await gate;return backing.storage.load();}};
      let actor:AccountStorage|null=account;
      const owner=new DungeonSession(state,createDungeonStorage(()=>data),null,undefined,direct);
      owner.setMaterialAccount(()=>actor);
      assert(owner.continue(owner.inspect()));
      const pending=owner.collectMaterials();await queued;
      if(cause==='signed-in') actor=null;
      else if(cause==='provider') actor=createIsolatedAccountStorage().storage;
      else owner.dispose();
      const durable=new Map(data.values), before=backing.inspectBytes();
      release();
      expect(await pending).toBe(false);
      expect(data.getItem(dungeonAccountClosedKey('older-run'))).toBeNull();
      expect(data.values).toEqual(durable);
      expect(backing.inspectBytes()).toEqual(before);
    }
  });

  it('does not enter the account mutation if the expected primary changes before the Dungeon locks run',async()=>{
    const {state}=staged(), data=memory();
    assert(createDungeonStorage(()=>data).save(state).ok);
    const tasks:(()=>void|Promise<void>)[]=[];
    const backing=createIsolatedAccountStorage(), mutate=vi.fn(backing.storage.mutate);
    const {owner}=session(state,data,{storage:{...backing.storage,mutate}},task=>{tasks.push(task);});
    const pending=owner.collectMaterials();
    const newer=encodeDungeon({...state,revision:state.revision+1});assert(newer.ok);
    data.setItem(DUNGEON_KEYS.primary,newer.text);
    const durable=new Map(data.values);
    expect(tasks).toHaveLength(1);
    await tasks[0]();
    expect(await pending).toBe(false);
    expect(mutate).not.toHaveBeenCalled();
    expect(backing.inspectBytes().size).toBe(0);
    expect(data.values).toEqual(durable);
  });
});

describe('gathering source boundaries', () => {
  it('retains a partial gathering node in exact F22 bytes after reopening both providers', async () => {
    const { state, source } = stagedNode(), [drop] = source.materials;
    const accountBytes = memory(), savedWorld = memory(), accountProvider = () =>
      ({ storage: createLocalAccountStorage(() => accountBytes, async action => action()) });
    const account = accountProvider(), nearlyFull = grantMaterials(emptyAccountInventory(), [{ materialId: drop.materialId, quantity: 98 }]);
    assert(nearlyFull.ok); assert((await account.storage.mutate(() => nearlyFull.inventory)).ok);
    const first = session(state, savedWorld, account);
    expect(await first.owner.collectMaterials()).toBe(true);
    first.owner.dispose();
    const text = savedWorld.getItem(DUNGEON_KEYS.primary)!;
    expect(JSON.parse(text).format).toBe(GATHERING_SAVE_FORMAT);
    const reloaded = decodeDungeon(text); assert(reloaded.ok);
    expect(encodeDungeon(reloaded.state)).toEqual({ ok: true, text });
    const [partial] = dungeonMaterialSourcesHere(reloaded.state);
    expect(partial).toMatchObject({ id: source.id, materials: [{ ...drop, remaining: drop.quantity - 1 }] });
    const readback = accountProvider(), resumed = session(reloaded.state, savedWorld, readback);
    expect(await resumed.owner.collectMaterials()).toBe(false);
    expect(savedWorld.getItem(DUNGEON_KEYS.primary)).toBe(text);
    expect(materialQuantity(await owned(readback), drop.materialId)).toBe(99);
    expect((await owned(readback)).dungeons).toEqual([{ id: state.id, taken: { [sourceKey(state, source)]: [1] } }]);
  });

  it('isolates a node from a regular pile on the same floor', () => {
    const { state, source: node } = stagedNode(), floor = currentFloor(state), map = floorMap(floor.descriptor);
    const occupied = new Set(floor.exploration.pois.map(poi => poiCell(poi, map.width)));
    const target = [...occupied][0], approach = neighbors(target, map.width, map.height)
      .find(cell => map.cells[cell] && !occupied.has(cell));
    assert(approach !== undefined);
    const entry = good(startDungeonBattle(atCell(state, approach), target)), battle = entry.activeBattle!;
    const withNodes = good(acceptDungeonBattle(entry, { ...battle, outcome: 'playerWin',
      units: battle.units.map(unit => unit.side === 'enemy' ? { ...unit, hp: 0 } : unit) }));
    const wonFloor = currentFloor(withNodes), pile = wonFloor.loot![0]; assert(pile.materials?.length);
    const atNode = good(readDungeon(atCell(withNodes, node.cell)));
    const claim = { lootId: node.id, before: node.materials, refused: [] };
    const pileClaim = { lootId: pile.id, before: pile.materials!, refused: [] };
    expect(node.cell).not.toBe(pile.cell);
    expect(node.id).not.toBe(pile.id);
    expect(settleDungeonMaterialPickup(atNode, [claim, pileClaim])).toEqual({ ok: false, reason: 'staleLoot' });
    const depleted = good(settleDungeonMaterialPickup(atNode, [claim]));
    expect(currentFloor(depleted).loot).toEqual(wonFloor.loot);
    const atPile = good(readDungeon(atCell(withNodes, pile.cell)));
    expect(settleDungeonMaterialPickup(atPile, [claim])).toEqual({ ok: false, reason: 'staleLoot' });
    expect(currentFloor(good(settleDungeonMaterialPickup(atPile, [pileClaim]))).nodes).toEqual(wonFloor.nodes);
  });

  it('puts materials and gear rarity in a new dungeon only when the player has somewhere to keep them', async () => {
    for (const account of [createIsolatedAccountStorage(), null]) {
      const { owner } = session(freshLocalDungeon('before-new-game', 3), memory(), account);
      expect(await owner.replace(owner.inspect(), 'new-game', 4)).toBe(true);
      expect(owner.snapshot.gathering).toBe(account ? DUNGEON_GATHERING : undefined);
      expect(owner.snapshot.shops).toBe(account ? MATERIAL_SHOP : undefined);
      expect(owner.snapshot.gearRarity).toBe(account ? DUNGEON_GEAR_RARITY : undefined);
      expect(owner.snapshot.materialLoot).toBe(account ? DUNGEON_MATERIAL_LOOT : undefined);
    }
  });

  it('does not collect through a session without an account or settle a different source, cell or phase', async () => {
    const { state, source } = stagedNode(), pile = stagedPile().source;
    const bytes = memory(), storage = createDungeonStorage(() => bytes);
    assert(storage.save(state).ok);
    const ordinary = new DungeonSession(state, storage, null, undefined, direct);
    const exact = new Map(bytes.values);
    assert(ordinary.continue(ordinary.inspect()));
    expect(await ordinary.collectMaterials()).toBe(false);
    expect(bytes.values).toEqual(exact);

    const claim = { lootId: source.id, before: source.materials, refused: [] };
    expect(settleDungeonMaterialPickup(state, [{ ...claim, lootId: pile.id }])).toEqual({ ok: false, reason: 'staleLoot' });
    expect(settleDungeonMaterialPickup(state, [claim, claim])).toEqual({ ok: false, reason: 'staleLoot' });
    const elsewhere = good(readDungeon(atCell(state, currentFloor(state).descriptor.upstairs)));
    expect(settleDungeonMaterialPickup(elsewhere, [claim])).toEqual({ ok: false, reason: 'staleLoot' });
    expect(settleDungeonMaterialPickup({ ...state, phase: 'defeat' }, [claim])).toEqual({ ok: false, reason: 'invalidLoot' });
    expect(settleDungeonMaterialPickup(state, [claim]).ok).toBe(true);
  });
});

describe('settleDungeonMaterialPickup', () => {
  it('rejects stale piles and refusals larger than what is left', () => {
    const { state: won, source: pile } = stagedPile();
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
