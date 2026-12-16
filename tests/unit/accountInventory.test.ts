import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BIOMES } from '../../src/map/biomes';
import { MATERIAL_BOUNDS, MATERIAL_CATALOG, MATERIAL_DEFINITIONS, isMaterialId, materialsForBiome, validateMaterialCatalog, type MaterialDef, type MaterialId } from '../../src/content/craftingMaterials';
import { ACCOUNT_INVENTORY_FORMAT, ACCOUNT_INVENTORY_MAX_CODE_UNITS, ACCOUNT_INVENTORY_SAVE_KIND, decodeAccountInventory, emptyAccountInventory, encodeAccountInventory,
  grantMaterials, materialQuantity, readAccountInventory, spendMaterials, type AccountInventory } from '../../src/domain/accountInventory';
import { hashJson } from '../../src/domain/contentIdentity';
import { freshDungeon, freshLocalDungeon } from '../../src/domain/dungeon';
import { emptyItemOwnership } from '../../src/domain/items';

const ore = 'material:quarry-iron-ore' as MaterialId, dust = 'material:arcane-dust' as MaterialId, reed = 'material:wetlands-bog-reed' as MaterialId;
const owned = (inventory: AccountInventory) => Object.fromEntries(inventory.materials.map(s => [s.materialId, s.quantity]));
const deepFreeze = <T>(value: T): T => { if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); } return value; };

describe('material catalog', () => {
  it('covers every biome with more than one rarity weight, plus universal materials, all capped at 99', () => {
    for (const biome of BIOMES) {
      const own = Object.values(MATERIAL_CATALOG).filter(m => m.origin === biome.id);
      expect(own.length, biome.id).toBeGreaterThan(1);
      expect(new Set(own.map(m => m.rarityWeight)).size, biome.id).toBeGreaterThan(1);
    }
    expect(Object.values(MATERIAL_CATALOG).some(m => m.origin === 'universal')).toBe(true);
    expect(Object.values(MATERIAL_CATALOG).every(m => m.stackMax === 99)).toBe(true);
    expect(materialsForBiome('quarry').map(m => m.origin)).toEqual(expect.arrayContaining(['quarry', 'universal']));
    expect(materialsForBiome('quarry').some(m => m.origin === 'forest')).toBe(false);
  });

  it('rejects duplicate ids, unknown biomes, stacks outside 1-99, and missing coverage', () => {
    const base = MATERIAL_DEFINITIONS;
    const errorsFor = (defs: readonly MaterialDef[]) => { const r = validateMaterialCatalog(defs); return r.ok ? [] : r.errors; };
    expect(validateMaterialCatalog(base).ok).toBe(true);
    expect(errorsFor([...base, base[0]])).toEqual(expect.arrayContaining([expect.stringContaining('duplicate id')]));
    expect(errorsFor([...base, { ...base[0], id: 'material:moon-rock', origin: 'moon' as never }]))
      .toEqual(expect.arrayContaining([expect.stringContaining('unknown biome')]));
    for (const stackMax of [0, 100, 1.5]) expect(errorsFor(base.map((d, i) => i ? d : { ...d, stackMax })).join()).toContain('stack outside 1-99');
    expect(errorsFor(base.filter(d => d.origin !== 'storm-coast'))).toContain('storm-coast: no materials');
    expect(errorsFor(base.filter(d => d.origin !== 'universal'))).toContain('no universal material');
    expect(errorsFor(base.map(d => d.origin === 'forest' ? { ...d, rarityWeight: 40 } : d))).toContain('forest: needs more than one rarity weight');
  });

  it('bounds material id length including its prefix', () => {
    const maxId: MaterialId = `material:${'a'.repeat(MATERIAL_BOUNDS.idLength.max - 'material:'.length)}`;
    const tooLong: MaterialId = `${maxId}a`;
    expect(isMaterialId(maxId)).toBe(true);
    expect(isMaterialId(tooLong)).toBe(false);
    expect(validateMaterialCatalog([...MATERIAL_DEFINITIONS, { ...MATERIAL_DEFINITIONS[0], id: maxId }]).ok).toBe(true);
    expect(validateMaterialCatalog([...MATERIAL_DEFINITIONS, { ...MATERIAL_DEFINITIONS[0], id: tooLong }])).toEqual({
      ok: false, errors: [`${tooLong}: invalid id`],
    });
  });
});

describe('account inventory', () => {
  it('grants atomically, refuses overflow beyond 99 instead of clamping, and leaves owned stacks unchanged', () => {
    const start = deepFreeze(grantMaterials(emptyAccountInventory(), [{ materialId: ore, quantity: 95 }]));
    expect(start.ok).toBe(true); if (!start.ok) return;
    const granted = grantMaterials(start.inventory, [{ materialId: ore, quantity: 3 }, { materialId: ore, quantity: 4 }, { materialId: dust, quantity: 2 }]);
    expect(granted).toEqual({ ok: true, inventory: { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: dust, quantity: 2 }, { materialId: ore, quantity: 99 }] },
      accepted: [{ materialId: dust, quantity: 2 }, { materialId: ore, quantity: 4 }], refused: [{ materialId: ore, quantity: 3 }] });
    if (!granted.ok) return;
    const full = grantMaterials(granted.inventory, [{ materialId: ore, quantity: 1 }]);
    expect(full).toMatchObject({ ok: true, accepted: [], refused: [{ materialId: ore, quantity: 1 }] });
    if (full.ok) expect(full.inventory).toEqual(granted.inventory);
    for (const bad of [[{ materialId: 'material:nope' as MaterialId, quantity: 1 }], [{ materialId: ore, quantity: 0 }],
      [{ materialId: dust, quantity: 1 }, { materialId: ore, quantity: -1 }], [{ materialId: ore, quantity: 2.5 }]])
      expect(grantMaterials(start.inventory, bad)).toEqual({ ok: false, reason: 'invalidGrant' });
    expect(materialQuantity(start.inventory, ore)).toBe(95);
  });

  it('accepts large safe-integer grants and reports every overflowing unit', () => {
    for (const quantity of [397, Number.MAX_SAFE_INTEGER]) {
      expect(grantMaterials(emptyAccountInventory(), [{ materialId: ore, quantity }])).toEqual({
        ok: true, inventory: { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 99 }] },
        accepted: [{ materialId: ore, quantity: 99 }], refused: [{ materialId: ore, quantity: quantity - 99 }],
      });
    }
    const inventory = deepFreeze({ pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 95 }] });
    const granted = grantMaterials(inventory, [{ materialId: ore, quantity: Number.MAX_SAFE_INTEGER - 1 }, { materialId: ore, quantity: 1 }]);
    expect(granted).toEqual({
      ok: true, inventory: { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 99 }] },
      accepted: [{ materialId: ore, quantity: 4 }], refused: [{ materialId: ore, quantity: Number.MAX_SAFE_INTEGER - 4 }],
    });
    expect(owned(inventory)).toEqual({ [ore]: 95 });
  });

  it('rejects unsafe quantities and duplicate totals atomically, but treats large safe costs as insufficient', () => {
    const inventory = deepFreeze({ pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: dust, quantity: 1 }, { materialId: ore, quantity: 4 }] });
    for (const bad of [
      [{ materialId: dust, quantity: 1 }, { materialId: ore, quantity: Number.MAX_SAFE_INTEGER + 1 }],
      [{ materialId: dust, quantity: 1 }, { materialId: ore, quantity: Number.MAX_SAFE_INTEGER }, { materialId: ore, quantity: 1 }],
    ]) {
      expect(grantMaterials(inventory, bad)).toEqual({ ok: false, reason: 'invalidGrant' });
      expect(spendMaterials(inventory, bad)).toEqual({ ok: false, reason: 'invalidSpend' });
    }
    expect(spendMaterials(inventory, [{ materialId: ore, quantity: 397 }])).toEqual({ ok: false, reason: 'insufficient' });
    expect(owned(inventory)).toEqual({ [ore]: 4, [dust]: 1 });
  });

  it('spends all-or-nothing and drops emptied stacks', () => {
    const r = grantMaterials(emptyAccountInventory(), [{ materialId: ore, quantity: 5 }, { materialId: reed, quantity: 2 }]);
    if (!r.ok) throw new Error('grant failed');
    const inventory = deepFreeze(r.inventory);
    expect(spendMaterials(inventory, [{ materialId: ore, quantity: 3 }, { materialId: reed, quantity: 3 }])).toEqual({ ok: false, reason: 'insufficient' });
    expect(spendMaterials(inventory, [{ materialId: dust, quantity: 1 }])).toEqual({ ok: false, reason: 'insufficient' });
    expect(spendMaterials(inventory, [{ materialId: ore, quantity: 0 }])).toEqual({ ok: false, reason: 'invalidSpend' });
    const spent = spendMaterials(inventory, [{ materialId: ore, quantity: 3 }, { materialId: reed, quantity: 2 }]);
    expect(spent).toEqual({ ok: true, inventory: { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 2 }] } });
    expect(owned(inventory)).toEqual({ [ore]: 5, [reed]: 2 });
  });

  it('reads only canonical, known, in-range stacks', () => {
    expect(readAccountInventory({ pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: dust, quantity: 1 }, { materialId: ore, quantity: 99 }] })).not.toBeNull();
    for (const bad of [{ pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 1 }, { materialId: dust, quantity: 1 }] },
      { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 1 }, { materialId: ore, quantity: 1 }] },
      { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 100 }] }, { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 0 }] },
      { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: 'material:nope', quantity: 1 }] }, { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [], runId: 'r' }, null, []])
      expect(readAccountInventory(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('run isolation', () => {
  it('starting, ending or losing a dungeon neither reads nor changes the account inventory', () => {
    const r = grantMaterials(emptyAccountInventory(), [{ materialId: ore, quantity: 7 }]);
    if (!r.ok) throw new Error('grant failed');
    const inventory = deepFreeze(r.inventory), before = encodeAccountInventory(inventory);
    for (const dungeon of [freshLocalDungeon('craft-isolation', 7), freshDungeon('craft-isolation-2', 7)]) {
      expect(dungeon.ownership).toEqual(emptyItemOwnership());
      expect(JSON.stringify(dungeon)).not.toContain('material:');
    }
    expect(encodeAccountInventory(inventory)).toBe(before);
  });

  // Loot tables and catalog ids may appear on dungeon piles (#890); the account aggregate itself may not.
  it('keeps dungeon/run domain and save code free of account inventory imports', () => {
    const files = readdirSync('src/domain').filter(f => /^(dungeon|run)\w*\.ts$/.test(f)).map(f => `src/domain/${f}`);
    expect(files.length).toBeGreaterThan(4);
    for (const file of files) expect(readFileSync(file, 'utf8'), file).not.toMatch(/accountInventory/);
  });
});

describe('account inventory envelope', () => {
  const sample = (() => { const r = grantMaterials(emptyAccountInventory(), [{ materialId: ore, quantity: 4 }, { materialId: dust, quantity: 99 }]);
    if (!r.ok) throw new Error('grant failed'); return r.inventory; })();

  it('round-trips with kind, format and digest', () => {
    const text = encodeAccountInventory(sample)!;
    expect(JSON.parse(text)).toMatchObject({ kind: ACCOUNT_INVENTORY_SAVE_KIND, format: ACCOUNT_INVENTORY_FORMAT });
    expect(decodeAccountInventory(text)).toEqual({ ok: true, inventory: sample });
    expect(decodeAccountInventory(encodeAccountInventory(emptyAccountInventory())!)).toEqual({ ok: true, inventory: emptyAccountInventory() });
    expect(encodeAccountInventory({ pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 100 }] })).toBeNull();
  });

  it('round-trips a full inventory of the maximum-sized catalog with maximum-length ids', () => {
    const definitions: MaterialDef[] = Array.from({ length: MATERIAL_BOUNDS.definitions.max }, (_, index) => ({
      ...MATERIAL_DEFINITIONS[index % MATERIAL_DEFINITIONS.length],
      id: `material:${String(index).padStart(MATERIAL_BOUNDS.idLength.max - 'material:'.length, '0')}`,
    }));
    const validated = validateMaterialCatalog(definitions);
    if (!validated.ok) throw new Error(validated.errors.join('; '));
    const { catalog } = validated;
    const grants = definitions.map(({ id: materialId }) => ({ materialId, quantity: MATERIAL_BOUNDS.stack.max }));
    const granted = grantMaterials(emptyAccountInventory(), grants, catalog);
    if (!granted.ok) throw new Error('grant failed');
    expect(granted.accepted).toEqual(grants);
    expect(granted.refused).toEqual([]);
    const text = encodeAccountInventory(granted.inventory, catalog);
    if (text === null) throw new Error('full inventory did not fit the envelope');
    expect(text.length).toBeLessThanOrEqual(ACCOUNT_INVENTORY_MAX_CODE_UNITS);
    expect(decodeAccountInventory(text, catalog)).toEqual({ ok: true, inventory: granted.inventory });
  });

  it('fails closed on corrupt, foreign, unknown-format and invalid payloads', () => {
    const sign = (body: Record<string, unknown>) => JSON.stringify({ ...body, digest: hashJson(body) });
    const body = { kind: ACCOUNT_INVENTORY_SAVE_KIND, format: ACCOUNT_INVENTORY_FORMAT, inventory: sample };
    const tampered = JSON.parse(encodeAccountInventory(sample)!); tampered.inventory.materials[0].quantity = 5;
    expect(decodeAccountInventory('{nope')).toEqual({ ok: false, reason: 'corrupt' });
    expect(decodeAccountInventory(JSON.stringify(tampered))).toEqual({ ok: false, reason: 'corrupt' });
    expect(decodeAccountInventory(JSON.stringify({ ...body, format: 1.5, digest: 'x' }))).toEqual({ ok: false, reason: 'corrupt' });
    expect(decodeAccountInventory('x'.repeat(40_000))).toEqual({ ok: false, reason: 'corrupt' });
    expect(decodeAccountInventory(sign({ ...body, kind: 'tactics-guru/records' }))).toEqual({ ok: false, reason: 'unknownKind' });
    expect(decodeAccountInventory(sign({ ...body, format: ACCOUNT_INVENTORY_FORMAT + 1 }))).toEqual({ ok: false, reason: 'unknownFormat' });
    expect(decodeAccountInventory(sign({ ...body, inventory: { pickups: [], stash: [], nextStashId: 1, deposits: [], materials: [{ materialId: ore, quantity: 100 }] } })))
      .toEqual({ ok: false, reason: 'invalid' });
  });
});
