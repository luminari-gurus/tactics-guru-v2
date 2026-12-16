import { assert, describe, expect, it, vi } from 'vitest';
import type { GearRarity } from '../../src/content/gearRarity';
import { HEALING_DRAUGHT_ID } from '../../src/content/items';
import type { ItemId } from '../../src/content/itemTypes';
import { ACCOUNT_INVENTORY_FORMAT, ACCOUNT_INVENTORY_MAX_CODE_UNITS, ACCOUNT_INVENTORY_SAVE_KIND, claimMaterialPickup,
  decodeAccountInventory, emptyAccountInventory, encodeAccountInventory, grantMaterials } from '../../src/domain/accountInventory';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { ACCOUNT_INVENTORY_KEYS, createLocalAccountStorage } from '../../src/persistence/accountStorage';
import { createAccountGearStashFixture, decodeAccountGearStashTestOnly, encodeAccountGearStashTestOnly,
  STASH_FIXTURE_CODE_UNITS, STASH_FIXTURE_FORMAT, type KeptGearIn, type StashFixtureState } from '../helpers/accountGearStashFixture';

const ward = 'item:warding_charm' as ItemId, aim = 'item:aiming_charm' as ItemId, ore = 'material:quarry-iron-ore' as const;
const gear = (rarity: GearRarity, itemId: ItemId = ward, stashId?: string): KeptGearIn => ({ itemId, rarity, ...(stashId ? { stashId } : {}) });
const invalid = { ok: false, reason: 'invalidDeposit' };
function deposit(store: ReturnType<typeof createAccountGearStashFixture>, runId: string, kept: readonly KeptGearIn[]) {
  const result = store.deposit(runId, kept);
  assert(result.ok, JSON.stringify(result));
  return result;
}
const signed = (inventory: unknown) => {
  const body = { kind: ACCOUNT_INVENTORY_SAVE_KIND, format: STASH_FIXTURE_FORMAT, inventory };
  return canonical({ ...body, digest: hashJson(body) });
};

describe('disposable kept gear stash', () => {
  it('starts empty and gives deposited gear never-reused IDs in exact offer order', () => {
    const fixture = createAccountGearStashFixture();
    expect(fixture.load()).toMatchObject({ stash: [], nextStashId: 1, deposits: [] });
    expect(deposit(fixture, 'run-a', [gear('rare'), gear('legendary', aim)])).toEqual({ ok: true, stashIds: ['g1', 'g2'], replayed: false });
    const kept = [{ id: 'g1', itemId: ward, rarity: 'rare' }, { id: 'g2', itemId: aim, rarity: 'legendary' }];
    expect(fixture.load()).toMatchObject({ nextStashId: 3, deposits: [{ runId: 'run-a', gear: kept }], stash: kept });
  });

  it('replays only the full original ordered content of a run deposit, without changing bytes', () => {
    const fixture = createAccountGearStashFixture(), original = [gear('epic'), gear('rare', aim)];
    deposit(fixture, 'run-a', original);
    deposit(fixture, 'run-b', original);
    const before = fixture.inspectBytes();
    expect(fixture.deposit('run-a', original)).toEqual({ ok: true, stashIds: ['g1', 'g2'], replayed: true });
    for (const changed of [[...original].reverse(), [gear('epic', aim), original[1]], [gear('legendary'), original[1]],
      [gear('epic', ward, 'g1'), original[1]], [original[0]], []]) {
      expect(fixture.deposit('run-a', changed)).toEqual(invalid);
      expect(fixture.inspectBytes()).toBe(before);
    }
  });

  it('records nothing for empty runs or invalid/non-kept gear, leaving input and save bytes untouched', () => {
    const fixture = createAccountGearStashFixture(), before = fixture.inspectBytes();
    expect(fixture.deposit('empty', [])).toEqual({ ok: true, stashIds: [], replayed: false });
    for (const [runId, kept] of [
      ['run-a', [gear('common')]], ['run-a', [gear('uncommon')]], ['run-a', [gear('rare', HEALING_DRAUGHT_ID)]],
      ['run-a', [gear('rare', 'item:nope' as ItemId)]], ['run-a', [gear('mythic' as GearRarity)]],
      ['run-a', Array.from({ length: 7 }, () => gear('rare'))], ['bad id!', [gear('rare')]], ['', [gear('rare')]],
      ['run-a', [null]],
    ] as const) expect(fixture.deposit(runId, kept as readonly KeptGearIn[])).toEqual(invalid);
    expect(fixture.inspectBytes()).toBe(before);
  });

  it('denies returning IDs until exact checkout provenance exists, and cannot load a fabricated retired hole', () => {
    const fixture = createAccountGearStashFixture(), offer = Object.freeze([Object.freeze(gear('epic', ward, 'g1'))]);
    deposit(fixture, 'run-a', [gear('epic')]);
    const before = fixture.inspectBytes(), base = fixture.load();
    for (const kept of [offer, [gear('epic', ward, 'g99')], [gear('rare', ward, 'g1'), gear('rare', ward, 'g1')],
      [gear('rare', ward, 'x1')], [gear('rare', ward, 'g01')]]) expect(fixture.deposit('run-b', kept)).toEqual(invalid);
    const retired = { ...base, stash: [], deposits: [] };
    expect(decodeAccountGearStashTestOnly(signed(retired))).toBeNull();
    expect(fixture.inspectBytes()).toBe(before);
    expect(offer).toEqual([gear('epic', ward, 'g1')]);
  });

  it('does not evict original receipts after more than 32 deposits, even for an old run retry', () => {
    const fixture = createAccountGearStashFixture();
    for (let run = 0; run < 40; run++) deposit(fixture, `run-${run}`, [gear('rare')]);
    expect(fixture.load().deposits).toHaveLength(40);
    const before = fixture.inspectBytes();
    expect(deposit(fixture, 'run-0', [gear('rare')])).toEqual({ ok: true, stashIds: ['g1'], replayed: true });
    expect(fixture.deposit('run-0', [gear('epic')])).toEqual(invalid);
    expect(fixture.inspectBytes()).toBe(before);
  });

  it('refuses serialization atomically without consuming a new ID or losing old gear/receipts', () => {
    const measure = createAccountGearStashFixture();
    deposit(measure, 'run-a', [gear('rare')]);
    const fixture = createAccountGearStashFixture(emptyAccountInventory(), measure.inspectBytes().length);
    deposit(fixture, 'run-a', [gear('rare')]);
    const before = fixture.inspectBytes(), offered = Object.freeze([Object.freeze(gear('epic'))]);
    expect(fixture.deposit('run-b', offered)).toEqual({ ok: false, reason: 'serialization' });
    expect(fixture.inspectBytes()).toBe(before);
    expect(fixture.load()).toMatchObject({ nextStashId: 2, deposits: [{ runId: 'run-a' }] });
    expect(deposit(fixture, 'run-a', [gear('rare')])).toEqual({ ok: true, stashIds: ['g1'], replayed: true });
    expect(offered).toEqual([gear('epic')]);
  });

  it('generic material mutation cannot delete, rewrite or append deposit evidence', () => {
    const fixture = createAccountGearStashFixture();
    deposit(fixture, 'run-a', [gear('rare')]);
    const initial = fixture.inspectBytes(), before = fixture.load();
    expect(fixture.mutateAccount(account => ({ ...account, stash: [], nextStashId: 1, deposits: [] }))).toBe(false);
    expect(fixture.mutateAccount(account => ({ ...account, deposits: [{ runId: 'run-a', gear: [{ id: 'g1', ...gear('epic') }] }] }))).toBe(false);
    expect(fixture.mutateAccount(account => ({ ...account, deposits: [...before.deposits, { runId: 'other', gear: [] }] }))).toBe(false);
    expect(fixture.inspectBytes()).toBe(initial);
    expect(fixture.mutateAccount(account => {
      const result = grantMaterials(account, [{ materialId: ore, quantity: 2 }]); assert(result.ok);
      return result.inventory;
    })).toBe(true);
    expect(fixture.load()).toEqual({ ...before, account: { ...before.account, materials: [{ materialId: ore, quantity: 2 }] } });
  });

  it('refuses a stale generic publication after a nested deposit commits', () => {
    const fixture = createAccountGearStashFixture();
    deposit(fixture, 'run-a', [gear('rare')]);
    let nestedBytes: string | undefined;
    expect(fixture.mutateAccount(account => {
      expect(deposit(fixture, 'run-b', [gear('epic')]).stashIds).toEqual(['g2']);
      nestedBytes = fixture.inspectBytes();
      const grant = grantMaterials(account, [{ materialId: ore, quantity: 1 }]); assert(grant.ok);
      return grant.inventory;
    })).toBe(false);
    expect(fixture.inspectBytes()).toBe(nestedBytes);
    expect(fixture.load()).toMatchObject({ account: { materials: [] }, nextStashId: 3,
      deposits: [{ runId: 'run-a' }, { runId: 'run-b' }] });
    expect(deposit(fixture, 'run-b', [gear('epic')])).toEqual({ ok: true, stashIds: ['g2'], replayed: true });
  });
});

describe('disposable account inventory format 3', () => {
  it('only accepts an exact F3 round trip, not resigned wrong, duplicated, or edited bytes', () => {
    const fixture = createAccountGearStashFixture();
    for (const item of [gear('rare'), gear('epic', aim)]) deposit(fixture, item.rarity, [item]);
    const saved = fixture.inspectBytes(), read = decodeAccountGearStashTestOnly(saved);
    expect(JSON.parse(saved).format).toBe(STASH_FIXTURE_FORMAT);
    expect(read).toEqual(fixture.load());
    expect(encodeAccountGearStashTestOnly(read)).toBe(saved);
    expect(decodeAccountGearStashTestOnly(saved + '\n')).toBeNull();
    expect(decodeAccountGearStashTestOnly(saved.replace('"format":3', '"format":3,"format":3'))).toBeNull();
    const { digest: _, ...body } = JSON.parse(saved);
    expect(decodeAccountGearStashTestOnly(JSON.stringify({ ...body, digest: 'bad' }))).toBeNull();
    expect(decodeAccountGearStashTestOnly(signed({ materials: [], pickups: [] }))).toBeNull();
    expect(decodeAccountGearStashTestOnly(encodeAccountInventory(emptyAccountInventory())!)).toBeNull();
  });

  it('rejects malformed stash/receipt lineage and noncanonical input, not just individual fields', () => {
    const fixture = createAccountGearStashFixture();
    deposit(fixture, 'run-a', [gear('rare'), gear('epic')]);
    const base = fixture.load(), [g1, g2] = base.stash;
    for (const bad of [
      { ...base, stash: [g2, g1] }, { ...base, stash: [g1, g1] }, { ...base, nextStashId: 2 }, { ...base, nextStashId: 0 },
      { ...base, stash: [{ ...g1, rarity: 'common' }, g2] }, { ...base, stash: [{ ...g1, rarity: 'uncommon' }, g2] },
      { ...base, stash: [{ ...g1, itemId: HEALING_DRAUGHT_ID }, g2] }, { ...base, stash: [{ ...g1, id: 'g01' }, g2] },
      { ...base, stash: [{ ...g1, extra: true }, g2] }, { ...base, deposits: [{ runId: 'run-a', gear: [{ ...g1, id: 'g9' }] }] },
      { ...base, deposits: [{ runId: 'run-a', gear: [] }] }, { ...base, deposits: [{ runId: 'run-a', gear: [g1, g1] }] },
      { ...base, deposits: [...base.deposits, ...base.deposits] }, { ...base, deposits: [] },
      { ...base, deposits: [{ runId: 'run-a', gear: [{ ...g1, rarity: 'epic' }, g2] }] },
    ]) {
      expect(encodeAccountGearStashTestOnly(bad)).toBeNull();
      expect(decodeAccountGearStashTestOnly(signed(bad))).toBeNull();
    }
  });

  it('does not impose a game-rule stash size; serializes thousands of retained items and receipts', () => {
    // Construct a large, internally consistent fixture without repeatedly
    // serializing every intermediate state. Deposit and old retries are tested above.
    const stash = Array.from({ length: 2_400 }, (_, index) => ({ id: `g${index + 1}`, itemId: ward, rarity: 'legendary' as const }));
    const large: StashFixtureState = {
      account: emptyAccountInventory(), stash, nextStashId: stash.length + 1,
      deposits: Array.from({ length: 400 }, (_, index) => ({ runId: `run-${index}`, gear: stash.slice(index * 6, (index + 1) * 6) })),
    };
    const text = encodeAccountGearStashTestOnly(large); assert(text);
    expect(text.length).toBeGreaterThan(ACCOUNT_INVENTORY_MAX_CODE_UNITS);
    expect(text.length).toBeLessThan(STASH_FIXTURE_CODE_UNITS);
    expect(decodeAccountGearStashTestOnly(text)).toEqual(large);
    expect(encodeAccountGearStashTestOnly({ ...large, stash: [...stash, ...stash] })).toBeNull();
  });

  it('leaves the actual F1/F2 codec and fence untouched when either or both slots contain F3', async () => {
    const ordinary = emptyAccountInventory(), f1 = encodeAccountInventory(ordinary); assert(f1);
    const granted = claimMaterialPickup(ordinary, 'fixture-pickup', [{ materialId: ore, quantity: 1 }]); assert(granted.ok);
    const f2 = encodeAccountInventory(granted.inventory); assert(f2);
    expect(ACCOUNT_INVENTORY_FORMAT).toBe(2);
    expect(ACCOUNT_INVENTORY_MAX_CODE_UNITS).toBe(32_000);
    for (const [format, text] of [[1, f1], [2, f2]] as const) {
      const restored = decodeAccountInventory(text); assert(restored.ok);
      expect(JSON.parse(text).format).toBe(format);
      expect(encodeAccountInventory(restored.inventory)).toBe(text);
    }
    const fixture = createAccountGearStashFixture();
    deposit(fixture, 'run-old', [gear('rare')]);
    const olderF3 = fixture.inspectBytes();
    deposit(fixture, 'run-new', [gear('epic')]);
    const newerF3 = fixture.inspectBytes();
    expect(decodeAccountInventory(olderF3)).toEqual({ ok: false, reason: 'unknownFormat' });
    const { primary, backup, receiptFence } = ACCOUNT_INVENTORY_KEYS;
    for (const [p, b, fenced] of [[olderF3, f1, false], [olderF3, f1, true], [f2, newerF3, true],
      [olderF3, newerF3, true]] as const) {
      const slots = new Map<string, string>([[primary, p], [backup, b],
        ['tactics-guru:phaser:dungeon:primary:v1', 'untouched']]);
      if (fenced) slots.set(receiptFence, 'pickup-receipts-required:v1');
      const before = new Map(slots);
      const store = createLocalAccountStorage(() => ({
        getItem: key => slots.get(key) ?? null, setItem: (key, value) => { slots.set(key, value); }, removeItem: key => { slots.delete(key); },
      }), async work => work());
      const update = vi.fn((account: typeof ordinary) => account);
      expect(await store.load()).toEqual({ ok: false, reason: 'recoveryRequired' });
      expect(await store.mutate(update)).toEqual({ ok: false, reason: 'recoveryRequired' });
      expect(update).not.toHaveBeenCalled();
      expect(slots).toEqual(before);
    }
  });
});
