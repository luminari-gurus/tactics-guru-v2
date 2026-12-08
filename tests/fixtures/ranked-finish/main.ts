import { freshDungeon } from '../../../src/domain/dungeon';
import { rankedDungeonV2 } from '../../../src/domain/rankedDungeonVersions';
import { RankedDungeonCapture } from '../../../src/persistence/rankedDungeonCapture';
import { rankedFinishMessage } from '../../../src/persistence/rankedFinishOutbox';
import { showRankedFinishReceipts } from '../../../src/ui/rankedFinishes';
import type { RankedFinishReceipt } from '../../../src/domain/rankedDungeonFinish';

const owner = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const admission = { playerId: owner, runId, seed: 64, status: 'open' as const, createdAt: 1,
  rulesetId: rankedDungeonV2.id, ruleset: { ...rankedDungeonV2, opensAt: 0, closesAt: 2, finishBy: 3 } };
let resolve: ((value: RankedFinishReceipt) => void) | undefined;
const requests: { owner: string; replay?: string }[] = [];
const account = { rankedOwner: owner as string | undefined, rankedNamespace: 'synthetic', canConnect: true,
  async retireRankedDungeon() {},
  rankedDungeonFinish(player: string, _run: string, replay?: string): Promise<RankedFinishReceipt> {
    requests.push({ owner: player, replay });
    return new Promise(done => { resolve = done; });
  } };
const capture = new RankedDungeonCapture(account);
const start = freshDungeon(runId, 64, rankedDungeonV2.encounterPolicy, true);
if (!capture.begin(admission, start)) throw Error('fixture admission failed');
capture.attach(start);
if (capture.save({ ...start, phase: 'defeat' }, () => true) !== 'saved') throw Error('fixture save failed');
const defeat = document.querySelector<HTMLElement>('#defeat')!;
const hall = document.querySelector<HTMLElement>('#hall')!;
function render() {
  const entry = capture.finishStatuses().find(item => item.runId === runId);
  defeat.textContent = entry ? rankedFinishMessage(entry.finish) : '';
  showRankedFinishReceipts(hall, capture);
}
render();
Object.assign(window, { fixture: {
  requests,
  render,
  setOwner(value: string | undefined) { account.rankedOwner = value; capture.accountChanged(); render(); },
  async reply(status: 'pending' | 'verified') { resolve?.({ runId, status }); await capture.flushFinishes(); render(); },
  flush() { void capture.flushFinishes().then(render); },
} });
