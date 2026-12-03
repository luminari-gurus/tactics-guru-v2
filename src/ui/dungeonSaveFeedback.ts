// Only routine success/pending messages may be moved away from the header.
const routineSaveStatuses = new Set([
  'Saving dungeon…', 'Dungeon saved on this device', 'Exploration saved on this device',
  'Travel saved on this device', 'Continued saved dungeon',
]);
const rankedSuffix = '. Ranked dungeon. Replay inputs are being saved on this device.';

export function dungeonSaveFeedback(status: string): 'local' | 'ranked' | 'header' {
  if (routineSaveStatuses.has(status)) return 'local';
  if (status.endsWith(rankedSuffix) && routineSaveStatuses.has(status.slice(0, -rankedSuffix.length))) return 'ranked';
  return 'header';
}
