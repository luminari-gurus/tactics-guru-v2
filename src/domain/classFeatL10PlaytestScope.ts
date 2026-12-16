import type { ContentCatalog } from '../content/types';

export const L10_PLAYTEST_BATTLE_SCOPE='local-l10-playtest-executable-proof-v1';
const issued=new WeakSet<ContentCatalog>();

export function ownsL10PlaytestCatalog(catalog:ContentCatalog):boolean {
  return issued.has(catalog);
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
    issued.add(catalog);
    const battle=prepared.finish();
    if (battle) return battle;
  } catch {
    // A failed proof must not leave a usable capability.
  }
  if (catalog) issued.delete(catalog);
  return null;
}
