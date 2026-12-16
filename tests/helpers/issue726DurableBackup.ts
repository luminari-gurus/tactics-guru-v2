// Disposable tagged backup witness. No fixture or application recovery writer.
import { decodeClassFeatL10PlaytestSave } from '../../src/domain/classFeatL10PlaytestSave';
import { hashCanonical } from '../../src/domain/contentIdentity';
import { DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from '../../src/domain/dungeonSaveEnvelope';
import { isDungeonEnded } from '../../src/persistence/dungeonEndReceipt';
import { DUNGEON_KEYS, serializeBrowserDungeonWrite } from '../../src/persistence/dungeonStorage';
import { onDisposablePage } from './issue726DurableReady';

type BackupBoundary=Readonly<{runId:string;seed:number;revision:number;digest:string}>;
type BackupReview=Readonly<BackupBoundary>;
type Observed=Readonly<{primary:string|null;backup:string}>;
const reviews=new WeakMap<BackupReview,Observed>();

/** Validate exact tagged ready evidence only. Neither legacy nor DEV is a
 * recovery fallback, and validation alone grants no permission to restore. */
export function validateFixtureBackup(text:string,expected:BackupBoundary) {
  if (typeof text!=='string' || text.length>DUNGEON_SAVE_MAX_BYTES || utf8Bytes(text)>DUNGEON_SAVE_MAX_BYTES ||
      hashCanonical(text)!==expected.digest) return false;
  const save=decodeClassFeatL10PlaytestSave(text);
  return save?.world.phase==='ready' && save.world.id===expected.runId &&
    save.world.seed===expected.seed && save.world.revision===expected.revision;
}

/** Review requires independently pinned expected backup bytes and both locks.
 * Other persisted records may indicate a pending, superseded or closed slot. */
export async function reviewDisposableBackup(expected:BackupBoundary) {
  if (!onDisposablePage()) return null;
  const claim=Object.freeze({...expected});
  return new Promise<BackupReview|null>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      try {
        const storage=window.localStorage, primary=storage.getItem(DUNGEON_KEYS.primary), backup=storage.getItem(DUNGEON_KEYS.backup);
        if (backup===null || isDungeonEnded(storage,claim.runId) || storage.length!==(primary===null?1:2) ||
            !validateFixtureBackup(backup,claim)) return resolve(null);
        reviews.set(claim,{primary,backup});
        resolve(claim);
      } catch {resolve(null);}
    },()=>resolve(null),{waitForPrimary:false});
  });
}

/** Exercise the locked recovery boundary without inventing tagged promotion.
 * Even an exact backup-only case has no authorized write in this contract. */
export async function attemptDisposableBackupRecovery(enabled:boolean,owner:BackupReview) {
  if (enabled!==true || !onDisposablePage()) return 'closed';
  const reviewed=reviews.get(owner);
  if (!reviewed) return 'closed';
  return new Promise<'ended'|'stale'|'primary-protected'|'unsupported'|'unavailable'>(resolve=>{
    serializeBrowserDungeonWrite(()=>{
      try {
        const storage=window.localStorage, primary=storage.getItem(DUNGEON_KEYS.primary), backup=storage.getItem(DUNGEON_KEYS.backup);
        if (isDungeonEnded(storage,owner.runId)) return resolve('ended');
        if (primary!==reviewed.primary || backup!==reviewed.backup ||
            storage.length!==(primary===null?1:2)) return resolve('stale');
        resolve(primary!==null?'primary-protected':'unsupported');
      } catch {resolve('unavailable');}
    },()=>resolve('unavailable'),{waitForPrimary:false});
  });
}
