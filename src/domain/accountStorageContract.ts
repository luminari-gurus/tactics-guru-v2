import type { AccountInventory } from './accountInventory.ts';

/**
 * Account-level crafting storage (#889). Callers only see this interface, so the local and
 * profile providers share the same result and mutation contract.
 */
export type AccountStorageSource = 'local' | 'isolated' | 'profile';
export type AccountLoad = { readonly ok: true; readonly inventory: AccountInventory; readonly from: 'primary' | 'backup' | 'empty' | 'profile' }
  | { readonly ok: false; readonly reason: 'unavailable' | 'recoveryRequired' };
export type AccountWrite = { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unavailable' | 'recoveryRequired' | 'invalid' | 'changed' | 'uncertain' };
export interface AccountStorage {
  readonly source: AccountStorageSource;
  load(): Promise<AccountLoad>;
  /** Read-modify-write under the provider's lock. `update` must be pure; returning the same value writes nothing.
   * An uncertain result may have committed: reload and reconcile before retrying a non-idempotent update. */
  mutate(update: (inventory: AccountInventory) => AccountInventory): Promise<AccountWrite>;
  /** After `recoveryRequired`: what is stored, and what replacing it would leave. Null when nothing can be read. */
  review(): Promise<AccountReview | null>;
  /** Replace the main copy that was reviewed with the valid backup, or with an empty account when there is none. */
  recover(reviewed: AccountReview): Promise<AccountWrite>;
}
export interface AccountReview {
  readonly primary: string | null;
  readonly backup: string | null;
  /** `none` when another version of the game wrote a copy: it may be newer, so it must not be replaced. */
  readonly replacement: 'backup' | 'empty' | 'none';
}
