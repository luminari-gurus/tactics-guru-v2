import { it } from 'vitest';
import { v1Journeys, runFixture } from './rankedDungeonReplayFixture';

it.each(v1Journeys)('replays pinned dungeon inputs with %s', async (mode, source) => {
  await runFixture(mode, source);
}, 60_000);
