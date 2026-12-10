import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { CLASS_FEAT_PROGRESSION_VERSION, chooseClassFeatCandidate, freshClassFeatLedger, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { encodeRunSave } from '../../src/domain/runSaveEnvelope';
import { decodeShortRunFeatSnapshot, encodeShortRunFeatSnapshot } from '../../src/domain/shortRunFeatEnvelope';
import { createRewardOffer } from '../../src/domain/rewards';
import { runBoundaryId, transitionRun } from '../../src/domain/run';
import { emptyItemOwnership } from '../../src/domain/items';
import { createRunStorage, RUN_STORAGE_KEYS } from '../../src/persistence/runStorage';
import { shortRunFeatAuthority } from '../../src/persistence/shortRunFeatAuthority';
import { preparedSnapshot, runContext } from '../helpers/runItemFixtures';

const scope = { mode:'short-run', policy:CLASS_FEAT_PROGRESSION_VERSION, runId:'item-fixture' } as const;
const choice = { mode:scope.mode, runId:scope.runId, revision:4, heroId:'fighter', earnedTier:2,
  candidateId:'class-feat:fighter:second-wind' } as const;
const { primary, backup } = RUN_STORAGE_KEYS;
let held = false;
afterEach(()=>{ vi.unstubAllGlobals(); held=false; });

function locks({ denied = false, before }: { denied?: boolean; before?: () => void } = {}) {
  vi.stubGlobal('navigator',{ locks:{
    async request(key:string, options:{ifAvailable?:boolean}, run:(value:object|null)=>unknown) {
      expect(key).toBe(primary);
      expect(options).toEqual({ifAvailable:true});
      before?.();
      if (held || denied) return run(null);
      held=true;
      try { return run({key}); } finally { held=false; }
    },
  } });
}

function pending(revision: number, phase: 'reward' | 'preparation' = 'reward') {
  const prep=preparedSnapshot().items.run;
  const win=transitionRun(prep,{ runId:prep.id, revision:prep.revision, encounterId:prep.encounters[1],
    boundaryId:runBoundaryId(prep), type:'completeBattle', outcome:'victory', party:prep.party },runContext.definition,runContext.catalog);
  assert(win.ok);
  const party=win.state.party.map(({heroId,hp,xp})=>({heroId,hp,xp}));
  const component=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp})),
    {...scope,revision,party:party.map(({heroId,xp})=>({heroId,xp}))}); assert(component.ok);
  const text=encodeShortRunFeatSnapshot({ seed:prep.seed, phase, encounterIndex:phase==='reward'?1:2, revision, party, featText:component.text,
    items:{ itemRevision:13, ownership:emptyItemOwnership(), offer:phase==='reward'?createRewardOffer(win.state,runContext.items):null } },scope,runContext);
  assert(text);
  return text;
}

function fixture(phase: 'reward' | 'preparation' = 'reward') {
  const before=pending(4,phase), older=pending(3);
  const raw=new Map<string,string>([[primary,before],[backup,older]]);
  const writes:string[]=[];
  let active=true, option=true, failure:'before-backup'|'before-primary'|'readback'|null=null, failingRead=false;
  const storage={
    getItem(key:string) { if (key===primary && failingRead) throw Error('readback failure'); return raw.get(key)??null; },
    setItem(key:string,text:string) {
      expect(held).toBe(true);
      if (key===backup&&failure==='before-backup'||key===primary&&failure==='before-primary') throw Error('write failure');
      writes.push(key);raw.set(key,text);
      if (key===primary&&failure==='readback') failingRead=true;
    },
    removeItem(){throw Error('must not remove data');},
  };
  const reload=()=>shortRunFeatAuthority(createRunStorage(runContext,()=>storage),scope,runContext,{
    optedIn:()=>active,option:()=>option?'admitted':'unimplemented',
  });
  return { before,older,raw,writes,active:()=>{active=false;},option:()=>{option=false;},
    failure:(next:typeof failure)=>{ failure=next;failingRead=false; },model:reload(),reload,storage };
}

async function readFeat(model:ReturnType<typeof shortRunFeatAuthority>) {
  const view=await model.read(); assert(view);
  const read=decodeClassFeatSave(view.featText,view.context); assert(read.ok);
  return { ...view, ledger:read.ledgers[0] };
}

describe('short-run atomic confirmation with existing local save authority',()=>{
  it.each(['reward','preparation'] as const)('reopens and confirms a pending pick without changing %s or its reward',async phase=>{
    locks();
    const f=fixture(phase), pendingPick=await readFeat(f.reload());
    expect(pendingPick.phase).toBe(phase);
    expect(nextClassFeatOffer(pendingPick.ledger)?.earnedTier).toBe(2);
    expect(await commitClassFeatChoice(f.model,choice)).toEqual({ok:true,revision:5});
    expect(f.writes).toEqual([backup,primary]);
    expect(f.raw.get(backup)).toBe(f.before);
    const current=await readFeat(f.reload());
    expect(current.ledger.picks).toEqual([{earnedTier:2,candidateId:choice.candidateId}]);
    const old=decodeShortRunFeatSnapshot(f.before,scope,runContext)!.snapshot;
    const next=decodeShortRunFeatSnapshot(f.raw.get(primary)!,scope,runContext)!.snapshot;
    expect(next).toEqual({...old,revision:5,featText:current.featText});
    expect(await commitClassFeatChoice(f.reload(),choice)).toEqual({ok:false,reason:'stale'});
    expect(f.writes).toEqual([backup,primary]);
  });

  it('commits at most one of two independently reviewed choices',async()=>{
    locks();
    const f=fixture(), results=await Promise.all([commitClassFeatChoice(f.model,choice),
      commitClassFeatChoice(f.reload(),{...choice,candidateId:'class-feat:fighter:taunt'})]);
    expect(results.filter(result=>result.ok)).toHaveLength(1);
    expect(results).toContainEqual({ok:false,reason:'stale'});
    expect(f.writes).toEqual([backup,primary]);
  });

  it.each(['primary','backup','admission','option','lock'] as const)('refuses a change to %s at commit without writing',async change=>{
    const f=fixture();
    locks({denied:change==='lock',before:()=>{
      if(change==='primary') f.raw.set(primary,pending(4,'preparation'));
      if(change==='backup') f.raw.delete(backup);
      if(change==='admission')f.active();
      if(change==='option')f.option();
    }});
    expect((await commitClassFeatChoice(f.model,choice)).ok).toBe(false);
    expect(f.writes).toEqual([]);
  });

  it('rejects non-opt-in, unimplemented, cross-mode, and forged selection',async()=>{
    locks();
    const f=fixture(), current=await f.model.read();assert(current);
    expect(await commitClassFeatChoice(f.model,{...choice,mode:'local-dungeon'})).toEqual({ok:false,reason:'scopeMismatch'});
    const before=decodeClassFeatSave(current.featText,current.context);assert(before.ok);
    const different=chooseClassFeatCandidate(before.ledgers[0],{heroId:'fighter',earnedTier:2,candidateId:'class-feat:fighter:taunt'});
    assert(different.ok);
    const patched=encodeClassFeatSave([different.ledger,...before.ledgers.slice(1)],{...current.context,revision:5});assert(patched.ok);
    expect(await f.model.compareAndSwap(current.checkpoint,{revision:5,featText:patched.text},choice)).toBe('failed');
    f.option();
    expect(await commitClassFeatChoice(f.model,choice)).toEqual({ok:false,reason:'optionNotActive'});
    f.active();
    expect(await commitClassFeatChoice(f.model,choice)).toEqual({ok:false,reason:'notAdmitted'});
    expect(f.writes).toEqual([]);
  });

  it('never initializes or mixes tagged and legacy slots; legacy recovery sees unchanged bytes',async()=>{
    locks();
    const f=fixture();
    const old=encodeRunSave(preparedSnapshot(),runContext);assert(old.ok);
    f.raw.set(backup,old.text);
    expect(await f.model.read()).toBeNull();
    const legacy=createRunStorage(runContext,()=>f.storage);
    const review=legacy.load();assert(review.ok);
    expect(review.inspection.backup).toMatchObject({status:'valid',text:old.text});
    f.raw.delete(primary);
    expect(await f.model.read()).toBeNull();
    f.raw.delete(backup);
    expect(await f.model.read()).toBeNull();
    expect(f.writes).toEqual([]);
  });

  it.each(['before-backup','before-primary','readback'] as const)('does not acknowledge %s failure and reconciles on reread',async kind=>{
    locks();
    const f=fixture();f.failure(kind);
    expect(await commitClassFeatChoice(f.model,choice)).toEqual({ok:false,reason:'writeUncertain'});
    f.failure(null);
    const current=await readFeat(f.reload());
    expect(current.context.revision).toBe(kind==='readback'?5:4);
    expect(current.ledger.picks).toHaveLength(kind==='readback'?1:0);
    expect(f.raw.get(backup)).toBe(kind==='before-backup'?f.older:f.before);
    if (kind!=='readback') expect(await commitClassFeatChoice(f.model,choice)).toEqual({ok:false,reason:'writeUncertain'});
  });
});
