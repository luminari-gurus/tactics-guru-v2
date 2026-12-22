import { utf8Bytes } from '../domain/dungeonSaveEnvelope';
import { rankedInputLimits } from '../domain/rankedDungeonAdmission';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../domain/rankedDungeonFeatPolicy';
import { replayFirstRankedVictory } from '../domain/rankedDungeonReplay';
import { hasShape, isDenseArray } from '../domain/validation';
import { digest } from './rankedDungeonCapture';

const secondWind = 'class-feat:fighter:second-wind';
const choice = { type: 'feat', heroId: 'fighter', earnedTier: 2, candidateId: secondWind } as const;

/** Synthetic codec only. A committed first-victory journal may end in one
 * Second Wind input. Never consume a staged local pick or a supplied party. */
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
  const last = inputs.at(-1);
  const chosen = hasShape(last, Object.keys(choice)) && Object.entries(choice).every(([key, value]) => last[key] === value);
  if (chosen) inputs.pop();
  const victory = replayFirstRankedVictory(runId, seed, rankedDungeonFeatsL10, inputs);
  const fighter = victory?.party.find(hero => hero.heroId === 'fighter');
  if (!victory || !fighter) return null;
  const review = policy.fighter(fighter.xp, chosen ? secondWind : undefined);
  if (!review) return null;
  const next = { ...victory, revision: victory.revision + 1 };
  const state = chosen ? next : victory;
  if (journal.head.digest !== digest(state)) return null;
  const { admission, chunks } = journal;
  const earnedXp = fighter.xp;
  const head = { through: through + 1, digest: digest(next) };
  return {
    state, review,
    // Return proposed bytes only. A paired primary/journal writer is separate.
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
