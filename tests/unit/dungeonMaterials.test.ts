import { afterEach, expect, it, vi } from 'vitest';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';
import { MATERIAL_CATALOG } from '../../src/content/craftingMaterials';
import { BIOMES } from '../../src/map/biomes';
import { ACCOUNT_INVENTORY_KEYS, createIsolatedAccountStorage, createLocalAccountStorage, type AccountLoad } from '../../src/persistence/accountStorage';
import { BattleDialogs } from '../../src/ui/dialogs';
import { showMaterials } from '../../src/ui/dungeonMaterials';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const { document, body } = syntheticPartyDom();
  vi.stubGlobal('document', document);
  const dialogs = new BattleDialogs(() => {}, () => {});
  const launcher = document.createElement('button');
  body.append(launcher);
  const view = (name: string) => body.querySelectorAll('button').find(b => b.textContent === name)!.click();
  const open = (source: Parameters<typeof showMaterials>[2]) =>
    showMaterials(dialogs, launcher as unknown as HTMLButtonElement, source);
  return { body, dialogs, view, open };
}

it('keeps empty inventory distinct from the complete zero-owned codex', async () => {
  const { body, open, view } = setup();
  const isolated = createIsolatedAccountStorage();
  await open(isolated.storage);
  expect(body.textContent).toContain('No materials owned yet.');
  expect(body.querySelectorAll('li')).toHaveLength(0);
  view('Codex');
  expect(body.querySelectorAll('h3').map(h => h.textContent)).toEqual(['Universal', ...BIOMES.map(b => b.label)]);
  const rows = body.querySelectorAll('li');
  expect(rows).toHaveLength(Object.keys(MATERIAL_CATALOG).length);
  for (const row of rows) {
    expect(row.querySelector('small')?.textContent).toContain('Not owned');
    expect(row.querySelector('strong')?.textContent).toBe('0 / 99');
  }
  view('Inventory');
  expect(body.querySelectorAll('li')).toHaveLength(0);
  expect(isolated.inspectBytes().size).toBe(0);
});

it('shows every capped stack under its origin without writing or losing textual rarity', async () => {
  const { body, open, view } = setup();
  const materials = Object.values(MATERIAL_CATALOG).map(({id, stackMax}) => ({ materialId:id, quantity:stackMax }))
    .sort((a, b) => a.materialId < b.materialId ? -1 : 1);
  const isolated = createIsolatedAccountStorage({
    materials, dungeons: [{ id: 'codex', taken: { 'floor:1:node:0': [1] } }],
  });
  const before = isolated.inspectBytes();
  await open(isolated.storage);
  const rows = body.querySelectorAll('li');
  expect(rows).toHaveLength(materials.length);
  for (const row of rows) {
    expect(row.querySelector('small')?.textContent).toMatch(/^(Common|Uncommon|Rare) · Owned$/);
    expect(row.querySelector('strong')?.textContent).toBe('99 / 99');
  }
  const grassland = body.querySelectorAll('ul')[1].querySelectorAll('li');
  expect(grassland.find(row => row.textContent.includes('Golden Clover'))?.querySelector('small')?.textContent).toBe('Rare · Owned');
  view('Codex');
  expect(body.querySelectorAll('li').map(row => row.textContent)).toEqual(rows.map(row => row.textContent));
  expect(isolated.inspectBytes()).toEqual(before);
});

it('does not present a missing profile, rejected load or corrupt save as an empty account', async () => {
  const { body, open, view } = setup();
  const { storage: isolated } = createIsolatedAccountStorage();
  for (const storage of [null, { ...isolated, load: async () => { throw Error(); } },
    { ...isolated, load: async () => ({ ok: false, reason: 'recoveryRequired' } as const) }]) {
    await open(storage);
    expect(body.textContent).toMatch(/not available yet|unavailable|cannot be read/);
    view('Codex');
    expect(body.textContent).toContain('Unknown');
    expect(body.textContent).not.toContain('Not owned');
    view('Close');
  }
});

it('ignores a late load after dismissal and reopening with another inventory', async () => {
  const { body, open, dialogs } = setup();
  let finish!: (value: AccountLoad) => void;
  const pending = open({ ...createIsolatedAccountStorage().storage, load: () => new Promise(resolve => { finish = resolve; }) });
  dialogs.dismiss();
  await open(createIsolatedAccountStorage().storage);
  finish({ ok: true, from: 'profile', inventory: { dungeons: [], materials: [{ materialId: 'material:arcane-dust', quantity: 12 }] } });
  await pending;
  expect(body.textContent).toContain('No materials owned yet.');
  expect(body.textContent).not.toContain('Arcane Dust');
});

const damaged = (primary: string, backup?: string) => {
  const slots = new Map([[ACCOUNT_INVENTORY_KEYS.primary as string, primary], ...backup === undefined ? [] : [[ACCOUNT_INVENTORY_KEYS.backup, backup] as const]]);
  return { slots, storage: createLocalAccountStorage(() => ({ getItem: key => slots.get(key) ?? null,
    setItem: (key, text) => { slots.set(key, text); }, removeItem: key => { slots.delete(key); } }), async work => work()) };
};
const settled = () => new Promise(resolve => setTimeout(resolve));

it('restores the previous copy of a damaged save when asked', async () => {
  const { body, open, view } = setup(), good = createIsolatedAccountStorage({ dungeons: [], materials: [{ materialId: 'material:arcane-dust', quantity: 12 }] });
  const backup = good.inspectBytes().get(ACCOUNT_INVENTORY_KEYS.primary)!, { slots, storage } = damaged('broken', backup);
  await open(storage);
  expect(body.textContent).toContain('The most recent pickup may be missing');
  expect(slots.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe('broken');
  view('Restore the previous copy');
  await settled();
  expect(slots.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe(backup);
  expect(body.textContent).toContain('Arcane Dust');
  expect(body.textContent).not.toContain('Restore');
});

it('starts empty only after a confirmation, and only when there is no readable copy', async () => {
  const { body, open, view } = setup(), { slots, storage } = damaged('broken', 'also broken');
  await open(storage);
  view('Start empty');
  expect(slots.get(ACCOUNT_INVENTORY_KEYS.primary)).toBe('broken');
  view('Keep it');
  expect(body.textContent).toContain('Start empty');
  view('Start empty');
  view('Yes, start empty');
  await settled();
  expect(body.textContent).toContain('No materials owned yet.');
  expect((await storage.load()).ok).toBe(true);
});
