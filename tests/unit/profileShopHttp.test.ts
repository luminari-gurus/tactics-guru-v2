import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assert, expect, it } from 'vitest';
import { createLeaderboardApi } from '../../src/server/leaderboard/api';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { createProfileShopStore, pinShopOpening } from '../../src/server/leaderboard/profileShopLedger';
import { transaction } from '../../src/server/leaderboard/migrations';
import { encodeAccountInventory } from '../../src/domain/accountInventory';
import { rankedDungeonV4 } from '../../src/domain/rankedDungeonVersions';
import { isRankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { freezeRankedFinish, rankedShopRequest, type CapturedInput } from '../../src/persistence/rankedFinishOutbox';
import { createRankedDungeonVerificationWorker } from '../../src/server/rankedDungeonVerification';

it('requires the owner over HTTP and binds the accepted history through the finish queue', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'shop-api-'));
  const path = join(directory, 'test.sqlite');
  const store = new LeaderboardStore(path, createProfileShopStore);
  const issuer = 'https://fixture.invalid/auth/v1', now = Date.now();
  const owner = store.ensurePlayer(issuer, 'one')!;
  store.setAlias(owner, 'Iris', 'iris');
  store.ensurePlayer(issuer, 'other');
  const service = createLeaderboardApi(store, { origins: new Set(['http://127.0.0.1']), admissions: 'open',
    verifySession: async token => ['one', 'other'].includes(token)
      ? { issuer, subject: token, sessionId: token, expiresAt: now + 100_000 } : undefined });
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  try {
    store.publishRuleset({ ...rankedDungeonV4, opensAt: now - 1000, closesAt: now + 60_000, finishBy: now + 90_000 });
    const db = new DatabaseSync(path);
    try {
      const inventory = encodeAccountInventory({ materials: [{ materialId: 'material:arcane-dust', quantity: 2 }], dungeons: [] });
      db.prepare('INSERT INTO profile_inventories VALUES (?, ?)').run(owner, inventory);
      transaction(db, () => {
        db.prepare("INSERT INTO ranked_attempts VALUES (?, ?, 'fixture', ?, 7, 'open', ?, 'Iris')").run(runId, owner, rankedDungeonV4.id, now);
        pinShopOpening(db, runId);
      });
    } finally { db.close(); }
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    const address = service.address();
    assert(address && typeof address !== 'string');
    const api = 'http://127.0.0.1:' + address.port + '/leaderboard/account/attempts';
    const url = api + '/' + runId;
    const call = (path: string, token: string, body?: string, origin = 'http://127.0.0.1') =>
      fetch(path, { method: body ? 'POST' : 'GET', body,
        headers: { authorization: 'Bearer ' + token, origin, 'content-type': 'application/json' } });
    const start = await call(api, 'one', JSON.stringify({ startKey: 'new' }));
    const admission = await start.json();
    expect(isRankedDungeonAdmission(admission, owner)).toBe(true);
    expect(admission.shopOpening.materials[0].quantity).toBe(2);
    const shop = url + '/shop';
    expect((await call(shop, 'none')).status).toBe(401);
    expect((await call(shop, 'other')).status).toBe(404);
    expect((await call(shop, 'one', undefined, 'https://bad.invalid')).status).toBe(403);
    const issued = store.getAttempt(owner, runId);
    assert(isRankedDungeonAdmission(issued, owner));
    const sale = { type: 'trade', quote: { materialId: 'material:arcane-dust', revision: 0, owned: 2, side: 'sell' } } as const;
    const visit = { type: 'walk', destination: 62 } as const;
    const proposal = rankedShopRequest(issued, [visit], sale)!;
    expect((await call(shop, 'other', proposal)).status).toBe(404);
    expect((await call(shop, 'one', rankedShopRequest(issued, [], sale)!)).status).toBe(422);
    // An otherwise legal 42 → 62 → 42 → 62 visit split into two consecutive walk groups
    // cannot survive outbox normalization. Reject it before committing any monetary change.
    const split = JSON.stringify({ ...JSON.parse(proposal), inputs: [
      { type: 'walk', cells: [62] }, { type: 'walk', cells: [42, 62] }, sale,
    ] });
    expect((await call(shop, 'one', split)).status).toBe(409);
    expect(await (await call(shop, 'one')).json()).toMatchObject({ commands: [], balance: admission.shopOpening });
    expect((await call(shop, 'one', proposal)).status).toBe(200);
    expect((await call(shop, 'one', proposal)).status).toBe(409);
    const recovered = await (await call(shop, 'one')).json();
    expect(recovered.balance.wallet.silver).toBe(4);
    expect(recovered.commands).toEqual([visit, sale]);
    const finish = (prefix: CapturedInput[]) => {
      const result = freezeRankedFinish(issued, [...prefix,
        ...[63,64,65,85,105,125,145,165,164,163].map(destination => ({ type: 'walk' as const, destination })),
        ...[3,2,1,3,2,1,3,2,1,1].map(unitId => ({ type: 'combat' as const, decision: { type: 'endTurn' as const, unitId } })),
      ]);
      assert(result.status === 'pending' && result.replay);
      return call(url + '/finish', 'one', result.replay);
    };
    expect((await finish([visit])).status).toBe(409);
    expect((await finish(recovered.commands)).status).toBe(202);
    expect((await finish(recovered.commands)).status).toBe(202);
    expect((await call(shop, 'one')).status).toBe(404);
    // A closed attempt hides its shop and has no receipt. Only the submission names the reason.
    const closed = api + '/' + admission.runId;
    store.retireAttempt(owner, admission.runId, 'abandoned');
    expect((await call(closed + '/shop', 'one')).status).toBe(404);
    expect((await call(closed + '/finish', 'one')).status).toBe(404);
    const late = freezeRankedFinish(admission, [visit]);
    assert(late.status === 'pending' && late.replay);
    const refused = await call(closed + '/finish', 'one', late.replay);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'attemptClosed' });
    const verify = createRankedDungeonVerificationWorker(new Uint8Array(32).fill(5));
    for (let count = 0; count < 20; count++) {
      const claim = store.finishes.claimForWorker();
      if (!claim) break;
      const { leaseId, revision, replay, attempt, checkpoint } = claim;
      const job = verify(replay, attempt, owner, checkpoint);
      const lease = { leaseId, revision, runId };
      if (job.status === 'pending') expect(store.finishes.complete(lease, { status: 'pending', checkpoint: job.checkpoint })).toBe(true);
      else {
        assert(job.result.ok);
        expect(job.result.shopBalance).toEqual(recovered.balance);
        const result = { status: 'verified', score: job.result.score, stateHash: job.result.stateHash } as const;
        expect(store.finishes.complete(lease, result)).toBe(true);
        expect(store.finishes.complete(lease, result)).toBe(false);
        break;
      }
    }
    expect(store.finishes.receipt(owner, runId)?.status).toBe('verified');
    expect(store.standings.personal(owner).recent).toContainEqual(expect.objectContaining({ runId, status: 'verified' }));
    expect(store.standings.publicBoard(now, rankedDungeonV4.id)).toEqual({ ruleset: null, rulesets: [], rows: [] });
    expect(store.standings.hasOtherPublicAlias('iris', 'another-player', now)).toBe(false);
    const evidence = new DatabaseSync(path, { readOnly: true });
    try {
      expect(evidence.prepare('SELECT accepted_prefix FROM ranked_shop_journals WHERE run_id = ?').get(runId)?.accepted_prefix).toBeNull();
      expect(store.getAttempt(owner, runId)?.shopOpening).toEqual(issued.shopOpening);
    } finally { evidence.close(); }
    expect(store.counts()).toMatchObject({ profiles: 2 });
  } finally {
    service.closeAllConnections();
    if (service.listening) await new Promise(resolve => service.close(resolve));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
