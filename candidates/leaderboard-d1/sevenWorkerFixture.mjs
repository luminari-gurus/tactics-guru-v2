// Test-only local consumer for a disposable database containing one issued run.
// Never select a verifier by guessing a token format in a shared queue.
import { Buffer } from 'node:buffer';
import { hashJson } from '../../src/domain/contentIdentity.ts';
import { scoreRankedDungeon } from '../../src/domain/rankedDungeon.ts';
import { playerFeatPins } from '../../src/domain/rankedDungeonProductionFeats.ts';
import { decodeProductionWorld } from '../../src/domain/rankedProductionSave.ts';
import jobs from './jobs.mjs';
import { claimMessage, complete, referenceId, renew } from './processing.mjs';
import { startSevenSlices } from './sevenSlices.mjs';

function terminal(slice, attempt) {
  if (slice.status !== 'complete') throw new Error('Invalid fixture replay');
  const { state } = decodeProductionWorld(JSON.parse(slice.checkpoint).world, playerFeatPins);
  const score = scoreRankedDungeon(state, attempt, attempt.playerId, playerFeatPins);
  if (!score) throw new Error('Invalid fixture score');
  return { status: 'verified', score, stateHash: hashJson(state) };
}

export default {
  scheduled: jobs.scheduled,
  async queue(batch, env) {
    for (const message of batch.messages) {
      if (referenceId(message.body) !== env.FIXTURE_ID) throw new Error('Unexpected fixture reference');
      const now = () => env.FIXTURE_NOW ?? Date.now();
      const lease = await claimMessage(env.DB, message.body, now());
      if (lease) {
        const advance = startSevenSlices(lease, Buffer.from(env.CHECKPOINT_KEY, 'hex'));
        if (!advance) {
          message.retry({ delaySeconds: 60 });
          continue;
        }
        const slice = advance();
        const output = slice.status === 'pending' ? slice : terminal(slice, lease.attempt);
        if (await renew(env.DB, lease, now())) {
          const committed = await complete(env.DB, lease, output, now());
          if (committed === 'invalidScore') throw new Error('Invalid fixture score');
          if (committed && slice.status === 'pending') {
            // Omit the producer for controlled interruptions after commit.
            if (!env.FINISH_QUEUE) {
              message.retry({ delaySeconds: 60 });
              continue;
            }
            await env.FINISH_QUEUE.send(message.body, { contentType: 'text' });
          }
        }
      }
      message.ack();
    }
  },
};
