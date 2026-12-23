import { MATERIAL_CATALOG } from '../content/craftingMaterials';
import { materialQuantity } from '../domain/accountInventory';
import { BIOMES } from '../map/biomes';
import type { AccountLoad, AccountStorage } from '../persistence/accountStorage';
import type { BattleDialogs } from './dialogs';
import { dungeonElement as el } from './dungeon';

const origins = [{ id: 'universal', label: 'Universal' }, ...BIOMES];
const materials = Object.values(MATERIAL_CATALOG);

export async function showMaterials(dialogs: BattleDialogs, launcher: HTMLButtonElement, storage: Pick<AccountStorage, 'load'> | null) {
  const body = el('div'), views = el('div'), list = el('div'), status = el('p');
  body.id = 'dungeon-materials-view';
  views.className = 'materials-controls';
  status.setAttribute('role', 'status');
  list.tabIndex = 0;
  list.className = 'materials-list';
  list.setAttribute('role', 'region');
  body.append(views, list);

  let result: AccountLoad | undefined;
  const inventory = el('button', 'Inventory'), codex = el('button', 'Codex');
  views.append(inventory, codex);
  let all = false;
  function render() {
    inventory.setAttribute('aria-pressed', String(!all));
    codex.setAttribute('aria-pressed', String(all));
    list.setAttribute('aria-label', all ? 'Codex' : 'Inventory');
    list.replaceChildren(status);
    list.scrollTop = 0;
    const owned = result?.ok ? result.inventory : null;
    if (!result) status.textContent = 'Loading materials…';
    else if (!storage) status.textContent = 'Leaderboard materials are not available yet.';
    else if (!result.ok) status.textContent = result.reason === 'recoveryRequired'
      ? 'Your materials need recovery. No changes were made.' : 'Material counts are unavailable. Reopen to retry.';
    else status.textContent = (result.from === 'backup' ? 'Showing backup. ' : '') +
      (result.inventory.materials.length ? `${result.inventory.materials.length} of ${materials.length} materials owned` : 'No materials owned yet.');

    for (const origin of origins) {
      const group = materials.filter(item => item.origin === origin.id);
      const weights = group.map(item => item.rarityWeight);
      const rows = el('ul');
      for (const item of group) {
        const count = owned && materialQuantity(owned, item.id);
        if (!all && !count) continue;
        // Weights are relative within an origin, not absolute drop percentages.
        const rarity = item.rarityWeight === Math.max(...weights) ? 'Common'
          : item.rarityWeight === Math.min(...weights) ? 'Rare' : 'Uncommon';
        const row = el('li'), label = el('span', item.label);
        const ownership = count === null ? 'Unknown' : count ? 'Owned' : 'Not owned';
        label.append(el('small', `${rarity} · ${ownership}`));
        row.append(label, el('strong', `${count ?? '—'} / ${item.stackMax}`));
        rows.append(row);
      }
      if (rows.children.length) {
        const section = el('section'), heading = el('h3', origin.label);
        heading.id = `materials-${origin.id}`;
        rows.setAttribute('aria-labelledby', heading.id);
        section.append(heading, rows);
        list.append(section);
      }
    }
  }
  inventory.onclick = () => { all = false; render(); };
  codex.onclick = () => { all = true; render(); };
  render();
  const close = () => body.remove();
  dialogs.showChoices('Materials', body, [{ id: 'materials-close', label: 'Close', run: close }], close, {
    returnFocus: () => launcher,
    focusCycle: controls => [inventory, codex, list, ...controls.slice(2)],
  });
  try {
    result = storage ? await storage.load() : { ok: false, reason: 'unavailable' };
  } catch {
    result = { ok: false, reason: 'unavailable' };
  }
  if (dialogs.open && body.isConnected) render();
}
