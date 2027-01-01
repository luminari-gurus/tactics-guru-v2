import type { DungeonSession } from '../app/DungeonSession';
import { MATERIAL_CATALOG } from '../content/craftingMaterials';
import { classGearCatalog } from '../content/items';
import { starterRecipes, type StarterRecipe } from '../content/recipes';
import { materialQuantity } from '../domain/accountInventory';
import { grantCraft } from '../domain/crafting';
import type { BattleDialogs } from './dialogs';

type Visit = NonNullable<ReturnType<DungeonSession['workshop']>>;
function itemLabel(recipe: StarterRecipe, success: boolean) {
  const entry = starterRecipes[recipe], item = classGearCatalog[entry.itemId].label;
  const output = success ? entry.success : entry.fallback;
  if (output.rarity) return (output.rarity === 'rare' ? 'Rare ' : 'Common ') + item;
  return output.quantity === 1 ? '1 ' + item : output.quantity + ' ' + item + 's';
}

export async function showWorkshop(dialogs: BattleDialogs, session: DungeonSession) {
  const body = document.createElement('div'), status = document.createElement('p');
  body.id = 'dungeon-workshop-view';
  status.setAttribute('role', 'status');
  status.textContent = 'Checking materials…';
  body.append(status);
  let pending = false;
  dialogs.showChoices('Workshop', body, [{ id: 'workshop-close', label: 'Close', run: () => {} }], () => {}, {
    canCancel: () => !pending,
    returnFocus: () => document.querySelector<HTMLElement>('#dungeon-workshop') ?? document.querySelector<HTMLElement>('#dungeon-map'),
  });
  const close = dialogs.element.querySelector<HTMLButtonElement>('#workshop-close')!;
  const alive = () => dialogs.open && body.isConnected;
  const finish = (text: string) => {
    pending = close.disabled = false;
    body.replaceChildren(status);
    status.textContent = text;
    close.focus();
  };
  function resultText(result: Awaited<ReturnType<Visit['craft']>>) {
    if (result?.ok) return (result.recovered ? 'Recovered your paid order. ' :
      result.result.success ? 'Craft succeeded. ' : 'The craft fell short. ') + 'Received ' + itemLabel(result.recipe, result.result.success) + '.';
    if (result?.reason === 'capacity') return 'Free space in your pack and reopen the workshop.';
    if (result?.reason === 'pending' || result?.reason === 'uncertain')
      return 'Could not confirm delivery. Continue this dungeon or reopen the workshop to check your paid order.';
    return 'Craft unavailable. Check your supplies and save, then reopen the workshop.';
  }
  const button = (label: string) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    return node;
  };
  await session.flushPlaytime();
  if (!alive()) return;
  const recovered = await session.recoverCraft();
  if (!alive()) return;
  if (recovered) return finish(resultText(recovered));
  const visit = session.workshop();
  const inventory = await visit?.load().catch(() => null);
  if (!alive()) return;
  if (!visit || !inventory) return finish('Check your saved dungeon and Materials before crafting.');
  const state = session.snapshot;
  const cards = document.createElement('div');
  status.textContent = 'Choose a recipe. Materials shown as owned / needed.';
  body.append(cards);
  for (const id of Object.keys(starterRecipes) as StarterRecipe[]) {
    const recipe = starterRecipes[id], label = classGearCatalog[recipe.itemId].label;
    const costs = recipe.costs.map(cost => ({ ...cost, owned: materialQuantity(inventory, cost.materialId) }));
    const card = document.createElement('section'), needs = document.createElement('p'), odds = document.createElement('p');
    const review = button(label);
    needs.textContent = costs.map(c => MATERIAL_CATALOG[c.materialId].label + ' ' + c.owned + ' / ' + c.quantity).join(' · ');
    odds.textContent = recipe.chance + '% for ' + itemLabel(id, true) + '. Otherwise ' + itemLabel(id, false) + '.';
    const reason = costs.some(c => c.owned < c.quantity) ? 'Missing materials.' :
      !grantCraft(state, id, false) ? 'Make room for either outcome.' : '';
    review.disabled = !!reason;
    if (reason) needs.append(' ' + reason);
    card.append(review, needs, odds);
    cards.append(card);
    review.onclick = () => {
      const cancel = button('Cancel'), confirm = button('Confirm craft');
      status.textContent = 'Craft ' + label + '? Both outcomes use all listed materials.';
      body.replaceChildren(status, needs, odds, cancel, confirm);
      cancel.onclick = () => {
        card.append(needs, odds);
        status.textContent = 'Choose a recipe. Materials shown as owned / needed.';
        body.replaceChildren(status, cards);
        review.focus();
      };
      confirm.onclick = async () => {
        if (pending || !alive()) return;
        pending = close.disabled = cancel.disabled = confirm.disabled = true;
        status.textContent = 'Crafting…';
        const result = await visit.craft(id).catch(() => null);
        if (alive()) finish(resultText(result));
      };
      cancel.focus();
    };
  }
  (cards.querySelector<HTMLButtonElement>('button:enabled') ?? close).focus();
}
