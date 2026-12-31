import { assert, expect, it, vi } from 'vitest';
import { rankedDungeonV4 } from '../../src/domain/rankedDungeonVersions';
import { rankedInputLimits, type RankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { RankedDungeonCapture, rankedOwnerPrefix } from '../../src/persistence/rankedDungeonCapture';
import { freezeRankedFinish, type CapturedInput } from '../../src/persistence/rankedFinishOutbox';

const owner = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const materialId = 'material:arcane-dust';
const admission: RankedDungeonAdmission = {
  playerId: owner, runId, seed: 7, status: 'open', createdAt: 10, rulesetId: rankedDungeonV4.id,
  ruleset: { ...rankedDungeonV4, opensAt: 1, closesAt: 20, finishBy: 30 },
  shopOpening: { materials: [{ materialId, quantity: 1 }], wallet: { silver: 5000, revision: 1 } },
};

// Sizes only. Combat legality is checked separately by the full defeat fixture.
it.each(['inputs', 'bytes'] as const)('settles a local finish exceeding the %s limit only after inserting trades', async limit => {
  const walk = { type: 'walk', destination: 62 } as const;
  const local: CapturedInput[] = limit === 'inputs' ? Array(rankedInputLimits.inputs).fill(walk)
    : [walk, ...Array(7000).fill({ type: 'combat', decision: { type: 'endTurn', unitId: 1 } })];
  const trades: CapturedInput[] = Array.from({ length: limit === 'inputs' ? 1 : 850 }, (_, i) => ({
    type: 'trade', quote: { side: i % 2 ? 'buy' : 'sell', materialId, revision: i + 1, owned: i % 2 ? 0 : 1 },
  }));
  const finish = freezeRankedFinish(admission, local);
  assert(finish.status === 'pending' && finish.replay);
  if (limit === 'bytes') {
    expect(local.length + trades.length).toBeLessThan(rankedInputLimits.inputs);
    expect(freezeRankedFinish(admission, [walk, ...trades, ...local.slice(1)])).toMatchObject({ reason: 'resourceLimit' });
  }
  const key = rankedOwnerPrefix('fixture', owner) + runId;
  const values = { [key]: JSON.stringify({ admission, finish, chunks: [], head: { digest: 'fixture', through: 0 } }) };
  const storage = Object.assign(values, {
    getItem: (name: string) => values[name] ?? null,
    setItem: (name: string, text: string) => { values[name] = text; },
  }) as unknown as Storage;
  const history = vi.fn(async () => ({ admission, balance: admission.shopOpening, commands: [walk, ...trades] }));
  const upload = vi.fn(async () => ({ runId, status: 'pending' as const }));
  const capture = new RankedDungeonCapture({ rankedNamespace: 'fixture', rankedOwner: owner, canConnect: true,
    rankedShop: history, rankedDungeonFinish: upload, retireRankedDungeon: async () => {} }, () => storage);
  await capture.flushFinishes();
  await capture.flushFinishes();
  expect(capture.finishStatuses()[0]?.finish.status).toBe('rejected');
  expect(capture.finishStatuses()).toEqual([{ runId, finish: { status: 'rejected', at: finish.at, reason: 'resourceLimit' } }]);
  expect(history).toHaveBeenCalledTimes(1);
  expect(upload).not.toHaveBeenCalled();
});
