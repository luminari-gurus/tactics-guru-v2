import { assert, expect, it, vi } from 'vitest';
import { AccountError } from '../../src/accounts/playerAccount';
import { rankedDungeonV4 } from '../../src/domain/rankedDungeonVersions';
import type { RankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { RankedDungeonCapture, rankedOwnerPrefix } from '../../src/persistence/rankedDungeonCapture';
import { freezeRankedFinish, type CapturedInput } from '../../src/persistence/rankedFinishOutbox';

const owner = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const materialId = 'material:arcane-dust';
const admission: RankedDungeonAdmission = {
  playerId: owner, runId, seed: 7, status: 'open', createdAt: 10, rulesetId: rankedDungeonV4.id,
  ruleset: { ...rankedDungeonV4, opensAt: 1, closesAt: 20, finishBy: 30 },
  shopOpening: { materials: [{ materialId, quantity: 1 }] },
};
const walk: CapturedInput = { type: 'walk', destination: 62 };
const onward: CapturedInput = { type: 'walk', destination: 63 };
const sale: CapturedInput = { type: 'trade', quote: { side: 'sell', materialId, revision: 0, owned: 1 } };
const settled = { materials: [], wallet: { silver: 4, revision: 1 } };

function outbox() {
  const finish = freezeRankedFinish(admission, [walk, onward]);
  assert(finish.status === 'pending' && finish.replay);
  const key = rankedOwnerPrefix('fixture', owner) + runId;
  const values: Record<string, string> = { [key]: JSON.stringify({ admission, finish, chunks: [], head: { digest: 'fixture', through: 0 } }) };
  const storage = Object.assign(values, {
    getItem: (name: string) => values[name] ?? null,
    setItem: (name: string, text: string) => { values[name] = text; },
  }) as unknown as Storage;
  const shop = vi.fn<(owner: string, runId: string) => Promise<unknown>>();
  const upload = vi.fn<(owner: string, runId: string, replay?: string) => Promise<{ runId: string; status: 'pending' }>>();
  const capture = new RankedDungeonCapture({ rankedNamespace: 'fixture', rankedOwner: owner, canConnect: true,
    rankedShop: shop, rankedDungeonFinish: upload, retireRankedDungeon: async () => {} }, () => storage);
  return { capture, shop, upload, local: finish.replay, status: () => capture.finishStatuses()[0]?.finish };
}

it.each(['finishWindowClosed', 'attemptClosed'] as const)('reports %s for a shop finish that was never received', async reason => {
  const { capture, shop, upload, status } = outbox();
  // An expired or retired attempt hides its shop history and has no receipt.
  shop.mockRejectedValue(new AccountError('notFound'));
  upload.mockImplementation(async (_owner, _run, replay) => { throw new AccountError(replay === undefined ? 'notFound' : reason); });
  await capture.flushFinishes();
  expect(status()).toMatchObject({ status: 'rejected', reason });
});

it('polls an acknowledged shop finish without uploading its local replay', async () => {
  const { capture, shop, upload, status } = outbox();
  shop.mockRejectedValue(new AccountError('notFound'));
  upload.mockResolvedValue({ runId, status: 'pending' });
  await capture.flushFinishes();
  expect(upload.mock.calls).toEqual([[owner, runId, undefined]]);
  expect(status()).toMatchObject({ status: 'pending' });
});

it('merges again when a trade commits after its history was read', async () => {
  const { capture, shop, upload, local, status } = outbox();
  shop.mockResolvedValueOnce({ admission, balance: admission.shopOpening, commands: [] })
    .mockResolvedValue({ admission, balance: settled, commands: [walk, sale] });
  upload.mockRejectedValueOnce(new AccountError('submissionConflict')).mockResolvedValue({ runId, status: 'pending' });
  await capture.flushFinishes();
  expect(status()).toMatchObject({ status: 'pending', replay: local });
  await capture.flushFinishes();
  const merged = freezeRankedFinish(admission, [walk, sale, onward]);
  assert(merged.status === 'pending');
  expect(upload).toHaveBeenLastCalledWith(owner, runId, merged.replay);
  expect(status()).toMatchObject({ status: 'pending' });
  expect(status()).not.toHaveProperty('replay');
});
