import { assert, describe, expect, it } from 'vitest';
import type { GearRarity } from '../../src/content/gearRarity';
import { HEALING_DRAUGHT_ID } from '../../src/content/items';
import type { ItemId } from '../../src/content/itemTypes';
import { ACCOUNT_INVENTORY_FORMAT, ACCOUNT_INVENTORY_MAX_CODE_UNITS, ACCOUNT_INVENTORY_SAVE_KIND, decodeAccountInventory, DEPOSIT_RECEIPT_LIMIT,
  depositKeptGear, emptyAccountInventory, encodeAccountInventory, readAccountInventory, type AccountInventory, type KeptGearIn } from '../../src/domain/accountInventory';
import { hashJson } from '../../src/domain/contentIdentity';

const ward = 'item:warding_charm' as ItemId, aim = 'item:aiming_charm' as ItemId;
const gear = (rarity: GearRarity, itemId: ItemId = ward, stashId?: string): KeptGearIn => ({ itemId, rarity, ...(stashId ? { stashId } : {}) });
function deposit(inventory: AccountInventory, runId: string, kept: readonly KeptGearIn[]) {
  const result = depositKeptGear(inventory, runId, kept);
  assert(result.ok, JSON.stringify(result));
  return result;
}
const signed = (format: number, inventory: unknown) => {
  const body = { kind: ACCOUNT_INVENTORY_SAVE_KIND, format, inventory };
  return JSON.stringify({ ...body, digest: hashJson(body) });
};

describe('kept gear stash', () => {
  it('starts empty and gives deposited gear the next ids, in order', () => {
    expect(emptyAccountInventory()).toMatchObject({ stash: [], nextStashId: 1, deposits: [] });
    const first = deposit(emptyAccountInventory(), 'run-a', [gear('rare'), gear('legendary', aim)]);
    expect(first).toMatchObject({ stashIds: ['g1', 'g2'], replayed: false });
    expect(first.inventory).toMatchObject({ nextStashId: 3, deposits: [{ runId: 'run-a', stashIds: ['g1', 'g2'] }],
      stash: [{ id: 'g1', itemId: ward, rarity: 'rare' }, { id: 'g2', itemId: aim, rarity: 'legendary' }] });
  });

  it('replays a repeated run-end copy without adding gear twice', () => {
    const first = deposit(emptyAccountInventory(), 'run-a', [gear('epic'), gear('rare')]);
    const again = deposit(first.inventory, 'run-a', [gear('epic'), gear('rare')]);
    expect(again).toEqual({ ok: true, inventory: first.inventory, stashIds: ['g1', 'g2'], replayed: true });
    expect(depositKeptGear(first.inventory, 'run-a', [gear('epic')])).toEqual({ ok: false, reason: 'invalidDeposit' });
  });

  it('records nothing for a run with no kept gear', () => {
    expect(depositKeptGear(emptyAccountInventory(), 'run-a', [])).toEqual({ ok: true, inventory: emptyAccountInventory(), stashIds: [], replayed: false });
  });

  it('only accepts Rare+ equipment, at most a full run inventory, from a valid run id', () => {
    for (const [runId, kept] of [
      ['run-a', [gear('common')]], ['run-a', [gear('uncommon')]], ['run-a', [gear('rare', HEALING_DRAUGHT_ID)]],
      ['run-a', [gear('rare', 'item:nope' as ItemId)]], ['run-a', [gear('mythic' as GearRarity)]],
      ['run-a', Array.from({ length: 7 }, () => gear('rare'))], ['bad id!', [gear('rare')]], ['', [gear('rare')]],
    ] as const) expect(depositKeptGear(emptyAccountInventory(), runId, kept), `${runId} ${JSON.stringify(kept)}`).toEqual({ ok: false, reason: 'invalidDeposit' });
  });

  it('returning gear keeps its stash id and is never in the stash twice', () => {
    const start = deposit(emptyAccountInventory(), 'run-a', Array.from({ length: 6 }, () => gear('rare'))).inventory;
    const more = deposit(start, 'run-b', Array.from({ length: 6 }, () => gear('epic'))).inventory; // g1..g12
    // g10 left the stash for a run (withdrawal lands in a later increment), then comes back with that run's new gear.
    const withdrawn = { ...more, stash: more.stash.filter(entry => entry.id !== 'g10') };
    const back = deposit(withdrawn, 'run-c', [gear('epic', ward, 'g10'), gear('legendary')]);
    expect(back.stashIds).toEqual(['g10', 'g13']);
    expect(back.inventory.stash.map(entry => entry.id)).toEqual(Array.from({ length: 13 }, (_, i) => `g${i + 1}`));
    for (const kept of [[gear('rare', ward, 'g3')], [gear('rare', ward, 'g99')], [gear('rare', ward, 'g10'), gear('rare', ward, 'g10')],
      [gear('rare', ward, 'x1')]]) expect(depositKeptGear(withdrawn, 'run-d', kept), JSON.stringify(kept)).toEqual({ ok: false, reason: 'invalidDeposit' });
  });

  it('keeps only the newest deposit receipts', () => {
    let inventory = emptyAccountInventory();
    for (let run = 0; run <= DEPOSIT_RECEIPT_LIMIT; run++) inventory = deposit(inventory, `run-${run}`, [gear('rare')]).inventory;
    expect(inventory.deposits).toHaveLength(DEPOSIT_RECEIPT_LIMIT);
    expect(inventory.deposits[0].runId).toBe('run-1');
    expect(inventory.stash).toHaveLength(DEPOSIT_RECEIPT_LIMIT + 1);
  });
});

describe('account inventory format 3', () => {
  it('round-trips the stash and reads format 1 and 2 saves with an empty stash', () => {
    const stocked = deposit(emptyAccountInventory(), 'run-a', [gear('rare'), gear('epic', aim)]).inventory;
    const text = encodeAccountInventory(stocked); assert(text);
    expect(JSON.parse(text).format).toBe(ACCOUNT_INVENTORY_FORMAT);
    expect(ACCOUNT_INVENTORY_FORMAT).toBe(3);
    expect(decodeAccountInventory(text)).toEqual({ ok: true, inventory: stocked });
    expect(decodeAccountInventory(signed(2, { materials: [], pickups: [] }))).toEqual({ ok: true, inventory: emptyAccountInventory() });
    expect(decodeAccountInventory(signed(2, emptyAccountInventory()))).toEqual({ ok: false, reason: 'invalid' });
    expect(decodeAccountInventory(signed(3, { materials: [], pickups: [] }))).toEqual({ ok: false, reason: 'invalid' });
  });

  it('writes the oldest format that holds the account, so accounts without stash state stay readable by older builds', () => {
    const format = (inventory: AccountInventory) => JSON.parse(encodeAccountInventory(inventory)!).format;
    const pickup = { key: 'k1', accepted: [{ materialId: 'material:quarry-iron-ore', quantity: 1 }] };
    const withPickup = { ...emptyAccountInventory(), pickups: [pickup] } as AccountInventory;
    expect(format(emptyAccountInventory())).toBe(1);
    expect(format(withPickup)).toBe(2);
    expect(decodeAccountInventory(encodeAccountInventory(withPickup)!)).toEqual({ ok: true, inventory: withPickup });
    // Once an id was issued the account stays format 3, even with an empty stash and no receipts.
    const emptied = { ...emptyAccountInventory(), nextStashId: 4 };
    expect(format(emptied)).toBe(3);
    expect(decodeAccountInventory(encodeAccountInventory(emptied)!)).toEqual({ ok: true, inventory: emptied });
  });

  it('rejects non-canonical, out-of-range or non-kept stash entries and bad deposit receipts', () => {
    const base = deposit(emptyAccountInventory(), 'run-a', [gear('rare'), gear('epic')]).inventory;
    const [g1, g2] = base.stash;
    for (const bad of [
      { ...base, stash: [g2, g1] }, { ...base, stash: [g1, g1] }, { ...base, nextStashId: 2 }, { ...base, nextStashId: 0 },
      { ...base, stash: [{ ...g1, rarity: 'common' }] }, { ...base, stash: [{ ...g1, rarity: 'uncommon' }] },
      { ...base, stash: [{ ...g1, itemId: HEALING_DRAUGHT_ID }] }, { ...base, stash: [{ ...g1, id: 'g01' }] }, { ...base, stash: [{ ...g1, id: 'g0' }] },
      { ...base, stash: [{ ...g1, extra: true }] },
      { ...base, deposits: [{ runId: 'run-a', stashIds: ['g9'] }] }, { ...base, deposits: [{ runId: 'run-a', stashIds: [] }] },
      { ...base, deposits: [{ runId: 'run-a', stashIds: ['g1', 'g1'] }] },
      { ...base, deposits: [...base.deposits, ...base.deposits] },
      { ...base, deposits: Array.from({ length: DEPOSIT_RECEIPT_LIMIT + 1 }, (_, i) => ({ runId: `r${i}`, stashIds: ['g1'] })) },
    ]) expect(readAccountInventory(bad), JSON.stringify(bad).slice(0, 120)).toBeNull();
    expect(readAccountInventory(base)).toEqual(base);
  });

  it('has no game-rule stash limit; thousands of kept items fit the storage ceiling', () => {
    let inventory = emptyAccountInventory();
    for (let run = 0; run < 500; run++) inventory = deposit(inventory, `run-${run}`, Array.from({ length: 6 }, () => gear('legendary'))).inventory;
    const text = encodeAccountInventory(inventory); assert(text);
    expect(inventory.stash).toHaveLength(3_000);
    expect(text.length).toBeLessThan(ACCOUNT_INVENTORY_MAX_CODE_UNITS);
    expect(decodeAccountInventory(text)).toEqual({ ok: true, inventory });
  });
});
