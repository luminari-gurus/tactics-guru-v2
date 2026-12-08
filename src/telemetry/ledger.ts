import type { Properties } from './telemetry';

export const BOUNDARY_LEDGER_SIZE = 256;
/**
 * Bounded per-tab ledger of hashed boundary keys. Raw keys are never stored. Returns
 * `once(key)`, which is true only the first time a key is seen; the oldest entries
 * are evicted beyond the bound.
 */
export function boundaryLedger(initial: Iterable<string> = [], persist?: (hashes: string[]) => void) {
  const hashes = new Set(initial);
  return (key: string) => {
    let a = 2166136261, b = 5381;
    for (const char of key) { a = Math.imul(a ^ char.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ char.charCodeAt(0); }
    const hash = [a, b].map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
    if (hashes.has(hash)) return false;
    hashes.add(hash);
    if (hashes.size > BOUNDARY_LEDGER_SIZE) hashes.delete(hashes.values().next().value!);
    try { persist?.([...hashes]); } catch { /* Nonfatal. */ }
    return true;
  };
}
/**
 * Choose what to send for a keyed event: its properties the first time, the
 * `duplicate` properties (sent unkeyed) on a repeat when given, otherwise nothing.
 */
export function resolveKeyedEvent(once: (key: string) => boolean, name: string, properties: Properties, key?: string, duplicate?: Properties) {
  if (!key || once(name + ':' + key)) return properties;
  return duplicate ?? null;
}
