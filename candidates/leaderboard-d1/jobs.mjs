// Separate local Worker. Only D1 stores replay bytes and signed progress.
import { Buffer } from 'node:buffer';
import { referenceId, sweep } from './processing.mjs';
import { processDelivery } from './verifier.mjs';

const batchLimit = 4;
const retry = message => message.retry({ delaySeconds: 60 });
const send = (env, body) => env.FINISH_QUEUE.send(body, { contentType: 'text' });

export default {
  async queue(batch, env) {
    for (const [index, message] of batch.messages.entries()) {
      if (!referenceId(message.body)) {
        message.ack();
        continue;
      }
      if (index >= batchLimit) {
        retry(message);
        continue;
      }
      try {
        const status = await processDelivery(env.DB, message.body, Buffer.from(env.CHECKPOINT_KEY, 'hex'));
        // A fresh message keeps normal progress independent of retry limits.
        if (status === 'pending') await send(env, message.body);
      } catch {
        // A failed send can follow a committed checkpoint. Retry just this ID.
        retry(message);
        continue;
      }
      // Includes stale leases and skipped duplicates. The sweep owns recovery.
      message.ack();
    }
  },

  async scheduled(_controller, env) {
    const after = await env.DB.prepare('SELECT after_row FROM finish_sweep WHERE id = 1').first('after_row');
    const page = await sweep(env.DB, body => send(env, body), Date.now(), { after, limit: batchLimit });
    // Advance even past failed sends. An overlapping tick may already have moved on.
    await env.DB.prepare('UPDATE finish_sweep SET after_row = ? WHERE id = 1 AND after_row = ?')
      .bind(page.next ?? 0, after).run();
    if (page.failures.length) throw new Error('Finish sweep dispatch failed');
  },
};
