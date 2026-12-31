import { parentPort, workerData } from 'node:worker_threads';
import { verifyRankedShopRequest } from '../../domain/rankedDungeonReplay';

if (!parentPort) throw Error('Trade verifier must run on a private worker');
const { text, attempt, playerId } = workerData;
const result = await verifyRankedShopRequest(text, attempt, playerId, async () => true);
parentPort.postMessage(result);
