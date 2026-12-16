import { assert, describe, expect, it, vi } from 'vitest';
import type { MaterialId } from '../../src/content/craftingMaterials';
import type { ItemId } from '../../src/content/itemTypes';
import { claimMaterialPickup, depositKeptGear, emptyAccountInventory, encodeAccountInventory, grantMaterials, materialQuantity, spendMaterials, type AccountInventory } from '../../src/domain/accountInventory';
import { hashJson } from '../../src/domain/contentIdentity';
import { resolveAppEntry } from '../../src/app/routes';
import { ACCOUNT_INVENTORY_KEYS, accountStorageForEntry, createIsolatedAccountStorage, createLocalAccountStorage,
  type AccountLock, type AccountStorage } from '../../src/persistence/accountStorage';

const ore = 'material:quarry-iron-ore' as MaterialId, dust = 'material:arcane-dust' as MaterialId;
const direct: AccountLock = async action => action();
function memory() {
  const data = new Map<string, string>(), writes: string[] = [], reads: string[] = [];
  return { data, writes, reads, getItem: (key: string) => { reads.push(key); return data.get(key) ?? null; },
    setItem(key: string, text: string) { writes.push(key); data.set(key, text); }, removeItem(key: string) { data.delete(key); } };
}
const grant = (quantity: number, id = ore) => (inventory: AccountInventory) => {
  const r = grantMaterials(inventory, [{ materialId: id, quantity }]); if (!r.ok) throw new Error(r.reason); return r.inventory;
};

describe('local account storage', () => {
  it('loads a missing save as empty without writing, then persists grants with a last-known-good backup', async () => {
    const m = memory(), store = createLocalAccountStorage(() => m, direct);
    expect(store.source).toBe('local');
    expect(await store.load()).toEqual({ ok: true, inventory: emptyAccountInventory(), from: 'empty' });
    expect(await store.mutate(inventory => inventory)).toEqual({ ok: true });
    expect(m.writes).toEqual([]);
    expect(await store.mutate(grant(5))).toEqual({ ok: true });
    expect(m.data.get(ACCOUNT_INVENTORY_KEYS.backup)).toBe(encodeAccountInventory(emptyAccountInventory()));
    const first = m.data.get(ACCOUNT_INVENTORY_KEYS.primary);
    expect(await store.mutate(grant(3, dust))).toEqual({ ok: true });
    expect(m.data.get(ACCOUNT_INVENTORY_KEYS.backup)).toBe(first);
    const loaded = await store.load(); assert(loaded.ok);
    expect(loaded.from).toBe('primary');
    expect([materialQuantity(loaded.inventory, ore), materialQuantity(loaded.inventory, dust)]).toEqual([5, 3]);
    // A fresh instance (new page load) sees the same account.
    const again = await createLocalAccountStorage(() => m, direct).load(); assert(again.ok);
    expect(again.inventory).toEqual(loaded.inventory);
  });

  it('rejects updates that would overflow or overspend, leaving bytes unchanged', async () => {
    const m = memory(), store = createLocalAccountStorage(() => m, direct);
    await store.mutate(grant(2));
    const before = new Map(m.data);
    expect(await store.mutate(inventory => ({ pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: materialQuantity(inventory, ore) + 98 }] })))
      .toEqual({ ok: false, reason: 'invalid' });
    expect(await store.mutate(inventory => { const r = spendMaterials(inventory, [{ materialId: ore, quantity: 3 }]); if (!r.ok) throw Error(r.reason); return r.inventory; }))
      .toEqual({ ok: false, reason: 'invalid' });
    expect(m.data).toEqual(before);
  });

  it('fails closed on corrupt, foreign or future-format bytes and never rewrites them or other saves', async () => {
    const body = { kind: 'tactics-guru/account-inventory', format: 4, inventory: emptyAccountInventory() };
    for (const bad of ['broken', JSON.stringify({ ...body, digest: hashJson(body) }), 'x'.repeat(40_000)]) {
      const m = memory();
      m.data.set(ACCOUNT_INVENTORY_KEYS.primary, bad); m.data.set('tactics-guru:phaser:dungeon:primary:v1', 'keep');
      const store = createLocalAccountStorage(() => m, direct);
      expect(await store.load()).toEqual({ ok: false, reason: 'recoveryRequired' });
      expect(await store.mutate(grant(1))).toEqual({ ok: false, reason: 'recoveryRequired' });
      expect(m.writes).toEqual([]);
      expect(m.data.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe(bad);
      expect(m.data.get('tactics-guru:phaser:dungeon:primary:v1')).toBe('keep');
    }
  });

  it('reads a valid backup without repairing primary, and only ever writes its own two keys', async () => {
    const m = memory(), good = encodeAccountInventory(grant(4)(emptyAccountInventory()))!;
    m.data.set(ACCOUNT_INVENTORY_KEYS.backup, good); m.data.set('tactics-guru:records:primary:v1', 'records');
    const store = createLocalAccountStorage(() => m, direct);
    expect(await store.load()).toMatchObject({ ok: true, from: 'backup' });
    expect(m.writes).toEqual([]);
    await store.mutate(grant(1));
    expect(new Set(m.writes)).toEqual(new Set([ACCOUNT_INVENTORY_KEYS.primary,ACCOUNT_INVENTORY_KEYS.backup]));
    expect(m.data.get('tactics-guru:records:primary:v1')).toBe('records');
  });

  it('reports unavailable storage and locks without throwing or writing', async () => {
    for (const provider of [() => null, () => { throw Error('SecurityError'); }]) {
      const store = createLocalAccountStorage(provider, direct);
      expect(await store.load()).toEqual({ ok: false, reason: 'unavailable' });
      expect(await store.mutate(grant(1))).toEqual({ ok: false, reason: 'unavailable' });
    }
    const m = memory();
    vi.stubGlobal('navigator', {});
    try { expect(await createLocalAccountStorage(() => m).mutate(grant(1))).toEqual({ ok: false, reason: 'unavailable' }); }
    finally { vi.unstubAllGlobals(); }
    expect(await createLocalAccountStorage(() => m, () => Promise.reject(Error('lock'))).load()).toEqual({ ok: false, reason: 'unavailable' });
    expect(m.writes).toEqual([]);
  });

  it('fails closed when either previously missing slot becomes unreadable on the pre-write recheck', async () => {
    for (const [from, target] of Object.entries({primary:ACCOUNT_INVENTORY_KEYS.primary,backup:ACCOUNT_INVENTORY_KEYS.backup})) {
      const m = memory(), concurrent = grant(8)(emptyAccountInventory()), good = encodeAccountInventory(concurrent)!;
      let reads = 0;
      const access = { ...m, getItem(key: string) {
        if (key === target && ++reads === 2) {
          m.data.set(target, good);
          throw Error('Transient read failure');
        }
        return m.getItem(key);
      } };
      const store = createLocalAccountStorage(() => access, direct);
      expect(await store.mutate(grant(2))).toEqual({ ok: false, reason: 'unavailable' });
      expect(m.writes).toEqual([]);
      expect(m.data).toEqual(new Map([[target, good]]));
      expect(await store.load()).toEqual({ ok: true, inventory: concurrent, from });
    }
  });

  it('also refuses a readable change between the initial inspection and the recheck', async () => {
    const m = memory(), good = encodeAccountInventory(grant(8)(emptyAccountInventory()))!;
    let reads = 0;
    const access = { ...m, getItem(key: string) {
      if (key === ACCOUNT_INVENTORY_KEYS.primary && ++reads === 2) m.data.set(key, good);
      return m.getItem(key);
    } };
    const store = createLocalAccountStorage(() => access, direct);
    expect(await store.mutate(grant(2))).toEqual({ ok: false, reason: 'changed' });
    expect(m.writes).toEqual([]);
    expect(m.data.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe(good);
  });

  it('keeps the previous empty inventory when the first primary write fails, so a reconciled retry grants only once', async () => {
    const m = memory();
    let failPrimary = true;
    const access = { ...m, setItem(key: string, text: string) {
      if (key === ACCOUNT_INVENTORY_KEYS.primary && failPrimary) throw Error('QuotaExceededError');
      m.setItem(key, text);
    } };
    const store = createLocalAccountStorage(() => access, direct);
    expect(await store.mutate(grant(5))).toEqual({ ok: false, reason: 'uncertain' });
    expect(m.data.has(ACCOUNT_INVENTORY_KEYS.primary)).toBe(false);
    expect(m.data.get(ACCOUNT_INVENTORY_KEYS.backup)).toBe(encodeAccountInventory(emptyAccountInventory()));
    expect(await store.load()).toEqual({ ok: true, inventory: emptyAccountInventory(), from: 'backup' });
    failPrimary = false;
    expect(await store.mutate(grant(5))).toEqual({ ok: true });
    expect(await store.load()).toEqual({ ok: true, inventory: grant(5)(emptyAccountInventory()), from: 'primary' });
  });

  const pickup = (inventory:AccountInventory) => {
    const result=claimMaterialPickup(inventory,'contact:1',[{materialId:ore,quantity:2}]);
    if(!result.ok) throw Error(result.reason);
    return result.inventory;
  };

  it('fences the first v1→v2 grant before writing the pre-grant backup and never falls back if primary is lost',async()=>{
    const {primary,backup,receiptFence}=ACCOUNT_INVENTORY_KEYS;
    const m=memory(), store=createLocalAccountStorage(()=>m,direct);
    const v1=encodeAccountInventory(grant(4)(emptyAccountInventory()))!;
    m.data.set(primary,v1);
    expect(await store.mutate(pickup)).toEqual({ok:true});
    expect(m.writes).toEqual([receiptFence,backup,primary]);
    expect(m.data.get(backup)).toBe(v1);
    const committed=m.data.get(primary)!;
    expect(JSON.parse(committed).format).toBe(2);
    expect(await store.mutate(pickup)).toEqual({ok:true});
    expect(m.writes).toHaveLength(3);
    expect(await store.mutate(inventory=>({...inventory,pickups:[]}))).toEqual({ok:false,reason:'invalid'});
    for(const replacement of [null,v1]){
      if(replacement===null) m.data.delete(primary); else m.data.set(primary,replacement);
      const before=new Map(m.data);
      const reload=createLocalAccountStorage(()=>m,direct);
      expect(await reload.load()).toEqual({ok:false,reason:'recoveryRequired'});
      expect(await reload.mutate(pickup)).toEqual({ok:false,reason:'recoveryRequired'});
      expect(m.data).toEqual(before);
    }
    m.data.delete(primary);m.data.delete(backup);
    expect(await createLocalAccountStorage(()=>m,direct).load()).toEqual({ok:false,reason:'recoveryRequired'});
    expect(m.writes).toHaveLength(3);
  });

  it('uses neither a backup nor an empty account after an interrupted first receipt write',async()=>{
    const {primary,backup,receiptFence}=ACCOUNT_INVENTORY_KEYS;
    for(const failed of [receiptFence,primary]){
      const m=memory();
      const access={...m,setItem(key:string,value:string){
        if(key===failed) throw Error('write Failed');
        m.setItem(key,value);
      }};
      const store=createLocalAccountStorage(()=>access,direct);
      expect(await store.mutate(pickup)).toEqual({ok:false,reason:'uncertain'});
      expect(m.data.has(primary)).toBe(false);
      if(failed===receiptFence) {
        expect(m.writes).toEqual([]);
        expect(await store.load()).toMatchObject({ok:true,from:'empty'});
      } else {
        expect(m.writes).toEqual([receiptFence,backup]);
        expect(await store.load()).toEqual({ok:false,reason:'recoveryRequired'});
      }
    }
  });

  it('does not recover a receipt-capable backup or ignore an unreadable fence',async()=>{
    const {primary,backup,receiptFence}=ACCOUNT_INVENTORY_KEYS;
    const m=memory(), store=createLocalAccountStorage(()=>m,direct);
    const v2=encodeAccountInventory(pickup(emptyAccountInventory()))!;
    m.data.set(backup,v2);
    expect(await store.load()).toEqual({ok:false,reason:'recoveryRequired'});
    m.data.set(primary,v2);
    expect(await store.load()).toEqual({ok:false,reason:'recoveryRequired'});
    m.data.set(receiptFence,'unknown');
    expect(await store.load()).toEqual({ok:false,reason:'recoveryRequired'});
    const denied=createLocalAccountStorage(()=>({...m,getItem(key:string){
      if(key===receiptFence) throw Error('read failed');
      return m.getItem(key);
    }}),direct);
    expect(await denied.load()).toEqual({ok:false,reason:'unavailable'});
    expect(m.writes).toEqual([]);
  });

  it('admits an exact receipt prefix but never rotates newer or conflicting backup evidence away',async()=>{
    const {primary,backup}=ACCOUNT_INVENTORY_KEYS;
    const m=memory(), store=createLocalAccountStorage(()=>m,direct);
    expect(await store.mutate(pickup)).toEqual({ok:true});
    const first=m.data.get(primary)!;
    expect(await store.mutate(inventory=>{
      const next=claimMaterialPickup(inventory,'contact:2',[{materialId:ore,quantity:3}]);assert(next.ok);
      return next.inventory;
    })).toEqual({ok:true});
    const second=m.data.get(primary)!;
    expect(m.data.get(backup)).toBe(first);
    expect(await store.load()).toMatchObject({ok:true,from:'primary'});
    const writes=m.writes.length;
    expect(await store.mutate(inventory=>inventory)).toEqual({ok:true});
    expect(m.writes).toHaveLength(writes);

    const one=pickup(emptyAccountInventory());
    for(const [current,previous] of [[first,second],
      [second,encodeAccountInventory({...one,pickups:[{key:'foreign:1',accepted:one.pickups[0].accepted}]})!],
      [second,encodeAccountInventory({...one,pickups:[{...one.pickups[0],accepted:[{materialId:ore,quantity:1}]}]})!]]){
      m.data.set(primary,current);m.data.set(backup,previous);
      const before=new Map(m.data);
      expect(await store.load()).toEqual({ok:false,reason:'recoveryRequired'});
      expect(await store.mutate(grant(1))).toEqual({ok:false,reason:'recoveryRequired'});
      expect(m.data).toEqual(before);
      expect(m.writes).toHaveLength(writes);
    }
  });

  it('resolves one provider handle inside each lock and never mixes slot reads or writes',async()=>{
    const {primary,receiptFence}=ACCOUNT_INVENTORY_KEYS;
    const first=memory(), second=memory();
    second.data.set(primary,encodeAccountInventory(grant(13)(emptyAccountInventory()))!);
    const untouched=new Map(second.data);
    let calls=0, held=false;
    const lock:AccountLock=async action=>{held=true;try{return action();}finally{held=false;}};
    const store=createLocalAccountStorage(()=>{
      expect(held).toBe(true);
      return calls++%2===0?first:second;
    },lock);
    expect(await store.mutate(pickup)).toEqual({ok:true});
    expect(calls).toBe(1);
    expect(first.data.has(receiptFence)).toBe(true);
    expect(second.reads).toEqual([]);
    expect(second.data).toEqual(untouched);
    const loaded=await store.load();assert(loaded.ok);
    expect(calls).toBe(2);
    expect(materialQuantity(loaded.inventory,ore)).toBe(13);
    expect(loaded.inventory.pickups).toEqual([]);
    expect(second.writes).toEqual([]);
  });

  it('remains uncertain if a successful primary write cannot be confirmed; reload reveals the committed inventory', async () => {
    const m = memory();
    let failConfirmation = false;
    const access = { ...m, getItem(key: string) {
      if (key === ACCOUNT_INVENTORY_KEYS.primary && failConfirmation) {
        failConfirmation = false;
        throw Error('Confirmation failed');
      }
      return m.getItem(key);
    }, setItem(key: string, text: string) {
      m.setItem(key, text);
      if (key === ACCOUNT_INVENTORY_KEYS.primary) failConfirmation = true;
    } };
    const store = createLocalAccountStorage(() => access, direct);
    expect(await store.mutate(grant(5))).toEqual({ ok: false, reason: 'uncertain' });
    expect(m.data.get(ACCOUNT_INVENTORY_KEYS.backup)).toBe(encodeAccountInventory(emptyAccountInventory()));
    expect(await store.load()).toEqual({ ok: true, inventory: grant(5)(emptyAccountInventory()), from: 'primary' });
  });
});

describe('isolated account storage', () => {
  it('seeds and mutates an in-memory map only, never browser localStorage', async () => {
    const browser = memory();
    vi.stubGlobal('localStorage', browser); vi.stubGlobal('window', { localStorage: browser });
    try {
      const { storage, inspectBytes } = createIsolatedAccountStorage(grant(9)(emptyAccountInventory()));
      expect(storage.source).toBe('isolated');
      const seeded = await storage.load(); assert(seeded.ok);
      expect(materialQuantity(seeded.inventory, ore)).toBe(9);
      await Promise.all([storage.mutate(grant(1)), storage.mutate(grant(1))]);
      const after = await storage.load(); assert(after.ok);
      expect(materialQuantity(after.inventory, ore)).toBe(11);
      expect([...inspectBytes().keys()].sort()).toEqual([ACCOUNT_INVENTORY_KEYS.primary,ACCOUNT_INVENTORY_KEYS.backup].sort());
      expect(createIsolatedAccountStorage().inspectBytes().size).toBe(0);
    } finally { vi.unstubAllGlobals(); }
    expect(browser.reads).toEqual([]); expect(browser.writes).toEqual([]);
  });

  it('rejects an invalid seed', () => {
    expect(() => createIsolatedAccountStorage({ pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 100 }] })).toThrow(RangeError);
  });
});

describe('provider selection', () => {
  const spies = () => {
    const local = vi.fn((): AccountStorage => createIsolatedAccountStorage().storage);
    const profile = vi.fn((): AccountStorage => {
      const backing = createIsolatedAccountStorage().storage;
      return { ...backing, source: 'profile', load: async () => {
        const loaded = await backing.load();
        return loaded.ok ? { ...loaded, from: 'profile' } : loaded;
      } };
    });
    return { local, profile };
  };

  it('testing routes and other non-persistent entries never construct either provider', () => {
    const entries = [resolveAppEntry('/map'), resolveAppEntry('/battle'), resolveAppEntry('/run'), resolveAppEntry('/dungeon'),
      resolveAppEntry('/', '?scene=battle'), resolveAppEntry('/', '?game=run&entry=new'), resolveAppEntry('/')];
    for (const entry of entries) {
      expect(entry.persistent).toBe(false);
      for (const signedIn of [false, true]) {
        const f = spies();
        expect(accountStorageForEntry(entry, { signedIn }, f)).toBeNull();
        expect(f.local).not.toHaveBeenCalled(); expect(f.profile).not.toHaveBeenCalled();
      }
    }
  });

  it('signed-out persistent sessions use local storage; signed-in never fall back to it', async () => {
    const entry = resolveAppEntry('/', '?game=dungeon'); expect(entry.persistent).toBe(true);
    let f = spies();
    expect(accountStorageForEntry(entry, { signedIn: false }, f)?.source).toBe('isolated');
    expect(f.local).toHaveBeenCalledOnce(); expect(f.profile).not.toHaveBeenCalled();
    f = spies();
    const profile = accountStorageForEntry(entry, { signedIn: true }, f);
    assert(profile);
    expect(profile.source).toBe('profile');
    expect(await profile.load()).toEqual({ ok: true, inventory: emptyAccountInventory(), from: 'profile' });
    expect(f.profile).toHaveBeenCalledOnce(); expect(f.local).not.toHaveBeenCalled();
    f = spies();
    expect(accountStorageForEntry(entry, { signedIn: true }, { local: f.local })).toBeNull();
    expect(f.local).not.toHaveBeenCalled();
  });
});

describe('kept gear stash storage (#892)', () => {
  const stash = (inventory: AccountInventory) => {
    const r = depositKeptGear(inventory, 'run-a', [{ itemId: 'item:warding_charm' as ItemId, rarity: 'rare' }]);
    if (!r.ok) throw new Error(r.reason); return r.inventory;
  };
  it('fences the first stash write, so a lost primary fails closed instead of reviving the older backup', async () => {
    const m = memory(), store = createLocalAccountStorage(() => m, direct);
    expect(await store.mutate(grant(2))).toEqual({ ok: true });
    m.writes.length = 0;
    expect(await store.mutate(stash)).toEqual({ ok: true });
    const { primary, backup, receiptFence } = ACCOUNT_INVENTORY_KEYS;
    expect(m.writes).toEqual([receiptFence, backup, primary]);
    expect(JSON.parse(m.data.get(primary)!).format).toBe(3);
    expect(JSON.parse(m.data.get(backup)!).format).toBe(1);
    m.data.delete(primary);
    expect(await store.load()).toEqual({ ok: false, reason: 'recoveryRequired' });
    expect(await store.mutate(grant(1))).toEqual({ ok: false, reason: 'recoveryRequired' });
  });

  it('never lets a mutation reissue stash ids', async () => {
    const m = memory(), store = createLocalAccountStorage(() => m, direct);
    expect(await store.mutate(stash)).toEqual({ ok: true });
    expect(await store.mutate(inventory => ({ ...inventory, stash: [], deposits: [], nextStashId: 1 }))).toEqual({ ok: false, reason: 'invalid' });
    expect(await store.mutate(inventory => ({ ...inventory, stash: [] }))).toEqual({ ok: true });
  });

  it('seeds isolated storage with stash state and its fence', async () => {
    const { storage, inspectBytes } = createIsolatedAccountStorage(stash(emptyAccountInventory()));
    expect(inspectBytes().get(ACCOUNT_INVENTORY_KEYS.receiptFence)).toBeDefined();
    expect(await storage.load()).toMatchObject({ ok: true, inventory: { nextStashId: 2 } });
  });
});
