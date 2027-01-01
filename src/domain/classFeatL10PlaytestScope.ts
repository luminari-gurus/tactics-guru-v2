import type { ContentCatalog } from '../content/types';

export const L10_PLAYTEST_BATTLE_SCOPE='local-l10-playtest-executable-proof-v1';
type ProofEncounter = Readonly<{slot:number;mapId:string;seed:number}>;
const issued=new WeakMap<ContentCatalog,ProofEncounter>();

export function ownsL10PlaytestCatalog(catalog:ContentCatalog):boolean {
  return issued.has(catalog);
}

/** Unscoped battles retain their existing rules; proof catalogs are encounter-specific. */
export function permitsL10PlaytestBattle(catalog:ContentCatalog,mapId:unknown,seed:unknown):boolean {
  const encounter=issued.get(catalog);
  if (encounter) return encounter.mapId===mapId && encounter.seed===seed;
  const scope=(catalog as ContentCatalog & {readonly classFeatBattle?:{readonly version?:unknown}}).classFeatBattle;
  return !Object.hasOwn(catalog,'classFeatL10Playtest') && scope?.version!==L10_PLAYTEST_BATTLE_SCOPE;
}

/** Isolated proof only. No caller can register a raw or previously issued catalog. */
export async function issueL10PlaytestCatalogProof(request:unknown) {
  // Keep the executable composer off the dependency path of ordinary combat.
  let catalog:ContentCatalog|undefined;
  try {
    const {prepareL10PlaytestCatalogProof}=await import('./classFeatL10PlaytestExecutable');
    const prepared=prepareL10PlaytestCatalogProof(request);
    if (!prepared) return null;
    catalog=prepared.catalog;
    issued.set(catalog,Object.freeze({...prepared.encounter}));
    const battle=prepared.finish();
    if (battle) return battle;
  } catch {
    // A failed proof must not leave a usable capability.
  }
  if (catalog) issued.delete(catalog);
  return null;
}

/** A separate issuer revalidates the exact authored preparation. Never accept a
 * caller-provided roster, catalog or arbitrary encounter descriptor here. */
export async function issueShortFeatEncounter(text: string) {
  const { prepareShortFeatEncounter } = await import('./shortFeatJourney');
  const prepared = prepareShortFeatEncounter(text);
  if (!prepared) return null;
  const { catalog, mapId, seed } = prepared;
  issued.set(catalog, Object.freeze({ slot: prepared.index, mapId, seed }));
  try {
    const initial = prepared.finish();
    if (initial) return { initial, catalog, battlefield: prepared.battlefield };
  } catch { /* Discard the failed grant. */ }
  issued.delete(catalog);
  return null;
}
