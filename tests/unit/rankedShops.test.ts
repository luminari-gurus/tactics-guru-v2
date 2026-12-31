import { freezeRankedFinish } from '../../src/persistence/rankedFinishOutbox';
import { assert, expect, it } from 'vitest';
import { rankedDungeonV3, rankedDungeonV4, playableDungeonRuleset } from '../../src/domain/rankedDungeonVersions';
import { prepareRankedDungeonReplay, verifyRankedDungeonReplay, type RankedShopReplay } from '../../src/domain/rankedDungeonReplay';
import { createRankedDungeonVerificationWorker } from '../../src/server/rankedDungeonVerification';
import { type RankedDungeonAttempt } from '../../src/domain/rankedDungeon';
import { readShopBalance, shopBalance } from '../../src/domain/rankedShop';

const pins = rankedDungeonV4;
const opening = { materials: [{ materialId: 'material:arcane-dust', quantity: 2 }] } as const;
const attempt: RankedDungeonAttempt = { runId: 'ranked-shop', rulesetId: pins.id, playerId: 'shopper', seed: 7,
  status: 'open', shopOpening: opening };
const sale = { type: 'trade', quote: { side: 'sell', materialId: 'material:arcane-dust', revision: 0, owned: 2 } } as const;
const trades = [sale, { ...sale, quote: { ...sale.quote, revision: 1, owned: 1 } },
  { ...sale, quote: { ...sale.quote, side: 'buy', revision: 2, owned: 0 } }] as const;
const reach = { type: 'walk', cells: [62] } as const;
const fight = [{ type: 'walk', cells: [63,64,65,85,105,125,145,165,164,163] },
  { type: 'combat', decisions: [3,2,1,3,2,1,3,2,1,1].map(unitId => ({ type: 'endTurn' as const, unitId })) }] as const;
const replay: RankedShopReplay = {
  version: pins.replayVersion, versions: { rules: pins.rulesVersion, rng: pins.rngVersion, content: pins.contentVersion },
  encounterPolicy: pins.encounterPolicy, rulesetId: pins.id, seed: 7, runId: attempt.runId,
  shopOpening: opening, inputs: [reach, ...trades, ...fight],
};
const text = JSON.stringify(replay);
const verify = (inputs: readonly unknown[]) => verifyRankedDungeonReplay(JSON.stringify({ ...replay, inputs }), attempt, attempt.playerId);

it('settles a full defeat identically with and without shops and preserves the balance over verifier restarts', () => {
  const result = verify(replay.inputs), control = verify([reach, ...fight]);
  assert(result.ok && control.ok);
  expect(result.shopBalance).toEqual({ materials: [{ materialId: 'material:arcane-dust', quantity: 1 }], wallet: { revision: 3, silver: 0 } });
  expect(result.score).toEqual(control.score);
  expect(result.stateHash).toBe(control.stateHash);
  const key = new Uint8Array(32).fill(5);
  let job = createRankedDungeonVerificationWorker(key, 2)(text, attempt, attempt.playerId);
  assert(job.status === 'pending');
  const again = createRankedDungeonVerificationWorker(key, 2);
  expect(again(text, { ...attempt, shopOpening: { materials: [] } }, attempt.playerId, job.checkpoint))
    .toMatchObject({ status: 'complete', result: { ok: false, reason: 'attemptMismatch' } });
  for (let i = 0; job.status === 'pending' && i < 100; i++)
    job = again(text, attempt, attempt.playerId, job.checkpoint);
  expect(job).toMatchObject({ status: 'complete', result });
});

it('freezes the opening snapshot and order across a trade between walks', () => {
  const admission = { ...attempt, createdAt: 1, ruleset: { ...pins, opensAt: 0, closesAt: 2, finishBy: 3 } };
  const result = freezeRankedFinish(admission, [
    { type: 'walk', destination: 62 }, ...trades,
    ...fight[0].cells.map(destination => ({ type: 'walk' as const, destination })),
    ...fight[1].decisions.map(decision => ({ type: 'combat' as const, decision })),
  ]);
  assert(result.status === 'pending' && result.replay);
  expect(JSON.parse(result.replay)).toEqual(replay);
  expect(verifyRankedDungeonReplay(result.replay, attempt, attempt.playerId)).toEqual(verify(replay.inputs));
  expect(freezeRankedFinish({ ...admission, shopOpening: undefined }, [sale]).status).toBe('rejected');
  expect(freezeRankedFinish({ ...admission, rulesetId: rankedDungeonV3.id }, [sale]).status).toBe('rejected');
});

it('refuses stale, duplicate, forged, off-tile, in-battle and unissued trades', () => {
  for (const inputs of [[sale], [reach, sale, sale], [reach, { ...sale, price: 9 }],
    [reach, { ...sale, quote: { ...sale.quote, price: 9 } }], [reach, fight[0], sale],
    [reach, { ...sale, quote: { ...sale.quote, side: 'buy' } }]]) {
    expect(verify(inputs)).toMatchObject({ ok: false, reason: expect.stringMatching(/^invalid(Replay|Transition)$/) });
  }
  expect(prepareRankedDungeonReplay(text, attempt, 'someone-else').ok).toBe(false);
  expect(prepareRankedDungeonReplay(text, { ...attempt, shopOpening: undefined }, attempt.playerId).ok).toBe(false);
  expect(prepareRankedDungeonReplay(text, { ...attempt, shopOpening: { materials: [] } }, attempt.playerId).ok).toBe(false);
  expect(readShopBalance({ ...opening, dungeons: [] })).toBeNull();
  expect(readShopBalance({ ...opening, wallet: { silver: -1, revision: 1 } })).toBeNull();
  expect(shopBalance({ ...opening, dungeons: [{ id: 'private', taken: {} }] })).toEqual(opening);
});

it('keeps v4 out of ordinary enrollment and forbids new inputs in the previous crafting board', () => {
  expect(playableDungeonRuleset(pins.id)).toBeUndefined();
  const previous = { ...attempt, shopOpening: undefined, rulesetId: rankedDungeonV3.id };
  const old = { ...replay, rulesetId: previous.rulesetId, version: rankedDungeonV3.replayVersion, shopOpening: undefined };
  expect(prepareRankedDungeonReplay(JSON.stringify(old), previous, previous.playerId).ok).toBe(false);
  expect(verifyRankedDungeonReplay(JSON.stringify({ ...old, inputs: [reach, ...fight] }), previous, previous.playerId).ok).toBe(true);
});
