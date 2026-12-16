// Browser witness only. No application import, route or storage-provider seam.
import { CLASS_FEAT_L10_PLAYTEST_SAVE_PINS, decodeClassFeatL10PlaytestSave,
  encodeClassFeatL10PlaytestSave } from '../../src/domain/classFeatL10PlaytestSave';
import { hashCanonical } from '../../src/domain/contentIdentity';
import { freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';

const page='/tests/fixtures/saves/issue-726/durable-ready.html';
declare const __TG_DURABLE_READY_FIXTURE__: boolean;
export function onDisposablePage() {
  return import.meta.env.DEV===true && typeof __TG_DURABLE_READY_FIXTURE__!=='undefined' &&
    __TG_DURABLE_READY_FIXTURE__===true && typeof location!=='undefined' && location.hostname==='127.0.0.1' && location.pathname===page;
}

export function planFreshReady(runId:string,seed:number) {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(runId) || !Number.isInteger(seed) || seed<0 || seed>0xffffffff) return null;
  const fresh=freshLocalDungeonFeatSnapshot(runId,seed);
  const text=encodeClassFeatL10PlaytestSave({...fresh,pins:CLASS_FEAT_L10_PLAYTEST_SAVE_PINS});
  return text===null ? null : Object.freeze({text,digest:hashCanonical(text),runId,seed,revision:0});
}

type Start='committed'|'closed'|'occupied'|'unavailable'|'uncertain';

/** One primary write on a literally empty fixture origin. No deletion,
 * rotation, metadata writes, or reuse of a supplied save. */
export async function enrollDisposableReady(enabled:boolean,runId:string,seed:number):Promise<Start> {
  if (enabled!==true || !onDisposablePage()) return 'closed';
  const planned=planFreshReady(runId,seed);
  if (!planned) return 'closed';
  return new Promise(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      let attempted=false;
      try {
        const storage=window.localStorage;
        const initialSize=storage.length;
        if (initialSize!==0) return resolve('occupied'); // Includes all backups, pending/ended/replacement records.
        attempted=true;
        storage.setItem(DUNGEON_KEYS.primary,planned.text);
        resolve(storage.length===1 && storage.getItem(DUNGEON_KEYS.primary)===planned.text?'committed':'uncertain');
      } catch {resolve(attempted?'uncertain':'unavailable');}
    },()=>resolve('unavailable'),{waitForPrimary:false});
  });
}

/** An independent expected start is supplied by the fixture, never derived
 * from slot bytes. Revision 0 is persisted in the v2 ready envelope. */
export async function inspectDisposableReady(runId:string,seed:number) {
  if (!onDisposablePage()) return null;
  const planned=planFreshReady(runId,seed);
  if (!planned) return null;
  return new Promise<typeof planned|null>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      try {
        const storage=window.localStorage, text=storage.getItem(DUNGEON_KEYS.primary);
        if (storage.length!==1 || text!==planned.text) return resolve(null);
        const decoded=decodeClassFeatL10PlaytestSave(text);
        resolve(decoded?.world.phase==='ready' && decoded.world.revision===planned.revision ? planned:null);
      } catch {resolve(null);}
    },()=>resolve(null),{waitForPrimary:false});
  });
}
