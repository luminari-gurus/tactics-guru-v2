// Newest first. Both fictional boards are open and use the same scoring version.
export const boards = ['moon', 'sun'];
const scoringVersion = 'floors-then-battles-v1';

function result(id, player, alias, floors, battles, time, deleted = false, excluded = false) {
  return { id, player, alias, floors, battles, time, deleted, excluded };
}

export const fixtures = [
  result('b', 'p1', 'Comet', 4, 13, 3),
  result('a', 'p2', 'Nova', 4, 13, 3),
  result('c', 'p3', 'Echo', 4, 12, 1),
  result('d', 'p4', 'echo', 3, 11, 1),
  result('e', 'p1', 'Older', 3, 11, 1),
  result('f', 'p1', 'Later', 4, 13, 4),
  result('g', 'p5', null, 6, 18, 1),
  result('h', 'p6', 'Gone', 6, 18, 1, true),
  result('i', 'p3', 'Removed', 6, 18, 1, false, true),
  result('j', 'p7', 'First', 4, 13, 2),
  ...Array.from({ length: 100 }, (_, i) => result('z' + i, 'q' + i, 'Star' + i, 1, 3, i)),
];

// One immutable trusted completion is both the receipt and the standings source.
export const schema = `CREATE TABLE IF NOT EXISTS finishes (
  board TEXT, run TEXT, player TEXT, alias TEXT, floors INTEGER, battles INTEGER,
  accepted INTEGER, eligible INTEGER, PRIMARY KEY (board, run)
)`;

export function completion(board, row) {
  const { id, player, alias, floors, battles, time, deleted, excluded } = row;
  return [
    ['INSERT INTO finishes VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(board, run) DO NOTHING',
      board, id, player, alias, floors, battles, time, Number(!deleted && !excluded)],
    ['SELECT run AS runId FROM finishes WHERE board = ? AND run = ?', board, id],
  ];
}

export function standings(board) {
  const score = 'floors DESC, battles DESC';
  const display = score + ', accepted, run';
  return [`WITH candidates AS (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY player ORDER BY ${display}) AS ordinal
    FROM finishes WHERE board = ? AND eligible = 1 AND alias IS NOT NULL
  )
  SELECT player, alias, floors AS floorsCleared, battles AS battlesWon,
    RANK() OVER (ORDER BY ${score}) AS rank
  FROM candidates WHERE ordinal = 1 ORDER BY ${display} LIMIT 20`, board];
}

async function publicRows(rows) {
  const keys = rows.map(row => row.alias.toLowerCase());
  return Promise.all(rows.map(async ({ player, ...row }, i) => {
    if (keys.indexOf(keys[i]) !== keys.lastIndexOf(keys[i])) {
      const bytes = new TextEncoder().encode('leaderboard-alias:' + player);
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      row.aliasTag = Array.from(new Uint8Array(hash, 0, 4), b => b.toString(16).padStart(2, '0')).join('');
    }
    return row;
  }));
}

export async function readBoard(board, rows) {
  const ruleset = boards.includes(board) ? { id: board, scoringVersion } : null;
  return { rulesets: boards, ruleset, rows: await publicRows(rows) };
}
