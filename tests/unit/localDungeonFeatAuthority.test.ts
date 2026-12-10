import { readFileSync } from 'node:fs';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { CLASS_FEAT_PROGRESSION_VERSION, chooseClassFeatCandidate, freshClassFeatLedger, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { createDungeonStorage, DUNGEON_KEYS, DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_RECENT_BACKUP_KEY } from '../../src/persistence/dungeonStorage';
import { dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { localDungeonFeatAuthority } from '../../src/persistence/localDungeonFeatAuthority';

const scope = { mode: 'local-dungeon', policy: CLASS_FEAT_PROGRESSION_VERSION, runId: 'synthetic-feat-run' } as const;
const seed = 17;
const choice = { mode: scope.mode, runId: scope.runId, revision: 5, heroId: 'fighter', earnedTier: 2,
  candidateId: 'class-feat:fighter:second-wind' } as const;
const [primary, backup] = [DUNGEON_KEYS.primary, DUNGEON_KEYS.backup];
const held: string[] = [];
const legacy = readFileSync('tests/fixtures/saves/issue-726/legacy-capped-active-dungeon.json', 'utf8');

afterEach(() => { vi.unstubAllGlobals(); held.length = 0; });

function locks({ beforePrimary, noPrimary }:{beforePrimary?: () => void; noPrimary?: boolean}={}) {
  vi.stubGlobal('navigator', { locks: {
    async request(name: string, _opts: unknown, invoke: (lock: object | null) => unknown) {
      if (name === primary) beforePrimary?.();
      if (name === primary && noPrimary) return invoke(null);
      held.push(name);
      try { return await invoke({ name }); }
      finally { held.pop(); }
    },
  } });
}

function pending(revision: number, dungeonSeed=seed) {
  const fresh = freshLocalDungeonFeatSnapshot(scope.runId, dungeonSeed);
  const party = fresh.party.map(hero => hero.heroId === 'fighter' ? { ...hero, xp: 60, hp: 22 } : hero);
  const component = encodeClassFeatSave(party.map(({ heroId, xp }) => ({ ...freshClassFeatLedger(heroId), xp })),
    { ...scope, revision, party: party.map(({ heroId, xp }) => ({ heroId, xp })) });
  assert(component.ok);
  const snapshot = { ...fresh, world: { ...fresh.world, revision }, party, featText: component.text };
  const text = encodeLocalDungeonFeatSnapshot(snapshot, scope); assert(text);
  return text;
}

function fixture() {
  const before = pending(5), older = pending(4);
  const values = new Map<string, string>([[primary, before], [backup, older]]);
  const writes: string[] = [];
  let fail: 'before' | 'after-primary' | 'backup' | null = null, readError = false, local = true, implemented = true;
  const store = {
    getItem(key: string) { if (key === primary && readError) throw Error('readback unavailable'); return values.get(key) ?? null; },
    setItem(key: string, text: string) {
      expect(held).toEqual([primary + ':writer', primary]);
      if (fail === 'before') throw Error('denied before primary');
      if (key === backup && fail === 'backup') throw Error('backup denied');
      writes.push(key);
      values.set(key, text);
      if (key === primary && fail === 'after-primary') readError = true;
    },
    removeItem() { throw Error('must not remove any slot or sidecar'); },
  };
  const reload = () => localDungeonFeatAuthority(createDungeonStorage(() => store), scope, {
    localOnly: () => local, option: () => implemented ? 'admitted' : 'unimplemented',
  });
  const model = reload();
  return { before, older, values, writes, reload, model, denyLocal: () => { local = false; },
    revokeOption: () => { implemented = false; }, fail: (at: typeof fail) => { fail = at; readError = false; } };
}

async function ledger(model: ReturnType<typeof localDungeonFeatAuthority>) {
  const current = await model.read(); assert(current);
  const result = decodeClassFeatSave(current.featText, current.context); assert(result.ok);
  return { revision:current.context.revision, fighter: result.ledgers[0] };
}

describe('opt-in Dungeon feat choice through existing storage authority', () => {
  it('reloads pending, commits one full primary under both locks, and reloads exactly one confirmed pick', async () => {
    locks();
    const f = fixture();
    expect(nextClassFeatOffer((await ledger(f.reload())).fighter)?.earnedTier).toBe(2);
    expect(f.writes).toEqual([]);
    expect(await commitClassFeatChoice(f.model, choice)).toEqual({ ok:true, revision:6 });
    expect(f.writes).toEqual([primary, backup]);
    expect(f.values.get(backup)).toBe(f.before);
    const restored = await ledger(f.reload());
    expect(restored).toMatchObject({ revision:6, fighter:{ picks:[{ earnedTier:2, candidateId:choice.candidateId }] } });
    const old = decodeLocalDungeonFeatSnapshot(f.before, scope)!.snapshot;
    const after = decodeLocalDungeonFeatSnapshot(f.values.get(primary)!, scope)!.snapshot;
    expect(after).toEqual({ ...old, world:{ ...old.world, revision:6 }, featText:after.featText });
    expect(await commitClassFeatChoice(f.reload(), choice)).toEqual({ ok:false, reason:'stale' });
    expect(f.writes).toEqual([primary, backup]);
  });

  it('allows at most one of two independently reviewed choices for the same revision', async () => {
    locks();
    const f=fixture();
    const results = await Promise.all([commitClassFeatChoice(f.model,choice),
      commitClassFeatChoice(f.reload(),{...choice,candidateId:'class-feat:fighter:taunt'})]);
    expect(results.filter(result=>result.ok)).toHaveLength(1);
    expect(results).toContainEqual({ok:false,reason:'stale'});
    expect(f.writes).toEqual([primary,backup]);
  });

  it.each(['primary','backup','ended','local','option','lock'] as const)('refuses changed %s before any write', async kind => {
    const f=fixture();
    locks({ noPrimary:kind==='lock', beforePrimary:()=>{
      if(kind==='primary') f.values.set(primary,pending(5,21));
      if(kind==='backup') f.values.delete(backup);
      if(kind==='ended') f.values.set(dungeonEndKey(scope.runId),'1');
      if(kind==='local') f.denyLocal();
      if(kind==='option') f.revokeOption();
    } });
    expect((await commitClassFeatChoice(f.model,choice)).ok).toBe(false);
    expect(f.writes).toEqual([]);
  });

  it('leaves retained rollback sidecars and mixed/legacy slots untouched', async () => {
    locks();
    const f=fixture();
    for(const key of [DUNGEON_BACKUP_CHECKPOINT_KEY,DUNGEON_RECENT_BACKUP_KEY]) {
      f.values.set(key,'retained rollback');
      expect(await f.model.read()).toBeNull();
      expect(f.values.get(key)).toBe('retained rollback');
      f.values.delete(key);
    }
    f.values.set(backup,legacy);
    expect(await f.model.read()).toBeNull();
    const oldReader = createDungeonStorage(() => ({
      getItem:key=>f.values.get(key)??null, setItem:()=>{throw Error('not expected');}, removeItem:()=>{throw Error('not expected');},
    }));
    expect(oldReader.inspect().primary.status).toBe('invalid');
    expect(oldReader.inspect().backup).toMatchObject({ status:'valid', text:legacy });
    f.values.set(primary,legacy);
    expect(await f.model.read()).toBeNull();
    expect(oldReader.inspect().primary).toMatchObject({ status:'valid', text:legacy });
    expect(f.writes).toEqual([]);
  });

  it('rejects a well-formed patch spending the same tier on an option other than the guarded choice', async () => {
    locks();
    const f = fixture(), current = await f.model.read(); assert(current);
    const decoded = decodeClassFeatSave(current.featText,current.context); assert(decoded.ok);
    const different = chooseClassFeatCandidate(decoded.ledgers[0],{
      heroId:choice.heroId, earnedTier:choice.earnedTier, candidateId:'class-feat:fighter:taunt',
    }); assert(different.ok);
    const component = encodeClassFeatSave([different.ledger,...decoded.ledgers.slice(1)],{...current.context,revision:6});
    assert(component.ok);
    expect(await f.model.compareAndSwap(current.checkpoint,{revision:6,featText:component.text},choice)).toBe('failed');
    expect(f.writes).toEqual([]);
  });

  it.each(['before','after-primary','backup'] as const)('never acknowledges an unverified %s write; reload reconciles', async kind => {
    locks();
    const f=fixture();
    f.fail(kind);
    expect(await commitClassFeatChoice(f.model,choice)).toEqual({ok:false,reason:'writeUncertain'});
    expect(f.values.get(backup)).toBe(f.older);
    f.fail(null);
    const restored=await ledger(f.reload());
    expect(restored.revision).toBe(kind==='before'?5:6);
    expect(restored.fighter.picks).toHaveLength(kind==='before'?0:1);
    if(kind==='before') expect(await commitClassFeatChoice(f.model,choice)).toEqual({ok:false,reason:'writeUncertain'});
    expect(f.writes).toEqual(kind==='before'?[]:[primary]);
  });
});
