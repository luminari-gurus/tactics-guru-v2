import type { DungeonState } from '../domain/dungeon';
import { utf8Bytes } from '../domain/dungeonSaveEnvelope';
import { rankedInputLimits, type RankedDungeonInput } from '../domain/rankedDungeonAdmission';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../domain/rankedDungeonFeatPolicy';
import { issuedDecision, issuedEncounterEntry } from '../domain/issuedDungeonEncounter';
import { replayFirstRankedProgress, replaySecondRankedCombat } from '../domain/rankedDungeonReplay';
import { hasShape, isDenseArray } from '../domain/validation';
import { digest } from './rankedDungeonCapture';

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
    appendVictory(at: number, suffix: readonly RankedDungeonInput[], expectedDigest: string): { text: string; state: DungeonState } | null {
      if (!chosen || continued || at < now || !suffix.length || through + suffix.length > rankedInputLimits.inputs) return null;
      const updated = [...chunks];
      for (let i = 0; i < suffix.length; i += rankedInputLimits.chunk) {
        updated.push({ runId, from: through + i, inputs: suffix.slice(i, i + rankedInputLimits.chunk) });
      }
      const proposed = JSON.stringify({ admission, head: { through: through + suffix.length, digest: expectedDigest }, chunks: updated });
      const verified = replayIssuedFeatJournal(proposed, owner, at);
      return verified && { text: proposed, state: verified.state };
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
