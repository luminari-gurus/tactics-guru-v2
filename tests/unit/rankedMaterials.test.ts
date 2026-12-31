import { assert, expect, it } from 'vitest';
import { freshRankedDungeon, stepDungeon } from '../../src/domain/dungeon';
import { rankedDungeonV4, rankedDungeonV5 } from '../../src/domain/rankedDungeonVersions';
import { planRankedPickup, replayPickup } from '../../src/domain/rankedShop';
import { verifyRankedShopRequest } from '../../src/domain/rankedDungeonReplay';
import { rankedShopRequest } from '../../src/persistence/rankedFinishOutbox';
import { profileOpening } from '../../src/domain/shopBalance';
import { emptyAccountInventory } from '../../src/domain/accountInventory';
import { type RankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';

const opening = profileOpening(emptyAccountInventory());
const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const admission: RankedDungeonAdmission = { playerId: 'owner', runId: id, createdAt: 10, seed: 57, status: 'open',
  ruleset: { ...rankedDungeonV5, opensAt: 1, closesAt: 20, finishBy: 30 },
  rulesetId: rankedDungeonV5.id, shopOpening: opening };
const entry = freshRankedDungeon(id, 57, rankedDungeonV5);
const step = stepDungeon(entry, { id, depth: 1, revision: 0, destination: 35 });
const position = () => { assert(step.ok); return step.state; };
const walk = { type: 'walk', destination: 35 } as const;

it('recomputes the exact earned source, bound to its cell, version and accepted quantities', async () => {
  const plan = planRankedPickup(position(), opening)!;
  const request = rankedShopRequest(admission, [walk], plan.action)!;
  const check = (text: string) => verifyRankedShopRequest(text, admission, admission.playerId, async () => true);
  expect(await check(request)).toMatchObject({ after: { materials: [{ materialId: 'material:wetlands-leech-oil', quantity: 1 }] } });
  expect(await check(rankedShopRequest(admission, [], plan.action)!)).toBeNull();
  expect(await check(request.replace('leech-oil','bog-reed'))).toBeNull();
  expect(await check(request.replace('"quantity":1', '"quantity":8'))).toBeNull();
  expect(await check(rankedShopRequest(admission, [walk, plan.action], plan.action)!)).toBeNull();
  const legacy = freshRankedDungeon(id, 57, rankedDungeonV4);
  expect(planRankedPickup(legacy, opening)).toBeNull();
  const accepted = replayPickup(position(), opening, plan.action)!;
  expect(replayPickup(accepted.world, accepted.balance, plan.action)).toBeNull();
});

it('never grants an over-cap material and leaves refused units available', () => {
  const full = { materials: [{ materialId: 'material:wetlands-leech-oil', quantity: 99 }] } as const;
  const plan = planRankedPickup(position(), full)!;
  expect(plan.accepted).toEqual([]);
  expect(plan.refused).toEqual([{ materialId: 'material:wetlands-leech-oil', quantity: 1 }]);
  expect(replayPickup(position(), full, plan.action)).toBeNull();
});
