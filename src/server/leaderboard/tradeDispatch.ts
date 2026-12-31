import { Worker } from 'node:worker_threads';
import type { verifyRankedShopRequest } from '../../domain/rankedDungeonReplay';

/** One private verifier at a time per API process. Never enqueue unbounded
 * request bodies. A busy or failed verifier leaves the ledger unchanged. */
export function createTradeDispatch(filename: string, timeoutMs = 5000): typeof verifyRankedShopRequest {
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
