import { createRankedDungeonVerificationWorker } from '../../src/server/rankedDungeonVerification';
import { DatabaseSync } from 'node:sqlite';
import { assert, expect, it } from 'vitest';
import { decodeAccountInventory, encodeAccountInventory, type AccountInventory } from '../../src/domain/accountInventory';
import { rankedDungeonV4 } from '../../src/domain/rankedDungeonVersions';
import { freezeRankedFinish, rankedShopRequest } from '../../src/persistence/rankedFinishOutbox';
import { captureShopOpening, commitProfileTrade, type ShopOwner } from '../../src/server/leaderboard/profileShop';
import { migrate, transaction } from '../../src/server/leaderboard/migrations';
import { type RankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { type RankedTrade } from '../../src/domain/rankedShop';

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const sale: RankedTrade = { type: 'trade', quote: { side: 'sell', materialId: 'material:arcane-dust', revision: 0, owned: 2 } };
const walk = { type: 'walk', destination: 62 } as const;
const player = 'owner';
const seed: AccountInventory = {
  materials: [{ materialId: 'material:arcane-dust', quantity: 2 }],
  dungeons: [{ id: 'earlier', taken: { 'floor:1:node:0': [1] } }],
  gear: [{ instanceId: 'kept:floor:2:reward:1:loot', itemId: 'item:warding_charm', rarity: 'rare' }],
};

function fixture(inventory: AccountInventory = seed) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fictional', 'one', 1)").run(player);
  // Model the profile provider contract without introducing a second production inventory schema.
  db.exec('CREATE TABLE inventory (owner TEXT PRIMARY KEY REFERENCES player_profiles(id), envelope TEXT NOT NULL) STRICT');
  db.prepare('INSERT INTO inventory VALUES (?, ?)').run(player, encodeAccountInventory(inventory)!);
  const read = () => {
    const row = db.prepare('SELECT envelope FROM inventory WHERE owner = ?').get(player);
    const decoded = decodeAccountInventory(row!.envelope as string);
    assert(decoded.ok);
    return decoded.inventory;
  };
  let authorized = true, beforeWrite = () => {};
  const owner: ShopOwner = {
    playerId: player, authorized: () => authorized,
    storage: {
      source: 'profile', owner: player,
      async load() { return { ok: true, from: 'profile', inventory: read() }; },
      async mutate(update) {
        beforeWrite();
        return transaction(db, () => {
          const current = read(), next = update(current);
          if (current !== next) db.prepare('UPDATE inventory SET envelope = ? WHERE owner = ?').run(encodeAccountInventory(next)!, player);
          return { ok: true } as const;
        });
      },
    },
  };
  return { owner, read, close: () => db.close(), revoke: () => { authorized = false; },
    before: (action: () => void) => { beforeWrite = action; } };
}

async function issue(owner: ShopOwner): Promise<RankedDungeonAdmission> {
  const shopOpening = await captureShopOpening(owner);
  assert(shopOpening);
  return { playerId: player, runId, createdAt: 10, status: 'open', rulesetId: rankedDungeonV4.id, seed: 7,
    ruleset: { ...rankedDungeonV4, opensAt: 1, closesAt: 20, finishBy: 30 }, shopOpening };
}

it('credits an authenticated trade once and keeps gear, pickup history and profile ownership separate from replay', async () => {
  const { owner, read, close } = fixture();
  try {
    const issued = await issue(owner);
    const text = rankedShopRequest(issued, [walk], sale)!;
    expect(JSON.parse(text).shopOpening).toEqual({ materials: seed.materials });
    const confirm = () => commitProfileTrade(owner, () => issued, text, () => 22);
    expect(await confirm()).toMatchObject({ ok: true, balance: { wallet: { silver: 4, revision: 1 } } });
    expect(await confirm()).toEqual({ ok: false, reason: 'changed' });
    expect(read()).toMatchObject({ dungeons: seed.dungeons, gear: seed.gear, materials: [{ quantity: 1 }] });

    const next = { ...sale, quote: { ...sale.quote, revision: 1, owned: 1 } };
    const more = rankedShopRequest(issued, [walk, sale], next)!;
    expect(await commitProfileTrade(owner, () => issued, more, () => 23)).toMatchObject({ ok: true });
    const purchase = { ...sale, quote: { ...sale.quote, side: 'buy', revision: 2, owned: 0 } } as const;
    const buy = rankedShopRequest(issued, [walk, sale, next], purchase)!;
    expect(await commitProfileTrade(owner, () => issued, buy, () => 24)).toMatchObject({ ok: true });
    expect(await captureShopOpening(owner)).toEqual({ materials: [{ materialId: 'material:arcane-dust', quantity: 1 }],
      wallet: { revision: 3, silver: 0 } });
  } finally { close(); }
});

it('rejects changed identity, revoked session, retired attempt, expired window, forged input and off-tile request', async () => {
  const { owner, read, close, before, revoke } = fixture();
  try {
    const issued = await issue(owner);
    const text = rankedShopRequest(issued, [walk], sale)!;
    const submit = (request: string, at = 25, identity = owner) => commitProfileTrade(identity, () => issued, request, () => at);
    expect((await submit(rankedShopRequest(issued, [], sale)!)).ok).toBe(false);
    expect((await submit(text.replace('"owned":2', '"owned":5'))).ok).toBe(false);
    expect((await submit(text, 30)).ok).toBe(false);
    expect((await submit(text, 25, { ...owner, playerId: 'visitor' })).ok).toBe(false);
    expect((await submit(text, 25, { ...owner, storage: { ...owner.storage, source: 'local' } })).ok).toBe(false);
    let open = true;
    before(() => { open = false; });
    expect((await commitProfileTrade(owner, () => open ? issued : null, text, () => 25)).ok).toBe(false);
    before(revoke);
    expect((await submit(text)).ok).toBe(false);
    expect(await captureShopOpening(owner)).toBeNull();
    expect(read()).toEqual(seed);
  } finally { close(); }
});

it('resumes a pre-funded account across a lost receipt and verifies the finish without another credit', async () => {
  const { owner, read, close } = fixture({ ...seed, wallet: { revision: 11, silver: 8 } });
  try {
    const issued = await issue(owner);
    const first = { ...sale, quote: { ...sale.quote, revision: 11 } };
    const request = rankedShopRequest(issued, [walk], first)!;
    const interrupted: ShopOwner = { ...owner, storage: { ...owner.storage, mutate: async update => {
      await owner.storage.mutate(update);
      return { ok: false, reason: 'uncertain' };
    } } };
    expect(await commitProfileTrade(interrupted, () => issued, request, () => 20)).toEqual({ ok: false, reason: 'uncertain' });
    expect(await commitProfileTrade(owner, () => issued, request, () => 21)).toEqual({ ok: false, reason: 'changed' });
    const recovered = await captureShopOpening(owner);
    expect(recovered?.wallet).toEqual({ revision: 12, silver: 12 });
    const buy: RankedTrade = { type: 'trade', quote: { ...sale.quote, side: 'buy', revision: 12, owned: 1 } };
    const history = [walk, first];
    const purchase = rankedShopRequest(issued, history, buy)!;
    expect(await commitProfileTrade(owner, () => issued, purchase, () => 22)).toMatchObject({ ok: true });
    const finish = freezeRankedFinish(issued, [...history, buy,
      ...[63,64,65,85,105,125,145,165,164,163].map(destination => ({ type: 'walk' as const, destination })),
      ...[3,2,1,3,2,1,3,2,1,1].map(unitId => ({ type: 'combat' as const, decision: { type: 'endTurn' as const, unitId } })),
    ]);
    assert(finish.status === 'pending' && finish.replay);
    const verify = createRankedDungeonVerificationWorker(new Uint8Array(32).fill(1), 2);
    let job = verify(finish.replay, issued, player);
    for (let i = 0; i < 100 && job.status === 'pending'; i++) job = verify(finish.replay, issued, player, job.checkpoint);
    assert(job.status === 'complete' && job.result.ok);
    expect(job.result.shopBalance).toEqual(await captureShopOpening(owner));
    expect(read()).toEqual({ ...seed, wallet: { revision: 13, silver: 4 } });
  } finally { close(); }
});
