import type { ShopBalance } from '../../domain/shopBalance';
import type { VerifiedSession } from './session';

/** What the store and API need from an explicitly composed shop ledger. The ledger itself
 * shares browser modules, so importing its types here would pull them into the D1 candidate. */
export interface AttemptShops {
  expire(now: number): void;
  pin(runId: string): ShopBalance;
  opening(runId: string): ShopBalance | null;
  forSession(session: VerifiedSession, runId: string): {
    readonly busy: boolean;
    recover(): {
      readonly admission: { readonly playerId: string };
      readonly commands: readonly { readonly type: string }[];
      readonly balance: ShopBalance;
    } | null;
    acceptsFinish(text: string): boolean;
    exchange(text: string): Promise<{ readonly ok: true; readonly balance: ShopBalance } | { readonly ok: false; readonly reason: string }>;
  };
}
