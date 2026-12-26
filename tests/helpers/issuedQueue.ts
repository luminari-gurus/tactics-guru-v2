import { expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { processIssuedFeatFinish, submitIssuedFeatFinish } from '../../src/server/leaderboard/issuedFeatFinish';
import route from '../fixtures/replays/ranked-dungeon-v2-vault.json' with { type: 'json' };

import { playerId as player, runId } from './issuedDungeonStart';

export async function withIssuedQueue(page: Page, play: () => Promise<unknown>, expectedWins = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'issued-journey-'));
  const file = join(dir, 'fixture.sqlite');
  const store = new LeaderboardStore(file);
  const sql = new DatabaseSync(file);
  const requests: string[] = [];
  let replay = '';
  let now = 3;
  try {
    store.publishRuleset({ ...rankedDungeonFeatsL10, opensAt: 0, closesAt: 2, finishBy: 4 });
    sql.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fixture', 'Robin', 0)").run(player);
    sql.prepare(`INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
      VALUES (?, ?, 'fixture', ?, ?, 'open', 1, 'Robin')`).run(runId, player, rankedDungeonFeatsL10.id, route.seed);
    await page.exposeFunction('fixtureRequest', (path: string, method: string, body?: string) => {
      expect(path).toBe('attempts/' + runId + '/finish');
      requests.push(method);
      if (body === undefined) return store.finishes.receipt(player, runId);
      replay = body;
      const attempt = store.getAttempt(player, runId)!;
      expect(JSON.parse(body).admission).toEqual({ ...attempt, ruleset: { ...attempt.ruleset, featVersion: rankedDungeonFeatsL10.featVersion } });
      return submitIssuedFeatFinish(store, player, runId, body, now);
    });
    page.on('pageerror', error => { throw error; });
    await play();
    await expect(page.getByText('Check result')).toBeVisible();
    expect(store.finishes.receipt(player, runId)?.status).toBe('pending');
    now = 5;
    await page.clock.setFixedTime(new Date(now));
    expect(processIssuedFeatFinish(store, () => now)).toBe(true);
    expect(processIssuedFeatFinish(store, () => now)).toBeUndefined();
    expect(submitIssuedFeatFinish(store, player, runId, replay, now)).toEqual({ runId, status: 'verified' });
    await page.getByRole('button', { name: 'Check result' }).tap();
    await expect(page.getByRole('button', { name: 'verified' })).toHaveText('verified');
    expect(requests).toEqual(['POST', 'GET']);
    expect(store.getAttempt(player, runId)?.status).toBe('finished');
    expect(sql.prepare('SELECT run_id, battles_won, floors_cleared FROM ranked_results').all())
      .toEqual([{ run_id: runId, battles_won: expectedWins, floors_cleared: 0 }]);
  } finally {
    sql.close();
    store.close();
    rmSync(dir, { recursive: true });
  }
}
