import { expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { isRankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { prepareRankedDungeonReplay, verifyRankedDungeonReplay } from '../../src/domain/rankedDungeonReplay';
import { submitProductionFeatFinish, verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish';
import { productionFeatBoard, rankedDungeonV2 } from '../../src/domain/rankedDungeonVersions';
import { playerId, runId } from './issuedDungeonStart';

const namespace = 'tactics-guru:account:https://auth.example.com:/:https://api.example.com:session';
export const ordinaryJournalKey = namespace + ':ranked:v1:' + playerId + ':' + runId;

export async function withOrdinaryRankedQueue(page: Page, origin: string, seed: number,
  play: (closeEnrollment: () => Promise<void>) => Promise<void>, board: typeof rankedDungeonV2 | typeof productionFeatBoard = rankedDungeonV2) {
  const dir = mkdtempSync(join(tmpdir(), 'ordinary-ranked-'));
  const file = join(dir, 'fixture.sqlite');
  const store = new LeaderboardStore(file);
  const sql = new DatabaseSync(file);
  const now = Date.now();
  const ruleset = { ...board, opensAt: now - 1000, closesAt: now + 60_000, finishBy: now + 120_000 };
  let serverTime = now;
  const requests: string[] = [];
  let replay = '';
  try {
    store.publishRuleset(ruleset);
    sql.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fixture', 'Robin', ?)").run(playerId, now);
    await page.clock.setSystemTime(now);
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
      const reply = (json: unknown) => route.fulfill({ status: 200, headers, json });
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (url.origin === 'https://us.i.posthog.com') return reply({ flags: { 'global-leaderboard': { enabled: true } } });
      if (url.origin !== 'https://api.example.com') return route.abort();
      if (url.pathname === '/leaderboard/account/session' || url.pathname === '/leaderboard/account/profile')
        return reply({ id: playerId, alias: 'Robin' });
      const attempts = '/leaderboard/account/attempts';
      if (url.pathname !== attempts && url.pathname !== attempts + '/' + runId + '/finish') return route.abort();
      expect(request.headers().authorization).toBe('Bearer fixture.session.token');
      if (url.pathname === attempts) {
        expect(request.method()).toBe('POST');
        expect(serverTime).toBeLessThan(ruleset.closesAt);
        expect(request.postDataJSON()).toEqual({ startKey: expect.stringMatching(/^[A-Za-z0-9_-]{1,128}$/) });
        requests.push('start');
        // The fictional issuer pins the vault seed. The app must install the save and journal.
        sql.prepare(`INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
          VALUES (?, ?, ?, ?, ?, 'open', ?, 'Robin')`).run(runId, playerId, request.postDataJSON().startKey, ruleset.id, seed, serverTime);
        return reply(store.getAttempt(playerId, runId));
      }
      requests.push(request.method());
      if (request.method() === 'GET') return reply(store.finishes.receipt(playerId, runId));
      expect(request.method()).toBe('POST');
      expect(serverTime).toBe(ruleset.closesAt);
      replay = request.postData()!;
      if (board === productionFeatBoard) return reply(submitProductionFeatFinish(store, playerId, runId, replay, serverTime));
      const attempt = store.getAttempt(playerId, runId);
      if (!isRankedDungeonAdmission(attempt, playerId)) throw Error('Missing ranked admission');
      const prepared = prepareRankedDungeonReplay(replay, attempt, playerId);
      return reply(store.finishes.enqueue(playerId, runId, replay, prepared.ok ? undefined : prepared.reason, serverTime));
    });
    await page.addInitScript(({ namespace, playerId }) => {
      if (!localStorage.getItem(namespace)) localStorage.setItem(namespace, JSON.stringify({
        token: 'fixture.session.token', owner: playerId, expiresAt: Date.now() + 600_000 }));
    }, { namespace, playerId });
    await play(async () => {
      serverTime = ruleset.closesAt;
      await page.clock.setSystemTime(serverTime);
      expect(store.startAttempt(playerId, 'after-close', () => serverTime)).toBeUndefined();
    });
    const defeat = page.locator('#dungeon-screen');
    await expect(defeat).toContainText('Ranked finish pending verification.');
    serverTime = ruleset.finishBy + 1;
    await page.clock.setSystemTime(serverTime);
    if (board === productionFeatBoard) {
      const key = Buffer.alloc(32, 1);
      for (const status of ['pending', 'verified']) {
        const job = store.finishes.claimForWorker(serverTime);
        if (!job || job.receivedAt !== ruleset.closesAt) throw Error('Missing feat replay');
        const output = verifyProductionFeatFinish(job, key);
        expect(output.status).toBe(status);
        expect(store.finishes.complete(job, output, serverTime)).toBe(true);
      }
    } else {
      const job = store.finishes.claim(serverTime);
      if (!job) throw Error('Missing queued replay');
      const result = verifyRankedDungeonReplay(job.replay, job.attempt, playerId);
      if (!result.ok) throw Error(result.reason);
      expect(store.finishes.complete(job, { status: 'verified', score: result.score, stateHash: result.stateHash }, serverTime)).toBe(true);
    }
    expect(store.finishes.enqueue(playerId, runId, replay, undefined, serverTime)).toEqual({ runId, status: 'verified' });
    expect(store.finishes.claimForWorker(serverTime)).toBeUndefined();
    expect(store.getAttempt(playerId, runId)?.status).toBe('finished');
    await expect(defeat).toContainText('Ranked finish verified.', { timeout: 20_000 });
    expect(requests.filter(method => method !== 'GET')).toEqual(['start', 'POST']);
    expect(requests).toContain('GET');
    expect(sql.prepare('SELECT run_id, battles_won, floors_cleared FROM ranked_results').all())
      .toEqual([{ run_id: runId, battles_won: 1, floors_cleared: 0 }]);
  } finally {
    sql.close();
    store.close();
    rmSync(dir, { recursive: true });
  }
}
