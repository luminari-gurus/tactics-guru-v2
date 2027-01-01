import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { classFeatL10PlaytestOffers } from '../../src/domain/classFeatL10PlaytestPolicy';
import { dungeonContent } from '../../src/content/dungeon';
import { HERO_PROGRESSION } from '../../src/content/progression';
import { awardClassFeatXp } from '../../src/domain/classFeatProgression';
import { projectClassFeatHero } from '../../src/domain/classFeatHeroProjection';
import { settleDraughts } from '../../src/domain/items';
import { decodeClassFeatL10PlaytestSave, encodeClassFeatL10PlaytestSave } from '../../src/domain/classFeatL10PlaytestSave';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { decodeClassFeatL10PlaytestActive, encodeClassFeatL10PlaytestActive } from '../../src/domain/classFeatL10PlaytestActive';
import { issueL10PlaytestCatalogProof } from '../../src/domain/classFeatL10PlaytestScope';
import { canonical, hashCanonical } from '../../src/domain/contentIdentity';
import { planDungeonContactVictory, planDungeonReadyStep, type ExplorationCommand } from '../../src/domain/dungeon';
import { DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from '../../src/domain/dungeonSaveEnvelope';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { Command } from '../../src/domain/types';
import { hasShape } from '../../src/domain/validation';
import { DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';
import { onDisposablePage, planFreshReady } from './issue726DurableReady';

type Ready=Readonly<{text:string;revision:number}>;
type ContactCommand=Readonly<ExplorationCommand>;
const owners=new WeakSet<Ready>();

/** Test setup only: derive a pre-contact ready checkpoint from actual ready
 * steps. Staging these bytes is not a new durable overworld move writer. */
export function planFixtureReadyApproach(runId:string,seed:number,steps:readonly number[]):Ready|null {
  const fresh=planFreshReady(runId,seed);
  return fresh && planFixtureApproachFrom(fresh,steps);
}

export function planFixtureApproachFrom(origin:Ready,steps:readonly number[]):Ready|null {
  const read=decodeClassFeatL10PlaytestSave(origin.text);
  if (!read || read.world.phase!=='ready' || origin.revision!==read.world.revision || steps.length>128) return null;
  const {party,pins}=read;
  let world=read.world;
  for(const destination of steps) {
    const step=planDungeonReadyStep(world,{id:world.id,depth:world.depth,revision:world.revision,destination});
    if (!step.ok || step.kind!=='walk') return null;
    world={...world,...step.patch,revision:world.revision+1};
  }
  const context={mode:pins.policy.mode,policy:pins.policy.progression,runId:world.id,revision:origin.revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const choices=decodeClassFeatSave(read.featText,context);
  if (!choices.ok) return null;
  const encoded=encodeClassFeatSave(choices.ledgers,{...context,revision:world.revision});
  const text=encoded.ok && encodeClassFeatL10PlaytestSave({pins,world,party,featText:encoded.text});
  return text ? Object.freeze({text,revision:world.revision}):null;
}

/** Reconstruct exactly one real contact; no commands, awards or move after contact. */
export async function planFixtureContact(ready:Ready,command:ContactCommand) {
  const read=decodeClassFeatL10PlaytestSave(ready.text);
  if (!read || read.world.revision!==ready.revision || !Number.isSafeInteger(ready.revision+1)) return null;
  const contact=planDungeonReadyStep(read.world,command);
  if (!contact.ok || contact.kind!=='contact') return null;
  const {entry}=contact, {world,pins}=read;
  const descriptor={runId:world.id,revision:world.revision,cohort:pins.cohort,rules:pins.rules,catalog:pins.catalog,
    checkpoint:hashCanonical(ready.text),slot:entry.slot};
  const issued=await issueL10PlaytestCatalogProof({kind:'isolated-l10-battle-proof',text:ready.text,descriptor,slot:entry.slot});
  if (!issued) return null;
  const {initial}=issued;
  const encounter={slot:entry.slot,mapId:initial.mapId,seed:initial.seed};
  const active=await encodeClassFeatL10PlaytestActive({origin:ready.text,encounter,commands:[],active:initial},{...descriptor,...encounter});
  if (!active) return null;
  // This is a single, test-only outer primary record, not a sidecar or a live tagged format.
  const value={kind:'fixture-durable-contact-v1',runId:world.id,revision:world.revision+1,originRevision:world.revision,entry,active};
  return {text:canonical(value),value,initial,origin:ready.text,descriptor:{...descriptor,...encounter}} as const;
}

function onlyPrimary(storage:Storage,expected:string) {
  return storage.length===1 && storage.getItem(DUNGEON_KEYS.primary)===expected;
}

export async function reviewDisposableContactOwner(runId:string,seed:number,steps:readonly number[]) {
  if (!onDisposablePage()) return null;
  const ready=planFixtureReadyApproach(runId,seed,steps);
  if (!ready) return null;
  return new Promise<Ready|null>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      try {
        if (!onlyPrimary(window.localStorage,ready.text)) return resolve(null);
        owners.add(ready);
        resolve(ready);
      } catch {resolve(null);}
    },()=>resolve(null),{waitForPrimary:false});
  });
}

export async function enterDisposableContact(enabled:boolean,owner:Ready,command:ContactCommand) {
  if (enabled!==true || !onDisposablePage() || !owners.has(owner)) return 'closed';
  const planned=await planFixtureContact(owner,command);
  if (!planned) return 'invalid';
  return new Promise<'committed'|'stale'|'unavailable'|'uncertain'>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      let attempted=false;
      try {
        const storage=window.localStorage;
        if (!onlyPrimary(storage,owner.text)) return resolve('stale');
        attempted=true;
        storage.setItem(DUNGEON_KEYS.primary,planned.text);
        owners.delete(owner);
        resolve(onlyPrimary(storage,planned.text)?'committed':'uncertain');
      } catch {
        if (attempted) owners.delete(owner);
        resolve(attempted?'uncertain':'unavailable');
      }
    },()=>resolve('unavailable'),{waitForPrimary:false});
  });
}

/** Exact reconstruction from independently supplied route and contact. A
 * refreshed document never recovers owner authority from persisted bytes. */
export async function inspectDisposableContact(runId:string,seed:number,steps:readonly number[],command:ContactCommand) {
  if (!onDisposablePage()) return null;
  const ready=planFixtureReadyApproach(runId,seed,steps);
  const planned=ready && await planFixtureContact(ready,command);
  if (!planned) return null;
  return new Promise<typeof planned|null>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      try {resolve(onlyPrimary(window.localStorage,planned.text)?planned:null);}
      catch {resolve(null);}
    },()=>resolve(null),{waitForPrimary:false});
  });
}

export type ContactFrame=NonNullable<Awaited<ReturnType<typeof planFixtureContact>>>;
type ActiveBoundary=Readonly<{revision:number;digest:string}>;
type ActiveOwner=Readonly<ActiveBoundary>;
const activeOwners=new WeakMap<ActiveOwner,{frame:ContactFrame;text:string}>();

async function readFixtureActive(frame:ContactFrame,text:string) {
  try {
    if (text.length>DUNGEON_SAVE_MAX_BYTES || utf8Bytes(text)>DUNGEON_SAVE_MAX_BYTES) return null;
    const value:unknown=JSON.parse(text);
    if (!hasShape(value,['kind','runId','revision','originRevision','entry','active']) ||
        value.kind!==frame.value.kind || value.runId!==frame.value.runId ||
        value.originRevision!==frame.value.originRevision || canonical(value.entry)!==canonical(frame.value.entry) ||
        typeof value.active!=='string' || canonical(value)!==text) return null;
    const replay=await decodeClassFeatL10PlaytestActive(value.active,frame.descriptor);
    if (!replay || typeof value.revision!=='number' || value.revision!==frame.value.revision+replay.commands.length || !Number.isSafeInteger(value.revision)) return null;
    return {value:{...frame.value,revision:value.revision,active:value.active},replay};
  } catch {return null;}
}

/** Accept only an actual next nonterminal command against the restored battle;
 * the prior origin and accepted log are recovered from the exact primary bytes. */
export async function planFixtureActiveCommand(frame:ContactFrame,text:string,intent:unknown) {
  try {
    const command:unknown=structuredClone(intent);
    const before=await readFixtureActive(frame,text);
    if (!before || !Number.isSafeInteger(before.value.revision+1)) return null;
    const {state,catalog,commands}=before.replay;
    const added=dispatch(state,command,catalog);
    if (!added.ok || added.state.outcome!=='ongoing' || added.state.commandCount!==state.commandCount+1) return null;
    const {slot,mapId,seed}=frame.descriptor;
    const active=await encodeClassFeatL10PlaytestActive({
      origin:frame.origin,encounter:{slot,mapId,seed},commands:[...commands,command as Command],active:added.state,
    },frame.descriptor);
    if (!active) return null;
    const value={...before.value,revision:before.value.revision+1,active};
    const next=canonical(value);
    if (next.length>DUNGEON_SAVE_MAX_BYTES || utf8Bytes(next)>DUNGEON_SAVE_MAX_BYTES) return null;
    return {text:next,revision:value.revision,digest:hashCanonical(next)} as const;
  } catch {return null;}
}

type ActiveProof=Readonly<{runId:string;seed:number;steps:readonly number[];contact:ContactCommand;expected:ActiveBoundary}>;

/** Only independently pinned current bytes issue a document-local owner. */
export async function inspectDisposableActive(request:ActiveProof) {
  if (!onDisposablePage()) return null;
  let supplied:ActiveProof;
  try {supplied=structuredClone(request);} catch {return null;}
  if (!hasShape(supplied,['runId','seed','steps','contact','expected']) ||
      typeof supplied.runId!=='string' || !Array.isArray(supplied.steps) ||
      !hasShape(supplied.expected,['revision','digest']) || !Number.isSafeInteger(supplied.expected.revision) ||
      typeof supplied.expected.digest!=='string') return null;
  const {runId,seed,steps,contact,expected}=supplied;
  const ready=planFixtureReadyApproach(runId,seed,steps);
  const frame=ready && await planFixtureContact(ready,contact);
  if (!frame) return null;
  const text=await new Promise<string|null>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      try {
        const storage=window.localStorage;
        const primary=storage.getItem(DUNGEON_KEYS.primary);
        resolve(primary!==null && onlyPrimary(storage,primary) ? primary:null);
      } catch {resolve(null);}
    },()=>resolve(null),{waitForPrimary:false});
  });
  if (!text || text.length>DUNGEON_SAVE_MAX_BYTES || utf8Bytes(text)>DUNGEON_SAVE_MAX_BYTES ||
      hashCanonical(text)!==expected.digest) return null;
  const decoded=await readFixtureActive(frame,text);
  if (!decoded || decoded.value.revision!==expected.revision) return null;
  return new Promise<{owner:ActiveOwner;state:typeof decoded.replay.state;commands:typeof decoded.replay.commands}|null>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      try {
        if (!onlyPrimary(window.localStorage,text)) return resolve(null);
        const owner=Object.freeze({revision:expected.revision,digest:expected.digest});
        activeOwners.set(owner,{frame,text});
        resolve({owner,state:decoded.replay.state,commands:decoded.replay.commands});
      } catch {resolve(null);}
    },()=>resolve(null),{waitForPrimary:false});
  });
}

export async function commitDisposableActiveCommand(enabled:boolean,owner:ActiveOwner,intent:unknown) {
  if (enabled!==true || !onDisposablePage()) return 'closed';
  const issued=activeOwners.get(owner);
  if (!issued) return 'closed';
  const planned=await planFixtureActiveCommand(issued.frame,issued.text,intent);
  return planned ? publishDisposableActive(owner,issued,planned.text):'invalid';
}

function publishDisposableActive(owner:ActiveOwner,issued:{frame:ContactFrame;text:string},next:string) {
  return new Promise<'committed'|'stale'|'unavailable'|'uncertain'>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      let attempted=false;
      try {
        const storage=window.localStorage;
        if (activeOwners.get(owner)!==issued || !onlyPrimary(storage,issued.text)) return resolve('stale');
        attempted=true;
        storage.setItem(DUNGEON_KEYS.primary,next);
        activeOwners.delete(owner);
        resolve(onlyPrimary(storage,next)?'committed':'uncertain');
      } catch {
        if (attempted) activeOwners.delete(owner);
        resolve(attempted?'uncertain':'unavailable');
      }
    },()=>resolve('unavailable'),{waitForPrimary:false});
  });
}

/** Test setup: an independently recorded legal prefix, never an edited battle. */
export async function planFixtureTerminalSource(frame:ContactFrame,commands:readonly Command[]) {
  const initial=await readFixtureActive(frame,frame.text);
  if (!initial) return null;
  const {catalog,state}=initial.replay;
  const replay=replayCommandSequence(state,commands,catalog);
  if (!replay.ok || replay.state.outcome!=='ongoing') return null;
  const {slot,mapId,seed}=frame.descriptor;
  const active=await encodeClassFeatL10PlaytestActive({origin:frame.origin,encounter:{slot,mapId,seed},
    commands,active:replay.state},frame.descriptor);
  if (!active) return null;
  const revision=frame.value.revision+commands.length;
  const text=canonical({...frame.value,revision,active});
  return {text,revision,digest:hashCanonical(text)};
}

/** Dispatch the final command against an exact restored active record.
 * The contact loot, inventory settlement and eligible XP use existing rules. */
async function planFixtureTerminal(frame:ContactFrame,text:string,intent:unknown,outcome:'playerWin'|'playerLoss') {
  try {
    const command:unknown=structuredClone(intent);
    const source=await readFixtureActive(frame,text);
    const prior=decodeClassFeatL10PlaytestSave(frame.origin);
    if (!source || !prior || !Number.isSafeInteger(source.value.revision+1)) return null;
    const {state,catalog}=source.replay, applied=dispatch(state,command,catalog);
    if (!applied.ok || applied.state.outcome!==outcome || applied.state.commandCount!==state.commandCount+1) return null;
    const {world,party,pins}=prior, {entry}=source.value;
    const encounter=world.floors[world.depth-1].descriptor.encounters[entry.slot];
    const ownership=settleDraughts(world.ownership,applied.state.draughts);
    if (!encounter || !ownership) return null;
    const context={runId:world.id,revision:world.revision,mode:pins.policy.mode,policy:pins.policy.progression,
      party:party.map(({heroId,xp})=>({heroId,xp}))};
    const saved=decodeClassFeatSave(prior.featText,context);
    if (!saved.ok) return null;
    if (outcome==='playerLoss') {
      const revision=source.value.revision+1;
      // A defeat never marks contact as cleared or creates an award/loot.
      // Preserve the ready origin's floors; no active contact remains there.
      const fallen=party.map(hero=>({...hero,hp:0}));
      const feats=encodeClassFeatSave(saved.ledgers,{...context,revision});
      const next=feats.ok && encodeClassFeatL10PlaytestSave({pins,party:fallen,featText:feats.text,
        world:{...world,ownership,revision,phase:'defeat'}});
      return next ? {text:next,revision,digest:hashCanonical(next)}:null;
    }
    const ledgers=[], recovered=[];
    for(const [index,hero] of party.entries()){
      const hp=applied.state.units.find(u=>u.side==='player' && u.defId===hero.heroId)?.hp??0;
      const before=projectClassFeatHero(hero,hero.heroId,dungeonContent.catalog);
      const award=awardClassFeatXp(saved.ledgers[index],HERO_PROGRESSION.awards[encounter.selection.kind],hp>0);
      if (!before || !award.ok) return null;
      const after=projectClassFeatHero({heroId:hero.heroId,xp:award.ledger.xp,hp},hero.heroId,dungeonContent.catalog);
      if (!after) return null;
      ledgers.push(award.ledger);
      recovered.push({heroId:hero.heroId,xp:after.xp,hp:hp===0?0:after.level>before.level?after.maxHp:hp+Math.ceil((after.maxHp-hp)/4)});
    }
    const revision=source.value.revision+1;
    const feats=encodeClassFeatSave(ledgers,{...context,revision,party:recovered.map(({heroId,xp})=>({heroId,xp}))});
    // Real contact victory returns to the overworld with one ground-loot record.
    const next=feats.ok && encodeClassFeatL10PlaytestSave({pins,party:recovered,featText:feats.text,
      world:{...world,...planDungeonContactVictory(world,entry),ownership,revision}});
    return next ? {text:next,revision,digest:hashCanonical(next)}:null;
  } catch {return null;}
}

export const planFixtureVictory=(frame:ContactFrame,text:string,intent:unknown)=>planFixtureTerminal(frame,text,intent,'playerWin');
export const planFixtureDefeat=(frame:ContactFrame,text:string,intent:unknown)=>planFixtureTerminal(frame,text,intent,'playerLoss');

async function commitDisposableTerminal(enabled:boolean,owner:ActiveOwner,intent:unknown,outcome:'playerWin'|'playerLoss') {
  if (enabled!==true || !onDisposablePage()) return 'closed';
  const issued=activeOwners.get(owner);
  if (!issued) return 'closed';
  const planned=await planFixtureTerminal(issued.frame,issued.text,intent,outcome);
  return planned ? publishDisposableActive(owner,issued,planned.text):'invalid';
}

export const commitDisposableVictory=(enabled:boolean,owner:ActiveOwner,intent:unknown)=>
  commitDisposableTerminal(enabled,owner,intent,'playerWin');
export const commitDisposableDefeat=(enabled:boolean,owner:ActiveOwner,intent:unknown)=>
  commitDisposableTerminal(enabled,owner,intent,'playerLoss');

async function inspectDisposableTerminal(runId:string,expected:ActiveBoundary,phase:'ready'|'defeat') {
  if (!onDisposablePage()) return null;
  const {revision,digest}=expected;
  return new Promise<ReturnType<typeof decodeClassFeatL10PlaytestSave>>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      try {
        const storage=window.localStorage,text=storage.getItem(DUNGEON_KEYS.primary);
        if (!text || !onlyPrimary(storage,text) || text.length>DUNGEON_SAVE_MAX_BYTES ||
            utf8Bytes(text)>DUNGEON_SAVE_MAX_BYTES || hashCanonical(text)!==digest) return resolve(null);
        const save=decodeClassFeatL10PlaytestSave(text);
        resolve(save?.world.phase===phase && save.world.id===runId && save.world.revision===revision ? save:null);
      } catch {resolve(null);}
    },()=>resolve(null),{waitForPrimary:false});
  });
}

export const inspectDisposableVictory=(runId:string,expected:ActiveBoundary)=>inspectDisposableTerminal(runId,expected,'ready');
export const inspectDisposableDefeat=(runId:string,expected:ActiveBoundary)=>inspectDisposableTerminal(runId,expected,'defeat');


/** The caller holds both writer locks through the choice and readback.
 * The isolated witness can only replace the exact reviewed ready bytes. */
export async function planFixtureChoice(reviewed:Ready, request:unknown) {
  const save=decodeClassFeatL10PlaytestSave(reviewed.text);
  if (!save || save.world.phase!=='ready' || save.world.revision!==reviewed.revision) return null;
  const {world,party,pins,featText}=save;
  const context={mode:pins.policy.mode,policy:pins.policy.progression,runId:world.id,revision:world.revision,
    party:party.map(({heroId,xp})=>({heroId,xp}))};
  const read=decodeClassFeatSave(featText,context);
  if (!read.ok) return null;
  const checkpoint=hashCanonical(reviewed.text);
  let next:Ready|null=null;
  const result=await commitClassFeatChoice({
    read:async()=>({context,checkpoint,featText,phase:'ready',hasActiveBattle:false}),
    admitOption:(_,hero,id)=>{
      const ledger=read.ledgers.find(row=>row.heroId===hero);
      const view=ledger && classFeatL10PlaytestOffers(pins.policy,ledger);
      return view?.offer?.options.some(option=>option.id===id) ? 'admitted':'inactive';
    },
    compareAndSwap:async(expected,patch)=>{
      if (expected!==checkpoint || patch.revision!==world.revision+1) return 'stale';
      const text=encodeClassFeatL10PlaytestSave({...save,world:{...world,revision:patch.revision},featText:patch.featText});
      if (!text) return 'failed';
      next={text,revision:patch.revision};
      return 'committed';
    },
  },request);
  return result.ok ? next as Ready|null:null;
}

export async function confirmDisposableChoice(expected:ActiveBoundary,request:unknown) {
  if (!onDisposablePage()) return 'closed';
  const {revision,digest}=expected;
  const intent=structuredClone(request);
  return new Promise<string>(resolve=>{
    serializeBrowserDungeonWrite(async()=>{
      let attempted=false;
      try {
        const storage=window.localStorage,text=storage.getItem(DUNGEON_KEYS.primary);
        if (!text || !onlyPrimary(storage,text) || hashCanonical(text)!==digest) return resolve('stale');
        const next=await planFixtureChoice({text,revision},intent);
        if (!next) return resolve('invalid');
        if (!onlyPrimary(storage,text)) return resolve('stale');
        attempted=true;
        storage.setItem(DUNGEON_KEYS.primary,next.text);
        resolve(onlyPrimary(storage,next.text)?'committed':'uncertain');
      } catch { resolve(attempted?'uncertain':'unavailable'); }
    },()=>resolve('unavailable'),{waitForPrimary:false});
  });
}
