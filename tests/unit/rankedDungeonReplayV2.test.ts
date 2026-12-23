import { it } from 'vitest';
import { v2Journeys, runFixture } from './rankedDungeonReplayFixture';

it.each(v2Journeys)('replays pinned dungeon inputs with %s', async (mode, source) => {
  await runFixture(mode, source);
}, 60_000);
