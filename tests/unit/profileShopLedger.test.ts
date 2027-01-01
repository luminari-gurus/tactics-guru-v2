import { rankedShopVisit, reconcileShopFinish } from '../../src/persistence/rankedShopClient';
import { expect, it, assert, vi } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { RankedDungeonCapture, rankedOwnerPrefix } from '../../src/persistence/rankedDungeonCapture';
import { once } from 'node:events';
import { createLeaderboardApi } from '../../src/server/leaderboard/api';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { transaction } from '../../src/server/leaderboard/migrations';
import { createProfileShopStore, installProfileShopLedger, pinShopOpening, profileShopLedger } from '../../src/server/leaderboard/profileShopLedger';
import { encodeAccountInventory, type AccountInventory } from '../../src/domain/accountInventory';
import { ProfileInventories, storedInventory } from '../../src/server/leaderboard/profileInventories';
import { rankedDungeonV4, rankedDungeonV5, rankedDungeonV6 } from '../../src/domain/rankedDungeonVersions';
import { dungeonBoundary, dungeonItem, freshRankedDungeon, stepDungeon } from '../../src/domain/dungeon';
import { planRankedPickup, type RankedTrade } from '../../src/domain/rankedShop';
import { freezeRankedFinish, rankedShopRequest, type CapturedInput } from '../../src/persistence/rankedFinishOutbox';
import { verifyRankedDungeonReplay, verifyRankedShopRequest } from '../../src/domain/rankedDungeonReplay';

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const session = { issuer: 'https://issuer.invalid/auth/v1', subject: 'one', sessionId: 'fictional', expiresAt: 1000 };
const sale: RankedTrade = { type: 'trade', quote: { side: 'sell', materialId: 'material:arcane-dust', revision: 11, owned: 2 } };
const walk = { type: 'walk', destination: 62 } as const;
const now = () => 25;
const borrowed = {instanceId:'z-prior:reward:1',itemId:'item:aiming_charm',rarity:'epic'} as const;

function setup(path: string, ruleset: typeof rankedDungeonV4 | typeof rankedDungeonV5 | typeof rankedDungeonV6 = rankedDungeonV4, seed = 7, gear: AccountInventory['gear'] = [borrowed]) {
  const store = new LeaderboardStore(path);
  const owner = store.ensurePlayer(session.issuer, session.subject)!;
  store.ensurePlayer(session.issuer, 'other');
  store.publishRuleset({ ...ruleset, opensAt: 1, closesAt: 20, finishBy: 30 });
  store.close();
  const db = new DatabaseSync(path);
  try {
    installProfileShopLedger(db);
    const envelope = encodeAccountInventory({ dungeons: [], wallet: { silver: 8, revision: 11 },
      ...(ruleset === rankedDungeonV6 && {gear}),
      materials: [{ materialId: 'material:arcane-dust', quantity: 2 },
        ...(ruleset===rankedDungeonV6 ? [{ materialId: 'material:leather-scrap' as const, quantity: 4 }] : [])] });
    db.prepare('INSERT INTO profile_inventories VALUES (?, ?)').run(owner, envelope);
    transaction(db, () => {
      db.prepare("INSERT INTO ranked_attempts VALUES (?, ?, 'fixture', ?, ?, 'open', 10, 'Iris')").run(runId, owner, ruleset.id, seed);
      pinShopOpening(db, runId);
    });
  } finally { db.close(); }
}

it('recovers the accepted prefix after a lost response and SQLite restart and rejects divergent histories', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'shop-recovery-'));
  const path = join(directory, 'board.sqlite');
  let db: DatabaseSync | undefined;
  try {
    setup(path);
    db = new DatabaseSync(path);
    const first = profileShopLedger(db, session, runId, now);
    const issued = first.recover()!.admission;
    const text = rankedShopRequest(issued, [walk], sale)!;
    expect(profileShopLedger(db, { ...session, subject: 'other' }, runId, now).recover()).toBeNull();
    expect(profileShopLedger(db, session, runId, () => 30).recover()).toBeNull();
    // Abort after the debit. Both profile and receipt must roll back.
    db.exec("CREATE TRIGGER fail_receipt BEFORE UPDATE ON ranked_shop_journals BEGIN SELECT RAISE(ABORT, 'interrupt'); END");
    expect((await first.exchange(text)).ok).toBe(false);
    expect(first.recover()).toMatchObject({ commands: [], balance: { wallet: { silver: 8, revision: 11 } } });
    db.exec('DROP TRIGGER fail_receipt');
    await first.exchange(text); // response discarded
    db.close();
    db = new DatabaseSync(path);
    const resumed = profileShopLedger(db, session, runId, now);
    const receipt = resumed.recover()!;
    expect(receipt.balance.wallet).toEqual({ silver: 12, revision: 12 });
    expect((await resumed.exchange(text)).ok).toBe(false);
    const accepted = receipt.commands;
    expect(accepted).toEqual([walk, sale]);
    const buy: RankedTrade = { type: 'trade', quote: { ...sale.quote, side: 'buy', revision: 12, owned: 1 } };
    expect((await resumed.exchange(rankedShopRequest(issued, [walk], buy)!)).ok).toBe(false);
    expect((await resumed.exchange(rankedShopRequest(issued, accepted, buy)!)).ok).toBe(true);
    const tail: CapturedInput[] = [
      ...[63,64,65,85,105,125,145,165,164,163].map(destination => ({ type: 'walk' as const, destination })),
      ...[3,2,1,3,2,1,3,2,1,1].map(unitId => ({ type: 'combat' as const, decision: { type: 'endTurn' as const, unitId } })),
    ];
    const truncated = freezeRankedFinish(issued, [...accepted, ...tail]);
    assert(truncated.status === 'pending' && truncated.replay);
    expect(resumed.acceptsFinish(truncated.replay)).toBe(false);
    const finish = freezeRankedFinish(issued, [...resumed.recover()!.commands, ...tail]);
    assert(finish.status === 'pending' && finish.replay);
    expect(resumed.acceptsFinish(finish.replay)).toBe(true);
    // The browser owns gameplay input. Only the server supplies committed trades.
    const local = freezeRankedFinish(issued, [walk, ...tail]);
    assert(local.status === 'pending' && local.replay);
    expect(reconcileShopFinish(issued, local.replay, resumed.recover())).toMatchObject({ status: 'pending', replay: finish.replay });
    const fork = freezeRankedFinish(issued, [{ ...walk, destination: 43 }, ...tail]);
    assert(fork.status === 'pending' && fork.replay);
    expect(reconcileShopFinish(issued, fork.replay, resumed.recover())).toBeNull();
    expect(reconcileShopFinish(issued, local.replay, { ...resumed.recover(), admission: { ...issued, playerId: 'other' } })).toBeNull();
    const result = verifyRankedDungeonReplay(finish.replay, issued, issued.playerId);
    assert(result.ok);
    expect(result.shopBalance).toEqual(resumed.recover()!.balance);
    expect(result.shopBalance?.wallet).toEqual({ silver: 4, revision: 13 });
    db.prepare('INSERT INTO revoked_provider_sessions VALUES (?, ?)').run(session.issuer, session.sessionId);
    expect(resumed.recover()).toBeNull();
    const admin = new LeaderboardStore(path);
    try { admin.deletePlayer(issued.playerId); } finally { admin.close(); }
    expect(db.prepare('SELECT * FROM profile_inventories').all()).toHaveLength(0);
    expect(db.prepare('SELECT * FROM ranked_shop_journals').all()).toHaveLength(0);
  } finally {
    if (db?.isOpen) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('credits a pickup once when its reply is lost, and never through a finish', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'shop-pickup-')), path = join(directory, 'board.sqlite');
  let db: DatabaseSync | undefined;
  try {
    setup(path, rankedDungeonV5, 57);
    db = new DatabaseSync(path);
    const shop = profileShopLedger(db, session, runId, now), { admission: issued, balance } = shop.recover()!, { playerId } = issued;
    const onto = { type: 'walk', destination: 35 } as const, before = storedInventory(db, playerId);
    const stepped = stepDungeon(freshRankedDungeon(runId, 57, rankedDungeonV5), { id: runId, depth: 1, revision: 0, destination: onto.destination });
    assert(stepped.ok);
    const { action, after } = planRankedPickup(stepped.state, balance)!, text = rankedShopRequest(issued, [onto], action)!;
    const early = freezeRankedFinish(issued, [onto, action]);
    assert(early.status === 'pending' && early.replay);
    expect(shop.acceptsFinish(early.replay)).toBe(false);
    // Abort after the credit. Both profile and receipt must roll back.
    db.exec("CREATE TRIGGER fail_receipt BEFORE UPDATE ON ranked_shop_journals BEGIN SELECT RAISE(ABORT, 'interrupt'); END");
    expect((await shop.exchange(text)).ok).toBe(false);
    expect(storedInventory(db, playerId)).toEqual(before);
    db.exec('DROP TRIGGER fail_receipt');
    // Items that reached the profile after the run began are never overwritten by the run's own total.
    const store = db.prepare('UPDATE profile_inventories SET envelope = ? WHERE player_id = ?');
    const grown = { ...before, materials: [{ materialId: 'material:arcane-dust', quantity: 9 }] } as const;
    store.run(encodeAccountInventory(grown), playerId);
    expect((await shop.exchange(text)).ok).toBe(false);
    expect(storedInventory(db, playerId)).toEqual(grown);
    store.run(encodeAccountInventory(before), playerId);
    await shop.exchange(text); // response discarded
    db.close();
    db = new DatabaseSync(path);
    const resumed = profileShopLedger(db, session, runId, now);
    expect(resumed.recover()).toMatchObject({ commands: [onto, action], balance: after });
    expect(storedInventory(db, playerId)).toEqual({ ...before, materials: after.materials });
    for (const again of [text, rankedShopRequest(issued, [onto, action], action)!]) expect((await resumed.exchange(again)).ok).toBe(false);
    expect(storedInventory(db, playerId)).toEqual({ ...before, materials: after.materials });
    // A device that never saw the reply finishes without the pickup. The server's own record restores it.
    const local = freezeRankedFinish(issued, [onto]);
    assert(local.status === 'pending' && local.replay);
    expect(resumed.acceptsFinish(local.replay)).toBe(false);
    const merged = reconcileShopFinish(issued, local.replay, resumed.recover());
    assert(merged?.status === 'pending' && merged.replay);
    expect(resumed.acceptsFinish(merged.replay)).toBe(true);
  } finally {
    if (db?.isOpen) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('keeps an import made during an open run and refuses later trades instead of overwriting it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'shop-import-'));
  const path = join(directory, 'board.sqlite');
  let db: DatabaseSync | undefined;
  try {
    setup(path);
    db = new DatabaseSync(path);
    const shop = profileShopLedger(db, session, runId, now), issued = shop.recover()!.admission, { playerId } = issued;
    expect((await shop.exchange(rankedShopRequest(issued, [walk], sale)!)).ok).toBe(true);
    const guest = encodeAccountInventory({ dungeons: [], wallet: { silver: 7, revision: 1 },
      materials: [{ materialId: 'material:arcane-dust', quantity: 5 }] })!;
    const merged = new ProfileInventories(db).merge(playerId, { ...session, sessionId: 'phone', expiresAt: Date.now() + 60_000 },
      'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee', guest);
    expect(merged.ok).toBe(true);
    const after = storedInventory(db, playerId), history = shop.recover()!.commands;
    expect(after).toMatchObject({ materials: [{ quantity: 6 }], wallet: { silver: 19, revision: 13 } });
    // Neither the run's own balance nor the live one can be traded against now.
    for (const quote of [{ ...sale.quote, revision: 12, owned: 1 }, { ...sale.quote, revision: 13, owned: 6 }]) {
      const request = rankedShopRequest(issued, history, { type: 'trade', quote });
      if (request) expect((await shop.exchange(request)).ok).toBe(false);
    }
    expect(storedInventory(db, playerId)).toEqual(after);
    expect(shop.recover()!.commands).toEqual(history);
  } finally {
    if (db?.isOpen) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('clears stale and retired prefixes without losing the pinned owner snapshot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shop-expiry-'));
  const path = join(dir, 'board.sqlite');
  setup(path);
  const db = new DatabaseSync(path);
  try {
    const shops = createProfileShopStore(db);
    const opening = shops.opening(runId);
    const put = () => db.prepare("UPDATE ranked_shop_journals SET accepted_prefix = 'evidence' WHERE run_id = ?").run(runId);
    const read = () => db.prepare('SELECT accepted_prefix FROM ranked_shop_journals WHERE run_id = ?').get(runId)?.accepted_prefix;
    put();
    shops.expire(29);
    expect(read()).toBe('evidence');
    shops.expire(30);
    expect(read()).toBeNull();
    put();
    db.prepare("UPDATE ranked_attempts SET status = 'abandoned' WHERE run_id = ?").run(runId);
    expect(read()).toBeNull();
    expect(shops.opening(runId)).toEqual(opening);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('leaves the balance and history alone when the verifier fails, then accepts the same trade', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'shop-verifier-'));
  const path = join(directory, 'board.sqlite');
  let db: DatabaseSync | undefined;
  try {
    setup(path);
    db = new DatabaseSync(path);
    const failing = profileShopLedger(db, session, runId, now, async () => { throw Error('Trade verification timed out'); });
    const before = failing.recover()!, text = rankedShopRequest(before.admission, [walk], sale)!;
    expect(await failing.exchange(text)).toEqual({ ok: false, reason: 'unavailable' });
    expect(failing.recover()).toEqual(before);
    const working = profileShopLedger(db, session, runId, now);
    expect(await working.exchange(text)).toMatchObject({ ok: true, balance: { wallet: { silver: 12, revision: 12 } } });
  } finally {
    db?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});


it('commits the verified Rare charm and debit in the same transaction as its replay prefix', async () => {
  const directory=mkdtempSync(join(tmpdir(),'profile-craft-')), path=join(directory,'board.sqlite');
  let db: DatabaseSync | undefined;
  try {
    setup(path,rankedDungeonV6,279);
    db=new DatabaseSync(path);
    const shop=profileShopLedger(db,session,runId,now), {admission:issued}=shop.recover()!;
    const before=storedInventory(db,issued.playerId);
    const step={type:'walk',destination:69} as const, order={type:'craft',recipeId:'recipe:warding-charm'} as const;
    // Inventory is sorted on admission. Existing gear can sort after the new craft.
    const take = {type:'item',choice:{type:'takeFromStash',gear:borrowed}} as const;
    const request=rankedShopRequest(issued,[take,step],order)!;
    expect(shop.acceptsFinish(request)).toBe(false);
    db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON ranked_shop_journals BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
    expect((await shop.exchange(request)).ok).toBe(false);
    expect(storedInventory(db,issued.playerId)).toEqual(before);
    db.exec('DROP TRIGGER interrupt');
    const start = freshRankedDungeon(runId,279,rankedDungeonV6);
    const equipped = dungeonItem(start,{...dungeonBoundary(start),...take.choice}); assert(equipped.ok);
    const stepped=stepDungeon(equipped.state,{id:runId,depth:1,revision:1,destination:69});
    assert(stepped.ok);
    const transport=async (_owner:string,_id:string,text?:string)=>text ? shop.exchange(text) : shop.recover();
    const visit=rankedShopVisit(issued,[take,step],transport,()=>true);
    const result=await visit.craft(stepped.state,order.recipeId);
    assert(result && !result.recovered);
    expect(result.state.crafts).toEqual([order.recipeId]);
    expect(await visit.craft(result.state)).toBeNull();
    expect(await visit.craft(stepped.state)).toEqual({...result,recovered:true});
    db.close();
    db=new DatabaseSync(path);
    const resumed=profileShopLedger(db,session,runId,now);
    expect(resumed.recover()).toMatchObject({commands:[take,step,order],balance:{materials:[]}});
    expect((await resumed.exchange(request)).ok).toBe(false);
    expect(storedInventory(db,issued.playerId)).toEqual({...before,materials:[],
      gear:[borrowed,{instanceId:runId+':craft:0',itemId:'item:warding_charm',rarity:'rare'}]});
    const history=resumed.recover();
    expect(history?.admission.shopOpening).toEqual(issued.shopOpening);
    // The local log holds only movement and combat. The accepted craft must
    // split the two walks at exactly the right place when freezing a finish.
    const finish=freezeRankedFinish(issued,[take,step,
      ...[70,71,91,92,93,94,114,115,135].map(destination=>({type:'walk' as const,destination})),
      ...[2,1,3,2,1,3,2,1,3,2,1,1,1].map(unitId=>({type:'combat' as const,decision:{type:'endTurn' as const,unitId}}))]);
    assert(finish.status==='pending' && finish.replay);
    expect(resumed.acceptsFinish(finish.replay)).toBe(false);
    const merged=reconcileShopFinish(issued,finish.replay,history);
    assert(merged?.status==='pending' && merged.replay);
    expect(resumed.acceptsFinish(merged.replay)).toBe(true);
    expect(verifyRankedDungeonReplay(merged.replay,issued,issued.playerId)).toMatchObject({ok:true,outcome:'defeat'});
  } finally {
    if (db?.isOpen) db.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

it('reserves the sixth slot after a lost craft reply and finishes the exact paid history', async () => {
  const directory=mkdtempSync(join(tmpdir(),'profile-last-slot-')), path=join(directory,'board.sqlite');
  const gear=Array.from({length:6},(_,i)=>({...borrowed,instanceId:'earlier:reward:'+i}));
  const clock=vi.spyOn(Date,'now').mockReturnValue(25);
  let db:DatabaseSync | undefined;
  try {
    setup(path,rankedDungeonV6,279,gear);
    db=new DatabaseSync(path);
    let markStarted!: () => void, resume!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const release = new Promise<void>(resolve => { resume = resolve; });
    const delayed = profileShopLedger(db,session,runId,now,async (...args) => {
      markStarted();
      await release;
      return verifyRankedShopRequest(...args);
    });
    // The API constructs a separate ledger handle for each request.
    const shop=profileShopLedger(db,session,runId,now), {admission}=shop.recover()!;
    let submitted: ReturnType<typeof delayed.exchange> | undefined;
    const entries = new Map<string,string>();
    const disk = {getItem:(key:string)=>entries.get(key)??null,
      setItem:(key:string,text:string)=>{entries.set(key,text);},removeItem:(key:string)=>{entries.delete(key);}};
    const saves=createDungeonStorage(()=>disk);
    const start=freshRankedDungeon(runId,279,rankedDungeonV6);
    let elapsed = 0, queue = Promise.resolve();
    let duringRead: (() => void) | undefined;
    const capture=()=>new RankedDungeonCapture({
      rankedOwner:admission.playerId, rankedNamespace:'fixture', canConnect:true,
      async retireRankedDungeon(){}, async rankedDungeonFinish(){throw Error('offline');},
      async rankedShop(_owner,_id,proposal){
        if (!proposal) {
          duringRead?.();
          return shop.recover();
        }
        submitted = delayed.exchange(proposal);
        await started;
        throw Error('Disconnected during verification');
      },
    },()=>disk as Storage);
    assert(capture().begin(admission,start) && saves.save(start).ok);
    const owner=new DungeonSession(start,saves,null,()=>elapsed,task=>{queue=queue.then(task);},capture());
    assert(owner.continue(owner.inspect()));
    await owner.flushPlaytime();
    const take=(index:number)=>owner.dispatch({...dungeonBoundary(owner.snapshot),type:'takeFromStash',gear:gear[index]});
    for(let i=0;i<5;i++) assert(await take(i));
    assert(await owner.step({...owner.spatialBoundary,destination:69}));
    const other=new DungeonSession(start,createDungeonStorage(()=>disk),null,()=>0,task=>{void task();},capture());
    assert(other.continue(other.inspect()));
    await other.flushPlaytime();
    expect(await owner.workshop()!.craft('recipe:warding-charm')).toEqual({ok:false,reason:'uncertain'});
    const during = await take(5);
    const otherDuring = await other.dispatch({...dungeonBoundary(other.snapshot),type:'takeFromStash',gear:gear[5]});
    const pending = shop.recover();
    const busy = shop.busy;
    const foreignBusy = profileShopLedger(db,{...session,subject:'other'},runId,now).busy;
    resume();
    expect((await submitted)?.ok).toBe(true);
    expect([during,otherDuring]).toEqual([false,false]);
    expect(pending).toBeNull();
    expect([busy,foreignBusy,shop.busy]).toEqual([true,false,false]);
    const history=shop.recover()!;
    expect(history.balance.materials).toEqual([]);
    expect(storedInventory(db,admission.playerId).gear?.filter(piece=>piece.instanceId.startsWith(runId)))
      .toEqual([{instanceId:runId+':craft:0',itemId:'item:warding_charm',rarity:'rare'}]);
    expect(await take(5)).toBe(false);
    expect(await owner.step({...owner.spatialBoundary,destination:70})).toBe(false);
    expect(owner.explorationStatus).toContain('Reopen the workshop');
    expect(await other.dispatch({...dungeonBoundary(other.snapshot),type:'takeFromStash',gear:gear[5]})).toBe(false);
    clock.mockReturnValue(30);
    expect(await owner.step({...owner.spatialBoundary,destination:70})).toBe(false);
    expect(owner.explorationStatus).toContain('Save recovery');
    clock.mockReturnValue(25);
    owner.setPlaytimeActive(true);
    const tick = () => {
      elapsed += 5500;
      owner.setPlaytimeActive(true); // clock save waits behind the history read
    };
    duringRead = tick;
    expect((await owner.recoverCraft())?.ok).toBe(true);
    await owner.flushPlaytime();
    expect(owner.hasUnsavedProgress).toBe(false);
    expect(owner.snapshot.stats?.activeMs).toBe(5500);
    duringRead = undefined;
    expect(await take(5)).toBe(false);
    expect(owner.snapshot.ownership.equipment).toHaveLength(6);
    const primary = disk.getItem(DUNGEON_KEYS.primary)!;
    duringRead = () => disk.setItem(DUNGEON_KEYS.primary, 'changed by another writer');
    expect(await owner.step({...owner.spatialBoundary,destination:70})).toBe(false);
    expect(disk.getItem(DUNGEON_KEYS.primary)).toBe('changed by another writer');
    disk.setItem(DUNGEON_KEYS.primary,primary);
    owner.setPlaytimeActive(true);
    duringRead = tick;
    expect(await owner.step({...owner.spatialBoundary,destination:70})).toBe(true);
    await owner.flushPlaytime();
    expect(owner.hasUnsavedProgress).toBe(false);
    const durable = saves.inspect().primary;
    assert(durable.status==='valid');
    expect(durable.state.stats?.activeMs).toBe(11000);
    const journal=JSON.parse(entries.get(rankedOwnerPrefix('fixture',admission.playerId)+runId)!);
    const finish=freezeRankedFinish(admission,[
      ...journal.chunks.flatMap((chunk:{inputs:CapturedInput[]})=>chunk.inputs),
      ...[71,91,92,93,94,114,115,135].map(destination=>({type:'walk' as const,destination})),
      ...[2,1,3,2,1,3,2,1,3,2,1,1,1].map(unitId=>({type:'combat' as const,decision:{type:'endTurn' as const,unitId}}))]);
    assert(finish.status==='pending' && finish.replay);
    const merged=reconcileShopFinish(admission,finish.replay,history);
    assert(merged?.status==='pending' && merged.replay);
    expect(shop.acceptsFinish(merged.replay)).toBe(true);
    expect(verifyRankedDungeonReplay(merged.replay,admission,admission.playerId)).toMatchObject({ok:true,outcome:'defeat'});
  } finally {
    clock.mockRestore();
    if(db?.isOpen) db.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

it('returns a retryable HTTP response only to the owner while a v6 verifier is running', async () => {
  const directory=mkdtempSync(join(tmpdir(),'shop-pending-')), path=join(directory,'board.sqlite');
  const clock=vi.spyOn(Date,'now').mockReturnValue(25);
  let store:LeaderboardStore | undefined, service:ReturnType<typeof createLeaderboardApi> | undefined;
  try {
    setup(path,rankedDungeonV6,279);
    const origin='http://127.0.0.1';
    let url='';
    const call = (token:string, body?:string) => fetch(url,{method:body?'POST':'GET',body,
      headers:{origin,authorization:'Bearer '+token,'content-type':'application/json'}});
    const statuses:number[]=[];
    store=new LeaderboardStore(path,db=>createProfileShopStore(db,async()=>{
      statuses.push((await call('one')).status, (await call('other')).status);
      return null;
    }));
    service=createLeaderboardApi(store,{origins:new Set([origin]),verifySession:async subject=>({...session,subject})});
    service.listen(0,'127.0.0.1');
    await once(service,'listening');
    const address=service.address(); assert(address && typeof address!=='string');
    url=origin+':'+address.port+'/leaderboard/account/attempts/'+runId+'/shop';
    const before=await (await call('one')).json();
    const text=rankedShopRequest(before.admission,[{type:'walk',destination:69}],{type:'craft',recipeId:'recipe:warding-charm'});
    assert(text);
    expect((await call('one',text)).status).toBe(422);
    expect(statuses).toEqual([503,404]);
    expect(await (await call('one')).json()).toEqual(before);
  } finally {
    clock.mockRestore();
    service?.closeAllConnections();
    if (service?.listening) await new Promise(resolve=>service!.close(resolve));
    store?.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
