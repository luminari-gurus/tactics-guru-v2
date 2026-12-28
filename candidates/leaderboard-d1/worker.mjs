import { dungeonStandingsLimit } from '../../src/domain/rankedDungeonStandings.ts';
import { rankedDungeonV1 } from '../../src/domain/rankedDungeonVersions.ts';

const { scoringVersion } = rankedDungeonV1;
const available = `SELECT id FROM rulesets WHERE opens_at <= ? AND scoring_version = ?`;
const order = 'ORDER BY opens_at DESC, id';
const catalog = `${available} ${order}`;
const scoreOrder = 'floors_cleared DESC, battles_won DESC';
const displayOrder = scoreOrder + ', accepted_at, run_id';

// Select the board inside the same batch as the catalog so rollover cannot
// pair one board's rows with another board's metadata.
const standings = `WITH eligible AS (
  SELECT player_id, run_id, run_alias, floors_cleared, battles_won, accepted_at,
    ROW_NUMBER() OVER (PARTITION BY player_id ORDER BY ${displayOrder}) AS personal
  FROM ranked_attempts
  JOIN ranked_results USING (run_id)
  JOIN player_profiles ON player_profiles.id = player_id
  LEFT JOIN ranked_disqualifications USING (run_id)
  WHERE ruleset_id = (${available} AND (? IS NULL OR id = ?) ${order} LIMIT 1)
    AND run_alias IS NOT NULL AND deleted_at IS NULL AND disqualified_at IS NULL
)
SELECT player_id, run_alias AS alias, RANK() OVER (ORDER BY ${scoreOrder}) AS rank,
  floors_cleared AS floorsCleared, battles_won AS battlesWon
FROM eligible WHERE personal = 1 ORDER BY ${displayOrder} LIMIT ?`;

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
