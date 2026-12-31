import { MATERIAL_CATALOG } from '../content/craftingMaterials';
import { materialQuantity } from '../domain/accountInventory';
import { BIOMES } from '../map/biomes';
import type { AccountLoad, AccountReview, AccountStorage } from '../persistence/accountStorage';
import type { BattleDialogs } from './dialogs';
import { dungeonElement as el } from './dungeon';

const origins = [{ id: 'universal', label: 'Universal' }, ...BIOMES];
const materials = Object.values(MATERIAL_CATALOG);

type MaterialsSource = Pick<AccountStorage, 'load' | 'review' | 'recover'>;

function saveCopy({ primary, backup }: AccountReview) {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ primary, backup }, null, 2)], { type: 'application/json' }));
  const link = el('a');
  link.href = url;
  link.download = 'tactics-guru-materials.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function showMaterials(dialogs: BattleDialogs, launcher: HTMLButtonElement, storage: MaterialsSource | null) {
  const body = el('div'), views = el('div'), list = el('div'), status = el('p');
  body.id = 'dungeon-materials-view';
  views.className = 'materials-controls';
  status.setAttribute('role', 'status');
  list.tabIndex = 0;
  list.className = 'materials-list';
  list.setAttribute('role', 'region');
  body.append(views, list);

  let result: AccountLoad | undefined, review: AccountReview | null = null, problem = '';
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
    else if (!storage) status.textContent = 'Profile materials are unavailable. Reconnect and retry.';
    else if (!result.ok) status.textContent = result.reason === 'recoveryRequired'
      ? problem || 'Your saved materials cannot be read. Nothing has been changed.' : 'Material counts are unavailable. Reopen to retry.';
    else status.textContent = (result.from === 'backup' ? 'Showing backup. ' : '') +
      (result.inventory.materials.length ? `${result.inventory.materials.length} of ${materials.length} materials owned` : 'No materials owned yet.');

    if (owned && result?.ok && result.from === 'profile') {
      const summary = el('p', `Profile · ${owned.wallet?.silver ?? 0} silver · ${owned.progress?.xp ?? 0} crafting XP · ${owned.progress?.recipes.length ?? 0} recipes · ${owned.gear?.length ?? 0} stashed`);
      list.append(summary);
    }
    if (review) list.append(recovery(review));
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
  function recovery(reviewed: AccountReview) {
    const { replacement } = reviewed, section = el('section'), copy = el('button', 'Save a copy');
    section.className = 'materials-recovery';
    copy.onclick = () => saveCopy(reviewed);
    if (replacement === 'none') {
      section.append(el('p', 'Another version of the game saved them. Reload the page to get the latest version.'), copy);
      return section;
    }
    const replace = async () => {
      problem = '';
      try {
        const written = await storage!.recover(reviewed);
        if (!written.ok) problem = written.reason === 'changed' ? 'Your saved materials changed. Check them again.' : 'The change could not be saved. Try again.';
      } catch { problem = 'The change could not be saved. Try again.'; }
      await load();
      if (dialogs.open && body.isConnected) list.focus();
    };
    const restore = replacement === 'backup', start = el('button', restore ? 'Restore the previous copy' : 'Start empty');
    start.onclick = restore ? () => void replace() : () => {
      const yes = el('button', 'Yes, start empty'), no = el('button', 'Keep it');
      yes.className = 'tile-harm';
      yes.onclick = () => void replace();
      no.onclick = () => { render(); list.focus(); };
      section.replaceChildren(el('p', 'Start with no materials? This replaces the unreadable save for good. Save a copy first if you may need it.'), copy, yes, no);
      no.focus();
    };
    section.append(el('p', restore ? 'The previous copy is readable. The most recent pickup may be missing from it.' : 'There is no readable copy.'), copy, start);
    return section;
  }
  async function load() {
    review = null;
    try {
      result = storage ? await storage.load() : { ok: false, reason: 'unavailable' };
      if (storage && !result.ok && result.reason === 'recoveryRequired') review = await storage.review();
    } catch {
      result = { ok: false, reason: 'unavailable' };
    }
    if (dialogs.open && body.isConnected) render();
  }
  inventory.onclick = () => { all = false; render(); };
  codex.onclick = () => { all = true; render(); };
  render();
  const close = () => body.remove();
  dialogs.showChoices('Materials', body, [{ id: 'materials-close', label: 'Close', run: close }], close, {
    returnFocus: () => launcher,
    focusCycle: controls => [inventory, codex, list, ...controls.slice(2)],
  });
  await load();
}
