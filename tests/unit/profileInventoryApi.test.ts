import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, expect, it } from 'vitest';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { createLeaderboardApi } from '../../src/server/leaderboard/api';
import { hashJson } from '../../src/domain/contentIdentity';
import { decodeAccountInventory, encodeAccountInventory } from '../../src/domain/accountInventory';

it('authenticates imports, rejects client rewards and preserves the complete account across browser sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'profile-api-'));
  const db = new LeaderboardStore(join(dir, 'profile.sqlite'));
  const issuer = 'https://auth.invalid/auth/v1', origin = 'https://app.invalid';
  const owner = db.ensurePlayer(issuer, 'one')!;
  const second = db.ensurePlayer(issuer, 'other')!;
  const service = createLeaderboardApi(db, { origins: new Set([origin]),
    verifySession: async token => ['one','other','second-browser','expired'].includes(token)
      ? { issuer, subject: token === 'other' ? 'other' : 'one', sessionId: token,
        expiresAt: token === 'expired' ? 1 : Date.now() + 60_000 } : undefined });
  try {
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    const address = service.address();
    assert(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/leaderboard/account/inventory';
    const call = (token: string, body?: unknown, site = origin, suffix = '') => fetch(url + suffix, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + token, origin: site, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const read = async (token: string) => {
      const response = await call(token);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const data = await response.json();
      expect(data.owner).toBe(token === 'other' ? second : owner);
      const loaded = decodeAccountInventory(data.envelope);
      assert(loaded.ok);
      return loaded.inventory;
    };
    expect((await call('wrong')).status).toBe(401);
    expect((await call('expired')).status).toBe(401);
    expect((await call('one', undefined, 'https://other.invalid')).status).toBe(403);
    expect((await call('other', undefined, origin, '/' + owner)).status).toBe(404);
    expect((await fetch(url, { method: 'OPTIONS', headers: { origin,
      'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,authorization' } })).status).toBe(204);
    const materialId = 'material:arcane-dust';
    const guest = { materials: [{ materialId, quantity: 55 }], dungeons: [] } as const;
    const command = { type: 'merge', owner, id: randomUUID(), snapshot: encodeAccountInventory(guest)! };
    expect((await call('other', command)).status).toBe(400);
    expect((await call('one', { ...command, grant: 9000 })).status).toBe(400);
    expect((await call('one', { type: 'grant', owner, xp: 1000 })).status).toBe(400);
    for (const inventory of [
      { ...guest, materials: [{ materialId, quantity: 100 }] },
      { ...guest, materials: [{ materialId: 'material:unknown', quantity: 1 }] },
      { ...guest, gear: [{ itemId: 'item:warding_charm', instanceId: 'id:1', rarity: 'Mythic' }] },
      { ...guest, progress: { xp: 5, recipes: ['recipe:unknown'] } }, guest,
    ]) {
      const body = { kind: 'tactics-guru/account-inventory', format: inventory === guest ? 100 : 'gear' in inventory ? 4 : 'progress' in inventory ? 6 : 3, inventory };
      const snapshot = JSON.stringify({ ...body, digest: hashJson(body) });
      expect((await call('one', { ...command, snapshot })).status).toBe(422);
    }
    expect((await call('one', { ...command, snapshot: 'x'.repeat(1_210_000) })).status).toBe(413);
    const responses = await Promise.all([call('one', command), call('one', command)]);
    expect((await Promise.all(responses.map(async res => (await res.json()).repeated))).sort()).toEqual([false,true]);
    expect(await read('second-browser')).toEqual(guest);
    expect((await call('other', { ...command, owner: second })).status).toBe(409);
    expect((await read('other')).materials).toHaveLength(0);
    const spend = { type: 'spend', owner, id: randomUUID(), expected: hashJson(guest), costs: [{ materialId, quantity: 2 }] };
    expect((await call('one', spend)).status).toBe(200);
    expect((await call('second-browser', spend)).status).toBe(200);
    expect((await call('one', { ...spend, id: randomUUID() })).status).toBe(409);
    const gear = [{ instanceId: 'run:reward:7', itemId: 'item:warding_charm', rarity: 'rare' }] as const;
    expect(db.inventories.applyVerified(owner, 'craft-4', { grant: [{ materialId, quantity: 3 }], spend: [],
      xp: 7, learn: ['recipe:revive-kit'], deposit: gear, remove: [] }).ok).toBe(true);
    expect(await read('second-browser')).toMatchObject({ materials: [{ materialId, quantity: 56 }], gear,
      progress: { recipes: ['recipe:revive-kit'], xp: 7 } });
    db.revokeSession({ issuer, sessionId: 'one' });
    expect((await call('one')).status).toBe(401);
    db.deletePlayer(owner);
    expect((await call('second-browser')).status).toBe(410);
  } finally {
    service.closeAllConnections();
    if (service.listening) await new Promise(resolve => service.close(resolve));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
