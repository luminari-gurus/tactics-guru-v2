import type { DungeonSession } from '../app/DungeonSession';
import { MATERIAL_DEFINITIONS } from '../content/craftingMaterials';
import { materialQuantity, type AccountInventory } from '../domain/accountInventory';
import { materialPrice, quoteTrade, type MaterialTrade } from '../domain/materialTrade';
import type { BattleDialogs } from './dialogs';

type Shop = NonNullable<ReturnType<DungeonSession['materialShop']>>;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export async function showShop(dialogs: BattleDialogs, launcher: HTMLButtonElement, visit: () => Promise<Shop | null>) {
  const body = el('div'), balance = el('p'), trade = el('div'), status = el('p', 'Checking your supplies…');
  body.id = 'dungeon-shop-view';
  status.setAttribute('role', 'status');
  const label = el('label', 'Material');
  const select = el('select');
  label.htmlFor = select.id = 'shop-material';
  trade.className = 'shop-actions';
  body.append(balance, label, select, trade, status);
  let pending = false;
  const close = () => body.remove();
  dialogs.showChoices('Material shop', body, [{ id: 'shop-close', label: 'Close', run: close }], close, {
    returnFocus: () => launcher, canCancel: () => !pending,
    focusCycle: controls => select.disabled ? controls : [select, ...controls],
  });
  const alive = () => dialogs.open && body.isConnected;
  const exit = dialogs.element.querySelector<HTMLButtonElement>('#shop-close')!;
  const unavailable = (message: string) => {
    balance.textContent = '';
    label.hidden = select.hidden = true;
    select.disabled = true;
    trade.replaceChildren();
    status.textContent = message;
    exit.focus();
  };
  select.disabled = true;
  const shop = await visit().catch(() => null);
  if (!alive()) return;
  const loaded = await shop?.load().catch(() => null);
  if (!alive()) return;
  if (!shop || !loaded) return unavailable('Trading needs a saved dungeon and an available account inventory. Check Materials and reopen the shop.');
  let inventory: AccountInventory = loaded;
  // Lead with supplies the player can sell. Keep the order fixed throughout this visit.
  const stock = [...MATERIAL_DEFINITIONS].sort((a,b) =>
    Number(!!materialQuantity(inventory, b.id)) - Number(!!materialQuantity(inventory, a.id)) ||
    a.label.localeCompare(b.label));
  select.append(...stock.map(item => new Option(item.label, item.id)));
  select.disabled = false;
  function render(message = 'Silver and materials stay with your account when this run ends.') {
    const item = stock[select.selectedIndex];
    const silver = inventory.wallet?.silver ?? 0;
    const count = materialQuantity(inventory, item.id);
    balance.textContent = `${silver} silver · ${count} / ${item.stackMax} owned`;
    status.textContent = message;
    trade.replaceChildren();
    for (const side of ['sell', 'buy'] as const) {
      const price = materialPrice(item.id, side);
      const sell = side === 'sell';
      const action = el('button', `${sell ? 'Sell' : 'Buy'} 1 · ${price} silver`);
      action.type = 'button';
      action.disabled = sell ? !count : silver < price || count >= item.stackMax;
      action.onclick = () => {
        const quote = quoteTrade(inventory, item.id, side);
        select.disabled = true;
        const confirm = el('button', sell ? 'Confirm sale' : 'Confirm purchase');
        const cancel = el('button', 'Cancel');
        confirm.type = cancel.type = 'button';
        status.textContent = `${sell ? 'Sell' : 'Buy'} 1 ${item.label} for ${price} silver? You’ll have ${silver + (sell ? price : -price)} silver left.`;
        trade.replaceChildren(cancel, confirm);
        cancel.onclick = () => { select.disabled = false; render(); select.focus(); };
        confirm.onclick = () => void commit(quote, item.label);
        cancel.focus();
      };
      trade.append(action);
    }
  }
  async function commit(quote: MaterialTrade, label: string) {
    if (pending || !shop || !alive()) return;
    pending = exit.disabled = true;
    trade.replaceChildren();
    status.textContent = 'Saving exchange…';
    const result = await shop.exchange(quote);
    pending = exit.disabled = false;
    if (!alive()) return;
    if (!result.ok) return unavailable(result.reason === 'uncertain'
      ? 'Could not confirm the exchange. Check your balance before trading again.'
      : 'This offer changed. Reopen the shop to check your supplies.');
    inventory = result.inventory;
    select.disabled = false;
    render(`${quote.side === 'sell' ? 'Sold' : 'Bought'} 1 ${label}.`);
    select.focus();
  }
  select.onchange = () => render();
  render();
  select.focus();
}
