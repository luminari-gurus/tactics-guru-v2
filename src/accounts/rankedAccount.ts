import { isPlayableDungeonAdmission } from '../domain/rankedDungeonAdmission';
import { rankedFinishRejections, type RankedFinishReceipt } from '../domain/rankedDungeonFinish';
import { isPersonalDungeonRecords } from '../domain/rankedDungeonStandings';
import { isPlainRecord } from '../domain/validation';

export class AccountError extends Error {
  constructor(readonly code: string) { super(code); }
}

/** The API replays the run so far before it accepts a trade. Outlast its own 30 s limit. */
const tradeWait = 35_000;

export interface RequestTarget { owner?: string; revision?: number; wait?: number }

export abstract class RankedAccount {
  abstract readonly rankedOwner: string | undefined;
  abstract readonly rankedNamespace: string;
  abstract syncInventory(owner: string): Promise<boolean>;
  protected abstract request(path: string, method: string, body?: object | string, target?: RequestTarget): Promise<unknown>;

  rankedStartStorageKey(owner: string) {
    return `${this.rankedNamespace}:ranked-start:${owner}`;
  }

  pendingRankedStart(owner: string): string | undefined {
    if (this.rankedOwner !== owner) return;
    try {
      const key = sessionStorage.getItem(this.rankedStartStorageKey(owner));
      if (key && /^[A-Za-z0-9_-]{1,128}$/.test(key)) return key;
    } catch { /* This browser cannot recover a pending start without tab storage. */ }
  }

  async startRankedDungeon(owner: string, startKey: string, mode: 'start' | 'recover' = 'start') {
    // Recover or start with the server's committed profile even when a
    // separate guest source needs repair. Never borrow the unconfirmed copy.
    if (mode === 'start') await this.syncInventory(owner);
    const data = await this.request(mode === 'recover' ? 'attempts/recover' : 'attempts', 'POST', { startKey }, { owner });
    if (!isPlayableDungeonAdmission(data, owner)) {
      if (isPlainRecord(data) && data.playerId === owner && ['abandoned', 'replaced', 'finished'].includes(String(data.status)))
        throw new AccountError('rankedAttemptClosed');
      throw new AccountError('rankedAdmissionUnavailable');
    }
    return data;
  }

  async retireRankedDungeon(owner: string, runId: string, status: 'abandoned' | 'replaced') {
    await this.request(`attempts/${runId}`, 'PATCH', { status }, { owner });
  }

  async rankedShop(owner: string, runId: string, proposal?: string) {
    if (!/^[a-f0-9-]{36}$/.test(runId)) throw new AccountError('unavailable');
    return this.request(`attempts/${runId}/shop`, proposal === undefined ? 'GET' : 'POST', proposal,
      { owner, ...(proposal !== undefined && { wait: tradeWait }) });
  }

  async rankedDungeonFinish(owner: string, runId: string, replay?: string): Promise<RankedFinishReceipt> {
    const data = await this.request(`attempts/${runId}/finish`, replay === undefined ? 'GET' : 'POST', replay, { owner });
    if (isPlainRecord(data) && data.runId === runId) {
      if (data.status === 'pending' || data.status === 'verified') return { runId, status: data.status };
      const reason = rankedFinishRejections.find(reason => reason === data.reason);
      if (data.status === 'rejected' && reason) return { runId, status: 'rejected', reason };
    }
    throw new AccountError('unavailable');
  }

  async personalDungeonRecords(owner: string) {
    const data = await this.request('records', 'GET', undefined, { owner });
    if (!isPersonalDungeonRecords(data)) throw new AccountError('unavailable');
    return data;
  }
}
