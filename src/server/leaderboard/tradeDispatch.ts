import { Worker } from 'node:worker_threads';
import type { verifyRankedShopRequest } from '../../domain/rankedDungeonReplay';

/** One private verifier at a time per API process. Never enqueue unbounded
 * request bodies. A busy or failed verifier leaves the ledger unchanged.
 * A trade replays the whole run so far, and the four-floor run in
 * docs/ranked-dungeon-verification.md took 13 s. Too short a limit would
 * refuse every later trade in a long run. The browser waits slightly longer. */
export function createTradeDispatch(filename: string, timeoutMs = 30_000): typeof verifyRankedShopRequest {
  let running = false;
  return async (text, attempt, playerId, authorized) => {
    if (running) throw Error('Trade verifier busy');
    running = true;
    try {
      if (!await authorized()) return null;
      const worker = new Worker(filename, {
        workerData: { text, attempt, playerId },
        execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32 },
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise<Awaited<ReturnType<typeof verifyRankedShopRequest>>>((resolve, reject) => {
          timer = setTimeout(() => reject(Error('Trade verification timed out')), timeoutMs);
          worker.once('message', resolve);
          worker.once('error', reject);
          worker.once('exit', () => reject(Error('Trade worker exited before replying')));
        });
      } finally {
        clearTimeout(timer);
        await worker.terminate();
      }
    } finally { running = false; }
  };
}
