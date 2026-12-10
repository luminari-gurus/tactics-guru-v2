import { readFileSync } from 'node:fs';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { decodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot, type LocalDungeonFeatScope } from '../../src/domain/localDungeonFeatEnvelope';
import { createDungeonStorage, createIsolatedDungeonProvisioningStorage, DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_KEYS, DUNGEON_RECENT_BACKUP_KEY } from '../../src/persistence/dungeonStorage';
import { dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { localDungeonFeatAuthority, provisionLocalDungeonFeatTestRun } from '../../src/persistence/localDungeonFeatAuthority';

const scope = { mode:'local-dungeon', policy:CLASS_FEAT_PROGRESSION_VERSION, runId:'cold-feat-test' } as const;
const { primary, backup } = DUNGEON_KEYS;
const writer = primary+':writer';
const seed = 17;
const legacy = readFileSync('tests/fixtures/saves/issue-726/legacy-capped-active-dungeon.json','utf8');
afterEach(()=>{ vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function locks({ denied, enteringPrimary }: { denied?: string; enteringPrimary?: () => void } = {}) {
  const held:string[] = [];
  const requests:string[] = [];
  vi.stubGlobal('navigator',{locks:{
    async request(name:string, options:unknown, invoke:(lock:object|null)=>unknown) {
      expect(options).toEqual({ifAvailable:true});
      requests.push(name);
      if (name===denied) return invoke(null);
      held.push(name);
      try {
        if (name===primary) enteringPrimary?.();
        return await invoke({name});
      } finally { held.pop(); }
    },
  }});
  return { held,requests };
}

it('provisions only canonical revision-zero L1 bytes and reads them via the existing isolated authority',async()=>{
  const target=createIsolatedDungeonProvisioningStorage(), {held,requests}=locks();
  const admit=vi.fn((expected:LocalDungeonFeatScope, expectedSeed:number)=>{
    expect(expected).toEqual(scope);
    expect(expectedSeed).toBe(seed);
    if (held.length) expect(held).toEqual([writer,primary]);
    return true;
  });
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,seed,admit)).toBe('committed');
  expect(admit).toHaveBeenCalledTimes(2);
  expect(requests).toEqual([writer,primary]);

  const snapshot=freshLocalDungeonFeatSnapshot(scope.runId,seed);
  const expected=encodeLocalDungeonFeatSnapshot(snapshot,scope); assert(expected);
  expect(target.inspectBytes()).toEqual(new Map([[primary,expected]]));
  expect(target.storage.lastSavedText()).toBe(expected);
  expect(decodeDungeon(expected).ok).toBe(false);
  const loaded=decodeLocalDungeonFeatSnapshot(expected,scope); assert(loaded);
  expect(loaded.snapshot).toEqual(snapshot);
  expect(loaded.snapshot.world).toMatchObject({seed,revision:0,depth:1,phase:'ready',activeBattle:null,battlefield:null,offer:null});
  expect(loaded.heroes.map(({level,hp,xp})=>[level,hp,xp])).toEqual([[1,18,0],[1,12,0],[1,11,0]]);

  const inactive=localDungeonFeatAuthority(target.storage,scope,{localOnly:()=>false,option:()=> 'unimplemented'});
  expect(await inactive.read()).toBeNull(); // Valid bytes alone don't confer scope.
  const authority=localDungeonFeatAuthority(target.storage,scope,{localOnly:()=>true,option:()=> 'unimplemented'});
  const source=await authority.read(); assert(source);
  const ledgers=decodeClassFeatSave(source.featText,source.context); assert(ledgers.ok);
  expect(ledgers.ledgers).toEqual(loaded.heroes.map(hero=>freshClassFeatLedger(hero.heroId)));
  expect(ledgers.ledgers.every(ledger=>nextClassFeatOffer(ledger)===null)).toBe(true);
  const view=projectClassFeatBattle({...scope,revision:0,checkpoint:source.checkpoint},
    {...source,party:loaded.snapshot.party},dungeonContent.catalog); assert(view);
  expect(view.party.map(hero=>hero.learned)).toEqual([
    ['ability:basic_attack','ability:guarded_strike'],
    ['ability:basic_attack','ability:high_shot'],
    ['ability:basic_attack','ability:magic_missile'],
  ]);
});

it('defaults off, cannot provision a normal provider, and turns off in a production build',async()=>{
  const {requests}=locks(), target=createIsolatedDungeonProvisioningStorage();
  const admit=vi.fn(()=>true);
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,seed)).toBe('notAdmitted');
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,seed,()=>false)).toBe('notAdmitted');
  expect(requests).toEqual([]);
  expect(target.inspectBytes().size).toBe(0);
  vi.stubEnv('DEV',false);
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,seed,admit)).toBe('notAdmitted');
  expect(admit).not.toHaveBeenCalled();
  expect(requests).toEqual([]);
  vi.unstubAllEnvs();
  const ordinary={ getItem:vi.fn(()=>null), setItem:vi.fn(), removeItem:vi.fn() };
  expect(await provisionLocalDungeonFeatTestRun(createDungeonStorage(()=>ordinary),scope,seed,admit)).toBe('notAdmitted');
  expect(ordinary.getItem).not.toHaveBeenCalled();
  expect(ordinary.setItem).not.toHaveBeenCalled();
  expect(ordinary.removeItem).not.toHaveBeenCalled();
});

it('preserves nonempty stores exactly, including backups, mixed formats and auxiliary ranked data',async()=>{
  locks();
  const fresh=encodeLocalDungeonFeatSnapshot(freshLocalDungeonFeatSnapshot(scope.runId,seed),scope); assert(fresh);
  const foreign='different-or-unreadable';
  for (const seedBytes of [
    [[primary,legacy]], [[backup,legacy]], [[primary,foreign]], [[primary,fresh],[backup,legacy]],
    [[DUNGEON_BACKUP_CHECKPOINT_KEY,foreign]], [[DUNGEON_RECENT_BACKUP_KEY,foreign]],
    [[primary+':pending-playtime',foreign]], [[dungeonEndKey(scope.runId),'1']],
    [['fixture:ranked:v1:fixture-player:fixture-run',foreign]],
  ] as const) {
    const before=new Map<string,string>(seedBytes), target=createIsolatedDungeonProvisioningStorage(before);
    expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,seed,()=>true)).toBe('occupied');
    expect(target.inspectBytes()).toEqual(before);
    expect(target.storage.lastSavedText()).toBeUndefined();
  }
});

it('rejects lost independent admission, lock contention, and invalid identities without creating bytes',async()=>{
  let approved=true;
  locks({enteringPrimary:()=>{approved=false;}});
  const target=createIsolatedDungeonProvisioningStorage();
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,seed,()=>approved)).toBe('notAdmitted');
  expect(target.inspectBytes().size).toBe(0);
  for (const denied of [writer,primary]) {
    locks({denied});
    expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,seed,()=>true)).toBe('failed');
    expect(target.inspectBytes().size).toBe(0);
  }
  const {requests}=locks();
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,Number.NaN,()=>true)).toBe('failed');
  expect(await provisionLocalDungeonFeatTestRun(target.storage,{...scope,runId:'wrong scope'},seed,()=>true)).toBe('failed');
  expect(requests).toEqual([]);
  expect(target.inspectBytes().size).toBe(0);
});

it('serializes competing starts and never overwrites the first primary or reuses an existing tagged slot',async()=>{
  const target=createIsolatedDungeonProvisioningStorage(), {requests}=locks();
  const other={...scope,runId:'other-cold-feat-test'};
  expect(await Promise.all([
    provisionLocalDungeonFeatTestRun(target.storage,scope,seed,()=>true),
    provisionLocalDungeonFeatTestRun(target.storage,other,seed+1,()=>true),
  ])).toEqual(['committed','occupied']);
  expect(requests).toEqual([writer,primary,writer,primary]);
  const before=target.inspectBytes(), text=before.get(primary); assert(text);
  expect(decodeLocalDungeonFeatSnapshot(text,other)).toBeNull();
  expect(decodeLocalDungeonFeatSnapshot(text,scope)?.snapshot.world.seed).toBe(seed);
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,seed,()=>true)).toBe('occupied');
  expect(target.inspectBytes()).toEqual(before);
  expect(before.has(backup)).toBe(false);
});
