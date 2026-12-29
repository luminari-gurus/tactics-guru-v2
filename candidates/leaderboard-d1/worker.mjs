import { dungeonStandingsLimit } from '../../src/domain/rankedDungeonStandings.ts';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions.ts';
import { catalog, standings } from './ranking.mjs';

const { scoringVersion } = rankedDungeonV1;

async function publicRows(rows) {
  const counts = new Map();
  for (const { alias } of rows) {
    const key = alias.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Promise.all(rows.map(async ({ player_id, alias, rank, floorsCleared, battlesWon }) => {
    const row = { alias, rank, floorsCleared, battlesWon };
    if (counts.get(alias.toLowerCase()) > 1) {
      const input = new TextEncoder().encode('leaderboard-alias:' + player_id);
      const digest = await crypto.subtle.digest('SHA-256', input);
      row.aliasTag = Array.from(new Uint8Array(digest, 0, 4), byte => byte.toString(16).padStart(2, '0')).join('');
    }
    return row;
  }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    const send = (status, body) => Response.json(body, { status, headers });
    if (url.pathname !== '/leaderboard/standings') return send(404, { error: 'notFound' });

    headers.set('Vary', 'Origin');
    const origin = request.headers.get('Origin');
    if (origin !== null) {
      if (!Array.isArray(env.ORIGINS) || !env.ORIGINS.includes(origin)) return send(403, { error: 'originDenied' });
      headers.set('Access-Control-Allow-Origin', origin);
    }
    if (request.method !== 'GET') {
      headers.set('Allow', 'GET');
      return send(405, { error: 'methodNotAllowed' });
    }
    if (env.PUBLIC_READS !== true) return send(503, { error: 'publicLeaderboardClosed' });
    const requested = url.searchParams.getAll('ruleset');
    if (requested.length > 1 || requested[0] === '') return send(400, { error: 'invalidRuleset' });

    try {
      const now = Date.now();
      const selected = requested[0] ?? null;
      const [boards, scores] = await env.DB.batch([
        env.DB.prepare(catalog).bind(now, scoringVersion),
        env.DB.prepare(standings).bind(now, scoringVersion, selected, selected, dungeonStandingsLimit),
      ]);
      const rulesets = boards.results.map(board => board.id);
      if (selected !== null && !rulesets.includes(selected)) return send(404, { error: 'rulesetNotFound' });
      const id = selected ?? rulesets[0];
      return send(200, {
        rulesets, ruleset: id ? { id, scoringVersion } : null, rows: await publicRows(scores.results),
      });
    } catch {
      return send(500, { error: 'internalError' });
    }
  },
};
