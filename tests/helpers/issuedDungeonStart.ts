import { DungeonSession } from '../../src/app/DungeonSession';
import { freshRankedDungeon } from '../../src/domain/dungeon';
import type { RankedDungeonInput } from '../../src/domain/rankedDungeonAdmission';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { digest, RankedDungeonCapture } from '../../src/persistence/rankedDungeonCapture';
import type { RunStorageAccess } from '../../src/persistence/runStorage';
import type { ReplayCommand } from '../../src/domain/types';

export const playerId = 'aaabaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
export const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
export const secondRunId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeef';
export const fixtureAccount = { rankedOwner: playerId, rankedNamespace: 'fixture', canConnect: false,
  async retireRankedDungeon() {}, async rankedDungeonFinish() { throw Error('No settlement'); } };
export const journalKey = `fixture:ranked:v1:${playerId}:${runId}`;
const ruleset = { ...rankedDungeonFeatsL10, opensAt: 0, closesAt: 2, finishBy: 4 };

// The fake issuer checks the start window independently of the saved-run deadline.
export function enroll(id: string, seed: number, now: number) {
  const admission = { playerId, runId: id, seed, status: 'open' as const, createdAt: now,
    rulesetId: ruleset.id, ruleset };
  return now < ruleset.closesAt && issuedRankedDungeonFeats(admission, playerId, now) ? admission : null;
}

export function startIssued(storage: RunStorageAccess, seed: number, now: number) {
  const admission = enroll(runId, seed, now);
  if (!admission || storage.getItem(DUNGEON_KEYS.primary) !== null ||
      storage.getItem(DUNGEON_KEYS.backup) !== null || storage.getItem(journalKey) !== null) return null;
  const start = freshRankedDungeon(runId, seed, admission.ruleset);
  const saves = createDungeonStorage(() => storage);
  const zero = JSON.stringify({ admission, head: { digest: digest(start), through: 0 }, chunks: [] });
  storage.setItem(journalKey, zero);
  if (!saves.save(start).ok) throw Error('Cannot publish issued start');

  // Stage accepted session inputs until the first boundary the issued codec understands.
  // The ordinary ranked registry and capture.begin never admit this descriptor.
  const inputs: RankedDungeonInput[] = [];
  class OpeningCapture extends RankedDungeonCapture {
    override record(input: RankedDungeonInput) { inputs.push(input); }
    override rewindPending() { inputs.pop(); }
  }
  function resume() {
    const capture = new OpeningCapture(fixtureAccount, () => storage as Storage);
    const session = new DungeonSession(start, saves, null, () => 0, write => write(), capture);
    if (!session.continue(session.inspect())) throw Error('Cannot load issued opening');
    return session;
  }
  async function play(source: { seed: number; inputs: readonly unknown[] }) {
    if (source.seed !== seed || storage.getItem(journalKey) !== zero) throw Error('Opening changed');
    const [walk, combat] = source.inputs as [{ cells: number[] }, { decisions: (ReplayCommand | { type: 'reload' })[] }];
    let session = resume();
    for (const destination of walk.cells)
      if (!await session.step({ ...session.spatialBoundary, destination })) throw Error('Opening walk failed');
    let battle = await session.startEncounter();
    if (!battle) throw Error('No opening encounter');
    for (const decision of combat.decisions) {
      while (battle.phase === 'enemy') {
        const enemy = battle.nextEnemy();
        if (!enemy) throw Error('Enemy turn stalled');
        battle.finishPresentation(enemy.token);
      }
      if (decision.type === 'reload') {
        const atCommand = battle.state.commandCount;
        session.dispose();
        session = resume();
        battle = await session.startEncounter();
        if (!battle?.resumed || battle.state.commandCount !== atCommand) throw Error('Opening reload failed');
        inputs.push({ type: 'reload', atCommand });
        continue;
      }
      const step = decision.type === 'undoMove' ? battle.undoMove() : battle.prepare(decision).ok && battle.confirm();
      if (!step) throw Error('Opening decision failed');
      battle.finishPresentation(step.token);
    }
    const state = session.snapshot;
    if (battle.state.outcome !== 'playerWin' || !session.completedBattle || session.hasUnsavedProgress ||
        storage.getItem(journalKey) !== zero) throw Error('Missing issued victory');
    session.dispose();
    const head = { digest: digest(state), through: inputs.length };
    const journal = JSON.stringify({ admission, head, chunks: [{ runId, from: 0, inputs }] });
    storage.setItem(journalKey, journal);
    return { state, journal, inputs };
  }
  return { start, admission, play };
}
