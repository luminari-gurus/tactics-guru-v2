import type { DungeonState } from '../domain/dungeon';
import { decodeDungeon, utf8Bytes } from '../domain/dungeonSaveEnvelope';
import { rankedInputLimits, type RankedDungeonInput } from '../domain/rankedDungeonAdmission';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../domain/rankedDungeonFeatPolicy';
import { issuedDecision, issuedEncounterEntry } from '../domain/issuedDungeonEncounter';
import { replayFirstRankedProgress, replaySecondRankedCombat } from '../domain/rankedDungeonReplay';
import { hasShape, isDenseArray } from '../domain/validation';
import type { RunStorageAccess } from './runStorage';
import { isDungeonEnded } from './dungeonEndReceipt';
import { DUNGEON_KEYS } from './dungeonStorage';
import type { PlayerAccount } from '../accounts/playerAccount';
import { digest, rankedOwnerPrefix } from './rankedDungeonCapture';

const secondWind = 'class-feat:fighter:second-wind';
const choice = { type: 'feat', heroId: 'fighter', earnedTier: 2, candidateId: secondWind } as const;

/** Synthetic codec only. A committed first-victory journal may include one
 * Second Wind pick followed by one complete encounter. Never consume a staged local pick or a supplied party. */
export function replayIssuedFeatJournal(text: string, owner: string, now: number) {
  if (text.length > rankedInputLimits.bytes || utf8Bytes(text) > rankedInputLimits.bytes) return null;
  let journal: unknown;
  try { journal = JSON.parse(text); } catch { return null; }
  if (!hasShape(journal, ['admission', 'head', 'chunks']) ||
      !hasShape(journal.head, ['digest', 'through']) ||
      !isDenseArray(journal.chunks, rankedInputLimits.inputs)) return null;
  const issued = issuedRankedDungeonFeats(journal.admission, owner, now);
  if (!issued) return null;
  const { runId, seed, policy } = issued;
  const inputs: unknown[] = [];
  for (const chunk of journal.chunks) {
    if (!hasShape(chunk, ['runId', 'from', 'inputs']) || chunk.runId !== runId || chunk.from !== inputs.length ||
        !isDenseArray(chunk.inputs, rankedInputLimits.chunk) || !chunk.inputs.length) return null;
    inputs.push(...chunk.inputs);
    if (inputs.length > rankedInputLimits.inputs) return null;
  }
  const through = inputs.length;
  if (journal.head.through !== through) return null;
  const index = inputs.findIndex(input => hasShape(input, Object.keys(choice)) &&
    Object.entries(choice).every(([key, value]) => input[key] === value));
  const chosen = index >= 0;
  const progress = replayFirstRankedProgress(runId, seed, rankedDungeonFeatsL10, chosen ? inputs.slice(0, index) : inputs);
  if (!progress) return null;
  const victory = progress.dungeon;
  const fighter = victory.party.find(hero => hero.heroId === 'fighter');
  if (!fighter) return null;
  const review = policy.fighter(fighter.xp, chosen ? secondWind : undefined);
  if (!review) return null;
  const next = { ...victory, revision: victory.revision + 1 };
  let state = chosen ? next : victory;
  const continued = chosen && index + 1 < through;
  if (continued) {
    const cells: number[] = [], decisions: unknown[] = [];
    for (const input of inputs.slice(index + 1)) {
      if (!decisions.length && hasShape(input, ['type', 'destination']) && input.type === 'walk' &&
          typeof input.destination === 'number' && Number.isSafeInteger(input.destination)) cells.push(input.destination);
      else if (hasShape(input, ['type', 'decision']) && input.type === 'combat' && issuedDecision(input.decision))
        decisions.push(input.decision);
      else return null;
    }
    const entry = issuedEncounterEntry(next, cells, secondWind);
    const resolved = entry && replaySecondRankedCombat(progress, entry, decisions);
    if (!resolved) return null;
    state = resolved;
  }
  if (journal.head.digest !== digest(state)) return null;
  const { admission, chunks } = journal;
  const earnedXp = fighter.xp;
  const head = { through: through + 1, digest: digest(next) };
  return {
    state, review,
    // Return proposed bytes only. A paired primary/journal writer is separate.
    appendEncounter(at: number, suffix: readonly RankedDungeonInput[], expectedDigest: string): { text: string; state: DungeonState } | null {
      if (!chosen || continued || at < now || !suffix.length || through + suffix.length > rankedInputLimits.inputs) return null;
      const updated = [...chunks];
      for (let i = 0; i < suffix.length; i += rankedInputLimits.chunk) {
        updated.push({ runId, from: through + i, inputs: suffix.slice(i, i + rankedInputLimits.chunk) });
      }
      const head = { through: through + suffix.length, digest: expectedDigest };
      const proposed = JSON.stringify({ admission, head, chunks: updated });
      const verified = replayIssuedFeatJournal(proposed, owner, at);
      if (!verified) return null;
      if (verified.state.phase !== 'defeat') return { text: proposed, state: verified.state };
      // Keep feat inputs in their own codec. The legacy group encoder cannot represent picks.
      const finish = { at, status: 'pending', replay: proposed };
      const text = JSON.stringify({ admission, head, chunks: [], finish });
      return utf8Bytes(text) <= rankedInputLimits.bytes ? { text, state: verified.state } : null;
    },
    appendSecondWind(at: number) {
      // The offer may have been left open until the issued attempt expired.
      if (chosen || through === rankedInputLimits.inputs || at < now) return null;
      const current = issuedRankedDungeonFeats(admission, owner, at);
      if (!current?.policy.fighter(earnedXp, secondWind)?.pick) return null;
      const updated = JSON.stringify({ admission, head, chunks: [...chunks, { runId, from: through, inputs: [choice] }] });
      return utf8Bytes(updated) <= rankedInputLimits.bytes ? updated : null;
    },
  };
}

/** Read local evidence only. The freeze time is never a server receipt or
 * permission to submit a first finish after finishBy. */
export function readIssuedFinish(storage: RunStorageAccess,
  account: Pick<PlayerAccount, 'rankedOwner' | 'rankedNamespace'>, runId: string) {
  try {
    const owner = account.rankedOwner;
    if (!owner) return null;
    const key = rankedOwnerPrefix(account.rankedNamespace, owner) + runId;
    const text = storage.getItem(key);
    const primary = storage.getItem(DUNGEON_KEYS.primary);
    if (!text || !primary || utf8Bytes(text) > rankedInputLimits.bytes || isDungeonEnded(storage, runId)) return null;
    const journal: unknown = JSON.parse(text);
    if (!hasShape(journal, ['admission', 'head', 'chunks', 'finish']) || !isDenseArray(journal.chunks, 0) ||
        !hasShape(journal.finish, ['at', 'status', 'replay'])) return null;
    const { at, status, replay } = journal.finish;
    if (typeof at !== 'number' || status !== 'pending' || typeof replay !== 'string' ||
        issuedRankedDungeonFeats(journal.admission, owner, at)?.runId !== runId) return null;
    const saved = decodeDungeon(primary);
    if (!saved.ok || saved.state.id !== runId || saved.state.phase !== 'defeat') return null;
    const inner = JSON.parse(replay);
    if (JSON.stringify(inner.admission) !== JSON.stringify(journal.admission) ||
        JSON.stringify(inner.head) !== JSON.stringify(journal.head)) return null;
    const verified = replayIssuedFeatJournal(replay, owner, at);
    if (account.rankedOwner !== owner || verified?.state.phase !== 'defeat' || digest(verified.state) !== digest(saved.state) ||
        storage.getItem(key) !== text || storage.getItem(DUNGEON_KEYS.primary) !== primary || isDungeonEnded(storage, runId)) return null;
    return { at, status, replay } as const;
  } catch { return null; }
}
