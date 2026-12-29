const available = `SELECT id FROM rulesets WHERE opens_at <= ? AND scoring_version = ?`;
const order = 'ORDER BY opens_at DESC, id';
export const current = `${available} ${order} LIMIT 1`;
export const catalog = `${available} ${order}`;
const scoreOrder = 'floors_cleared DESC, battles_won DESC';
const displayOrder = scoreOrder + ', accepted_at, run_id';

// Select the board inside the same batch as the catalog so rollover cannot
// pair one board's rows with another board's metadata.
const ranked = board => `WITH eligible AS (
  SELECT player_id, run_id, run_alias, floors_cleared, battles_won, accepted_at,
    ROW_NUMBER() OVER (PARTITION BY player_id ORDER BY ${displayOrder}) AS personal
  FROM ranked_attempts
  JOIN ranked_results USING (run_id)
  JOIN player_profiles ON player_profiles.id = player_id
  LEFT JOIN ranked_disqualifications USING (run_id)
  WHERE ruleset_id = (${board})
    AND run_alias IS NOT NULL AND deleted_at IS NULL AND disqualified_at IS NULL
), ranked AS (
  SELECT *, RANK() OVER (ORDER BY ${scoreOrder}) AS rank FROM eligible WHERE personal = 1
)`;
const fields = `run_alias AS alias, rank,
  floors_cleared AS floorsCleared, battles_won AS battlesWon`;
const selected = `${available} AND (? IS NULL OR id = ?) ${order} LIMIT 1`;
const publicRows = board => `${ranked(board)} SELECT player_id, ${fields} FROM ranked ORDER BY ${displayOrder} LIMIT ?`;
export const standings = publicRows(selected);

// Check ownership after the public cutoff, including previously opened boards.
export const otherPublicAlias = `SELECT 1 FROM rulesets board
  WHERE board.opens_at <= ? AND board.scoring_version = ?
    AND EXISTS (SELECT 1 FROM (${publicRows('board.id')})
      WHERE alias = ? COLLATE NOCASE AND player_id <> ?)`;
export const personalBest = `${ranked(current)} SELECT ${fields} FROM ranked WHERE player_id = ?`;
