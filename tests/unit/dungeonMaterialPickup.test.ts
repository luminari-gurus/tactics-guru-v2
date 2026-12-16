import { assert, describe, expect, it, vi } from 'vitest';
import { DungeonSession, materialPickupFeedback } from '../../src/app/DungeonSession';
import { victoryAutoCollectIntent } from '../../src/domain/dungeonAutoCollect';
import { acceptDungeonBattle, currentFloor, DUNGEON_MATERIAL_LOOT, DUNGEON_VICTORY_RECOVERY, readDungeon, settleDungeonMaterialPickup, stepDungeon, freshLocalDungeon,
  startDungeonBattle, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { claimMaterialPickup, emptyAccountInventory, grantMaterials, materialQuantity, PICKUP_RECEIPT_LIMIT } from '../../src/domain/accountInventory';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';
import { ACCOUNT_INVENTORY_KEYS, createIsolatedAccountStorage, createLocalAccountStorage, type AccountStorage } from '../../src/persistence/accountStorage';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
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
async function owned(account: {storage:AccountStorage}) {
  const loaded = await account.storage.load(); assert(loaded.ok); return loaded.inventory;
}
const direct:typeof serializeBrowserDungeonWrite = task => { void task(); };
function session(won: DungeonState, data = memory(), account: {storage:AccountStorage} | null = createIsolatedAccountStorage(),
  serialize:typeof serializeBrowserDungeonWrite=direct) {
  const storage = createDungeonStorage(() => data);
  if (data.getItem(DUNGEON_KEYS.primary) === null) assert(storage.save(won).ok);
  const owner = new DungeonSession(won,storage,null,undefined,serialize);
  owner.admitMaterialPickupTestOnly(account ? () => account.storage : null);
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
    // Spend some, then claim again from the same cell: the pile has fewer units, so the key is new.
    assert((await reloadedAccount.storage.mutate(inv => ({ ...inv, materials: inv.materials.map(s => s.materialId === target.materialId ? { ...s, quantity: 50 } : s) }))).ok);
    expect(await resumed.collectMaterials()).toBe(true);
    expect(materialQuantity(await owned(reloadedAccount), target.materialId)).toBe(50 + target.quantity);
    expect(savedPile(data, pile.id).materials!.every(m => m.remaining === 0)).toBe(true);
  });

  it.each(['backup','primary'] as const)('replays one receipt after a failed %s write and both providers reload', async failedSlot => {
    const {won,pile}=victory(), stepped=good(stepDungeon(won,{id:won.id,depth:won.depth,revision:won.revision,destination:pile.cell}));
    const world=memory(), bytes=memory();
    assert(createDungeonStorage(()=>world).save(stepped).ok);
    const priorPrimary=world.getItem(DUNGEON_KEYS.primary);
    let fail=false;
    const attempts:string[]=[];
    const access={...world,setItem(key:string,text:string){
      attempts.push(key);
      if(fail && key===DUNGEON_KEYS[failedSlot]) throw Error('test write failed');
      world.setItem(key,text);
    }};
    const firstAccount={storage:createLocalAccountStorage(()=>bytes,async action=>action())};
    fail=true;
    const first=session(stepped,access,firstAccount);
    expect(await first.owner.collectMaterials()).toBe(false);
    const committed=await owned(firstAccount);
    expect(committed.pickups).toHaveLength(1);
    expect(world.getItem(DUNGEON_KEYS.primary)).toBe(priorPrimary);
    expect(attempts).toEqual(failedSlot==='backup'?[DUNGEON_KEYS.backup]:[DUNGEON_KEYS.backup,DUNGEON_KEYS.primary]);
    first.owner.dispose();
    fail=false;
    const reloadedAccount={storage:createLocalAccountStorage(()=>bytes,async action=>action())};
    const reloaded=session(stepped,access,reloadedAccount);
    const beforeAccount=new Map(bytes.values);
    expect(await reloaded.owner.collectMaterials()).toBe(true);
    expect(await owned(reloadedAccount)).toEqual(committed);
    expect(bytes.values).toEqual(beforeAccount);
    expect(savedPile(world,pile.id).materials!.every(drop=>drop.remaining===0)).toBe(true);
    expect(await reloaded.owner.collectMaterials()).toBe(false);
  });

  it('leaves materials on the ground when no account storage is available', async () => {
    for (const account of [null, undefined]) {
      const { won, intent, pile } = victory(), { owner, data } = session(won, memory(), account ?? null);
      if (account === undefined) owner.admitMaterialPickupTestOnly(() => null);
      expect(await owner.autoCollect(intent, () => true)).toBe(true);
      expect(await owner.collectMaterials()).toBe(false);
      expect(savedPile(data, pile.id).materials).toEqual(pile.materials);
      expect(owner.lootStatus).toContain('Crafting materials stay on the ground');
    }
  });

  it('testing sessions without dungeon storage never touch account storage', async () => {
    const { won, intent, pile } = victory(), account = createIsolatedAccountStorage();
    const owner = new DungeonSession(won, null);
    owner.admitMaterialPickupTestOnly(() => account.storage);
    expect(await owner.autoCollect(intent, () => true)).toBe(true);
    await owner.collectMaterials();
    expect(account.inspectBytes().size).toBe(0);
    expect(currentFloor(owner.snapshot).loot![0].materials).toEqual(pile.materials);
  });
});

describe('durable material admission',()=>{
  function staged(){
    const {won,pile}=victory();
    return {pile,state:good(stepDungeon(won,{id:won.id,depth:won.depth,revision:won.revision,destination:pile.cell}))};
  }

  it('never defaults a new ordinary run to the material format',()=>{
    const ordinary=encodeDungeon(freshLocalDungeon('ordinary-no-materials',73));assert(ordinary.ok);
    expect(JSON.parse(ordinary.text).format).toBe(20);
  });

  it('keeps exact slot bytes and inventory unchanged for no-fit and receipt capacity',async()=>{
    for (const capacity of [false,true]) {
      const {state,pile}=staged(), data=memory();
      assert(createDungeonStorage(()=>data).save(state).ok);
      let inventory=emptyAccountInventory();
      if(capacity) {
        for(let i=0;i<PICKUP_RECEIPT_LIMIT;i++) {
          const result=claimMaterialPickup(inventory,'fixture:'+i,[{materialId:pile.materials![0].materialId,quantity:1}]);assert(result.ok);
          inventory=result.inventory;
        }
      } else {
        const full=grantMaterials(inventory,pile.materials!.map(({materialId})=>({materialId,quantity:99})));assert(full.ok);
        inventory=full.inventory;
      }
      const account=createIsolatedAccountStorage(inventory), accountBefore=account.inspectBytes(), before=new Map(data.values);
      const {owner}=session(state,data,account);
      expect(await owner.collectMaterials()).toBe(false);
      expect(owner.lootStatus).toContain(capacity?'receipt limit':'stack full');
      expect(account.inspectBytes()).toEqual(accountBefore);
      expect(data.values).toEqual(before);
    }
  });

  it('keeps both Dungeon locks while awaiting the account and refuses either held lock',async()=>{
    for(const denied of [DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary,null]){
      const {state}=staged(), data=memory();assert(createDungeonStorage(()=>data).save(state).ok);
      const first=new Map(data.values), active=new Set<string>();
      const backing=createIsolatedAccountStorage();
      const account={storage:{...backing.storage,async mutate(update:Parameters<AccountStorage['mutate']>[0]){
        await Promise.resolve();
        expect(active).toEqual(new Set([DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]));
        return backing.storage.mutate(update);
      }}};
      vi.stubGlobal('navigator',{locks:{request:async(name:string,_options:unknown,run:(lock:object|null)=>unknown)=>{
        if(name===denied) return run(null);
        active.add(name);try{return await run({});}finally{active.delete(name);}
      }}});
      try {
        const {owner}=session(state,data,account,serializeBrowserDungeonWrite);
        expect(await owner.collectMaterials()).toBe(denied===null);
        if(denied) {expect(data.values).toEqual(first);expect(backing.inspectBytes().size).toBe(0);}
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
      owner.admitMaterialPickupTestOnly(()=>actor);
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
