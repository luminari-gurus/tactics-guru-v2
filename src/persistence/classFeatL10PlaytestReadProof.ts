import { decodeClassFeatL10PlaytestActive } from '../domain/classFeatL10PlaytestActive';
import { decodeClassFeatL10PlaytestSave } from '../domain/classFeatL10PlaytestSave';
import { hashCanonical } from '../domain/contentIdentity';
import { DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from '../domain/dungeonSaveEnvelope';
import { hasShape } from '../domain/validation';
import { observeIsolatedDungeonPrimary } from './dungeonStorage';

const PIN=['runId','revision','cohort','rules','catalog'] as const;
const FULL=[...PIN,'checkpoint','slot','mapId','seed'] as const;

/** Staged isolated reader, not live admission or permission to mutate a run.
 * The caller must already know the exact primary bytes' digest independently
 * of the saved envelope; active revision here describes the encounter origin. */
export async function readIsolatedClassFeatL10Primary(owner:object,expected:unknown) {
  try {
    if (!hasShape(expected,['phase','primaryDigest','boundary']) ||
        !(expected.phase==='noncombat' || expected.phase==='active') ||
        typeof expected.primaryDigest!=='string' || !/^sha256:[a-f0-9]{64}$/.test(expected.primaryDigest) ||
        !hasShape(expected.boundary,expected.phase==='active'?FULL:PIN) ||
        typeof expected.boundary.runId!=='string') return null;
    const {phase,primaryDigest}=expected, boundary={...expected.boundary};
    const {runId}=expected.boundary;
    const text=await observeIsolatedDungeonPrimary(owner,runId);
    if (!text || text.length>DUNGEON_SAVE_MAX_BYTES || utf8Bytes(text)>DUNGEON_SAVE_MAX_BYTES ||
        hashCanonical(text)!==primaryDigest) return null;
    if (phase==='active') {
      const battle=await decodeClassFeatL10PlaytestActive(text,boundary);
      return battle && await observeIsolatedDungeonPrimary(owner,runId)===text ?
        {phase,battle} as const:null;
    }
    const save=decodeClassFeatL10PlaytestSave(text);
    return save && save.world.id===runId && save.world.revision===boundary.revision &&
      save.pins.cohort===boundary.cohort && save.pins.rules===boundary.rules && save.pins.catalog===boundary.catalog &&
      await observeIsolatedDungeonPrimary(owner,runId)===text ? {phase,save} as const:null;
  } catch {return null;}
}
