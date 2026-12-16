import { decodeClassFeatL10PlaytestSave, encodeClassFeatL10PlaytestSave } from '../../src/domain/classFeatL10PlaytestSave';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { encodeClassFeatL10PlaytestActive } from '../../src/domain/classFeatL10PlaytestActive';
import { issueL10PlaytestCatalogProof } from '../../src/domain/classFeatL10PlaytestScope';
import { canonical, hashCanonical } from '../../src/domain/contentIdentity';
import { planDungeonReadyStep, type ExplorationCommand } from '../../src/domain/dungeon';
import { DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';
import { onDisposablePage, planFreshReady } from './issue726DurableReady';

type Ready=Readonly<{text:string;revision:number}>;
type ContactCommand=Readonly<ExplorationCommand>;
const owners=new WeakSet<Ready>();

/** Test setup only: derive a pre-contact ready checkpoint from actual ready
 * steps. Staging these bytes is not a new durable overworld move writer. */
export function planFixtureReadyApproach(runId:string,seed:number,steps:readonly number[]):Ready|null {
  const fresh=planFreshReady(runId,seed);
  const read=fresh && decodeClassFeatL10PlaytestSave(fresh.text);
  if (!read || steps.length>128) return null;
  const {party,pins}=read;
  let world=read.world;
  for(const destination of steps) {
    const step=planDungeonReadyStep(world,{id:world.id,depth:world.depth,revision:world.revision,destination});
    if (!step.ok || step.kind!=='walk') return null;
    world={...world,...step.patch,revision:world.revision+1};
  }
  const context={mode:pins.policy.mode,policy:pins.policy.progression,runId,revision:0,party:party.map(({heroId,xp})=>({heroId,xp}))};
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
  return {text:canonical(value),value,initial} as const;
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
