import { assert, expect, it } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { WORKSHOPS, starterRecipes, type StarterRecipe } from '../../src/content/recipes';
import { craftResult } from '../../src/domain/crafting';
import { currentFloor, DUNGEON_GEAR_RARITY, freshLocalDungeon, withMaterials, workshopLocation, type DungeonState } from '../../src/domain/dungeon';
import { claimMaterialPickup, encodeAccountInventory, materialQuantity, type AccountInventory } from '../../src/domain/accountInventory';
import { mergeProfileInventory } from '../../src/domain/profileInventory';
import { ACCOUNT_INVENTORY_KEYS, createLocalAccountStorage } from '../../src/persistence/accountStorage';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { atCell } from '../helpers/dungeonFixtures';

const draught='recipe:healing-draught', charm='recipe:warding-charm';
const stock:AccountInventory={materials:[{materialId:'material:arcane-dust',quantity:8},{materialId:'material:leather-scrap',quantity:16}],dungeons:[]};
function workshop(recipe:StarterRecipe, success:boolean) {
  for(let seed=0; seed<64; seed++) {
    const state={...withMaterials(freshLocalDungeon('forge',seed)),gearRarity:DUNGEON_GEAR_RARITY,workshops:WORKSHOPS} as const;
    const cell=workshopLocation(currentFloor(state));
    if(cell!==null && craftResult(seed,recipe,0).success===success) return atCell(state,cell);
  }
  throw Error('No suitable workshop');
}
async function setup(state:DungeonState, inventory=stock, now?: () => number) {
  const data=new Map<string,string>([[ACCOUNT_INVENTORY_KEYS.primary,encodeAccountInventory(inventory)!]]);
  const refused=new Set<string>();
  const disk={
    getItem:(key:string)=>data.get(key)??null,
    setItem:(key:string,value:string)=>{if(refused.has(key)) throw Error('full');data.set(key,value);},
    removeItem:(key:string)=>{data.delete(key);},
  };
  const account=createLocalAccountStorage(()=>disk,async task=>task());
  const resume=async(withAccount = true)=>{
    const storage=createDungeonStorage(()=>disk);
    const owner=new DungeonSession(state,storage,null,now,task=>{void task();});
    owner.setMaterialAccount(()=>withAccount ? account : null);
    assert(owner.continue(owner.inspect()));
    await owner.flushPlaytime();
    return owner;
  };
  assert(createDungeonStorage(()=>disk).save(state).ok);
  return {data,disk,account,refused,owner:await resume(),resume,read:async()=>{
    const loaded=await account.load();assert(loaded.ok);return loaded.inventory;
  }};
}

for(const recipe of [charm,draught] as const) it.each([true,false])('charges once for '+recipe+' success=%s',async success=>{
  const state=workshop(recipe,success);
  const {owner,read,resume,data}=await setup(state);
  const visit=owner.workshop();assert(visit);
  const result=await visit.craft(recipe);assert(result?.ok);
  expect(result.result.success).toBe(success);
  const after=await read();
  for(const {materialId,quantity} of starterRecipes[recipe].costs)
    expect(materialQuantity(after,materialId)).toBe(materialQuantity(stock,materialId)-quantity);
  expect(after.dungeons).toEqual([{id:'forge',taken:{},crafts:[recipe]}]);
  expect(JSON.parse(data.get(ACCOUNT_INVENTORY_KEYS.primary)!).format).toBe(7);
  expect(mergeProfileInventory({materials:[],dungeons:[]},after)?.dungeons).toEqual([]);
  const picked=claimMaterialPickup(after,'forge',{key:'floor:1:node:0',materials:[{materialId:'material:arcane-dust',quantity:1,remaining:1}]});
  assert(picked.ok);expect(picked.inventory.dungeons[0].crafts).toEqual([recipe]);
  const bytes=new Map(data);
  expect(await visit.craft(recipe)).toMatchObject({ok:false});
  expect((await resume()).snapshot).toEqual(owner.snapshot);
  expect(data).toEqual(bytes);
});

it('settles the paid result on Continue without another charge after an interrupted write',async()=>{
  const {owner,data,refused,read,resume}=await setup(workshop(charm,true));
  refused.add(DUNGEON_KEYS.primary);
  expect(await owner.workshop()!.craft(charm)).toEqual({ok:false,reason:'pending'});
  expect(owner.snapshot.ownership.equipment).toHaveLength(0);
  const charged=data.get(ACCOUNT_INVENTORY_KEYS.primary);
  refused.clear();
  const restored=await resume();
  expect(restored.snapshot.ownership.equipment).toEqual([{itemId:'item:warding_charm',rarity:'rare',instanceId:'forge:craft:0'}]);
  expect(await restored.recoverCraft()).toBeNull();
  expect(data.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe(charged);
  // Deliberately restore the older account without touching the dungeon.
  data.set(ACCOUNT_INVENTORY_KEYS.primary,data.get(ACCOUNT_INVENTORY_KEYS.backup)!);
  expect(await restored.workshop()!.craft(charm)).toMatchObject({ok:true});
  expect(restored.snapshot.ownership.equipment.map(row=>row.instanceId)).toEqual(['forge:craft:0','forge:craft:1']);
  expect((await read()).dungeons[0].crafts).toEqual([charm,charm]);
});

it('preserves both stores when materials, capacity or a reviewed save are missing',async()=>{
  const state=workshop(draught,false);
  const full={...state,ownership:{...state.ownership,consumables:[{itemId:'item:healing_draught' as const,quantity:8}]}};
  for(const reason of ['capacity','insufficient','changed']) {
    const {owner,data}=await setup(reason==='capacity'?full:state,reason==='insufficient'?{materials:[],dungeons:[]}:stock);
    const visit=owner.workshop();assert(visit);
    if(reason==='changed') data.set(DUNGEON_KEYS.primary,'changed');
    const before=new Map(data);
    expect(await visit.craft(draught)).toEqual({ok:false,reason});
    expect(data).toEqual(before);
  }
  expect(new DungeonSession(state,null).workshop()).toBeNull();
});

it.each(['missing', 'damaged'])('recovers a paid charm from the reviewed dungeon backup with a %s primary', async condition => {
  const {owner, data, resume} = await setup(workshop(charm, true));
  assert((await owner.workshop()!.craft(charm))?.ok);
  const paid = data.get(ACCOUNT_INVENTORY_KEYS.primary);
  const delivered = owner.snapshot;
  const backup = data.get(DUNGEON_KEYS.backup);
  if (condition === 'missing') data.delete(DUNGEON_KEYS.primary);
  else data.set(DUNGEON_KEYS.primary, 'damaged');
  const restored = await resume();
  expect(restored.snapshot).toEqual(delivered);
  expect(data.get(DUNGEON_KEYS.backup)).toBe(backup);
  if (condition === 'damaged') {
    expect(restored.hasUnsavedProgress).toBe(true);
    expect(restored.explorationStatus).toContain('Save recovery');
    expect(data.get(DUNGEON_KEYS.primary)).toBe('damaged');
    expect(await restored.remove('primary', restored.inspect())).toBe(true);
    expect(await restored.retry(restored.inspect())).toBe(true);
  }
  expect(await restored.recoverCraft()).toBeNull();
  expect((await restored.workshop()!.load())?.dungeons[0].crafts).toEqual([charm]);
  expect((await resume()).snapshot).toEqual(delivered);
  expect(data.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe(paid);
});

it('does not auto-promote a backup over a newer valid primary or debit a stale visit', async () => {
  const {owner, data} = await setup(workshop(charm, true));
  assert((await owner.workshop()!.craft(charm))?.ok);
  const saved = new Map(data);
  assert(owner.continue(owner.inspect(), 'backup'));
  await owner.flushPlaytime();
  expect((await owner.workshop()!.craft(draught))?.ok).toBe(false);
  expect(data).toEqual(saved);
});

it('keeps a mixed order history and the original item indices across reloads', async () => {
  const {owner, resume, data} = await setup(workshop(charm, true));
  for (const recipe of [charm, draught, charm] as const) assert((await owner.workshop()!.craft(recipe))?.ok);
  const before = new Map(data);
  const restored = await resume();
  expect(restored.snapshot.crafts).toEqual([charm, draught, charm]);
  expect(restored.snapshot.ownership.equipment.map(piece => piece.instanceId)).toEqual(['forge:craft:0','forge:craft:2']);
  expect(restored.snapshot).toEqual(owner.snapshot);
  expect(data).toEqual(before);
});

it('refuses a changed dungeon backup before spending materials', async () => {
  const {data, resume} = await setup(workshop(charm, true));
  data.delete(DUNGEON_KEYS.primary);
  const restored = await resume();
  const visit = restored.workshop(); assert(visit);
  data.delete(DUNGEON_KEYS.backup);
  const before = new Map(data);
  expect(await visit.craft(charm)).toEqual({ok:false,reason:'changed'});
  expect(data).toEqual(before);
});

it.each([0, 1250])('retries a failed delivery on workshop reopen after %i ms of play', async elapsed => {
  let now = 0;
  const {owner, data, refused, resume} = await setup(workshop(charm, true), stock, () => now);
  refused.add(DUNGEON_KEYS.primary);
  expect(await owner.workshop()!.craft(charm)).toEqual({ok:false,reason:'pending'});
  const charged = data.get(ACCOUNT_INVENTORY_KEYS.primary);
  refused.clear();
  owner.setPlaytimeActive(true);
  now += elapsed;
  await owner.flushPlaytime();
  expect(await owner.recoverCraft()).toMatchObject({ok:true, recovered:true, recipe:charm});
  expect(await owner.recoverCraft()).toBeNull();
  expect((await owner.workshop()!.load())?.dungeons[0].crafts).toEqual([charm]);
  expect(owner.snapshot.ownership.equipment).toEqual([{instanceId:'forge:craft:0',itemId:'item:warding_charm',rarity:'rare'}]);
  expect((await resume()).snapshot.stats?.activeMs).toBe(elapsed);
  expect(data.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe(charged);
});

it('leaves a delivered primary intact when the write acknowledgement is lost', async () => {
  const {owner, data, disk, resume} = await setup(workshop(charm, true));
  const write = disk.setItem;
  disk.setItem = (key, value) => {
    write(key, value);
    if (key === DUNGEON_KEYS.primary) throw Error('Lost reply');
  };
  expect(await owner.workshop()!.craft(charm)).toEqual({ok:false, reason:'pending'});
  disk.setItem = write;
  const delivered = new Map(data);
  expect(owner.explorationStatus).toContain('Continue the saved dungeon');
  expect((await owner.recoverCraft())?.ok).toBe(false);
  expect((await resume()).snapshot.crafts).toEqual([charm]);
  expect(data).toEqual(delivered);
});

it('keeps an interrupted order recoverable until the paid item is delivered before End Run', async () => {
  const {owner,data,refused,read,account,resume} = await setup(workshop(charm,true));
  refused.add(DUNGEON_KEYS.primary);
  expect(await owner.workshop()!.craft(charm)).toEqual({ok:false,reason:'pending'});
  refused.clear();
  const charged = new Map(data);
  owner.setMaterialAccount(() => null);
  expect(await owner.endRun()).toBe('refused');
  owner.setMaterialAccount(() => ({...account,source:'profile'}));
  expect(await owner.endRun()).toBe('refused');
  const restored = await resume(false);
  expect(await restored.endRun()).toBe('refused');
  restored.setMaterialAccount(() => account);
  expect(await restored.endRun()).toBe('refused');
  expect(data).toEqual(charged);
  expect((await restored.recoverCraft())?.ok).toBe(true);
  expect(restored.snapshot.ownership.equipment.map(piece=>piece.instanceId)).toEqual(['forge:craft:0']);
  expect(data.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe(charged.get(ACCOUNT_INVENTORY_KEYS.primary));
  expect(await restored.endRun()).toBe('ended');
  expect((await read()).dungeons[0].crafts).toEqual([charm]);
});
