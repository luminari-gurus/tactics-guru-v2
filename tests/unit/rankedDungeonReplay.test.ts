import { it } from 'vitest';
import { journeys, runFixture } from './rankedDungeonReplayFixture';

it.each(journeys)('replays pinned dungeon inputs with %s', async (mode, source) => {
  await runFixture(mode, source);
}, 60_000);
