// Private harness for the normal account factory and both account panels.
import { createPlayerAccount } from '../../src/accounts/playerAccount';
import { consumeAccountCallback } from '../../src/accounts/links';
import { mountPlayerAccount } from '../../src/ui/playerAccount';

export async function mountLocalAccounts(container: HTMLElement, enabled = false) {
  if (!enabled || location.origin !== 'https://game.invalid' || location.pathname !== '/') return;
  const account = createPlayerAccount(true);
  if (!account) return;
  const callback = consumeAccountCallback();
  await account.ready();
  const close = mountPlayerAccount(container, account, callback ?? undefined);
  const manage = mountPlayerAccount(container, account, undefined, undefined, true);
  return () => {
    close();
    manage();
  };
}

// Only the private harness includes this entry and supplies the opt-in container.
const root = document.querySelector<HTMLElement>('[data-local-d1-accounts]');
if (root) void mountLocalAccounts(root, true).catch(() => {
  root.textContent = 'Leaderboard sign-in is temporarily unavailable.';
});
