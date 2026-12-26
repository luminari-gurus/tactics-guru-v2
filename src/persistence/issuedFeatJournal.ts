import { freshClassFeatLedger } from '../domain/classFeatProgression';
import { hashCanonical } from '../domain/contentIdentity';
import type { LocalRankedFinish } from './rankedFinishOutbox';
import type { DungeonState } from '../domain/dungeon';
import { decodeDungeon, utf8Bytes } from '../domain/dungeonSaveEnvelope';
import { rankedInputLimits, type RankedDungeonInput } from '../domain/rankedDungeonAdmission';
import { issuedRankedDungeonFeats, rankedDungeonFeatsL10 } from '../domain/rankedDungeonFeatPolicy';
import { issuedDecision, issuedEncounterEntry, isMageRevival,
  mageTierFourCheckpoint, tierFourCheckpoint, type IssuedStep } from '../domain/issuedDungeonEncounter';
import { issuedBattleLimit, replayFirstRankedProgress, replayIssuedRankedCombat } from '../domain/rankedDungeonReplay';
import { hasShape, isDenseArray } from '../domain/validation';
import type { RunStorageAccess } from './runStorage';
import { isDungeonEnded } from './dungeonEndReceipt';
import { createDungeonStorage, DUNGEON_KEYS, serializeBrowserDungeonWrite } from './dungeonStorage';
import type { PlayerAccount } from '../accounts/playerAccount';
import { digest, issuedCommitKey, rankedOwnerPrefix } from './rankedDungeonCapture';

const secondWind = 'class-feat:fighter:second-wind';
const choices = [
  { type: 'feat', heroId: 'fighter', earnedTier: 2, candidateId: secondWind },
  { type: 'feat', heroId: 'ranger', earnedTier: 2, candidateId: 'class-feat:ranger:mark-target' },
  { type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:frost-snare' },
] as const;

/** Synthetic codec only. A committed first-victory journal may include one
 * Tier 2 pick per hero before combat and earned Tier 4 picks at the sixth and ninth wins. */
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
  const index = inputs.findIndex(input => hasShape(input, Object.keys(choices[0])) && input.type === 'feat');
  const progress = replayFirstRankedProgress(runId, seed, rankedDungeonFeatsL10, index < 0 ? inputs : inputs.slice(0, index));
  if (!progress) return null;
  const { battles } = progress;
  const victory = progress.dungeon;
  const xp = (id: string) => victory.party.find(hero => hero.heroId === id)?.xp;
  const selected: (typeof choices[number])[] = [];
  let cursor = index < 0 ? through : index;
  while (cursor < through) {
    const raw = inputs[cursor];
    if (!hasShape(raw, Object.keys(choices[0])) || raw.type !== 'feat') break;
    const choice = choices.find(option => Object.entries(option).every(([key, value]) => raw[key] === value));
    if (!choice || selected.some(item => item.heroId === choice.heroId)) return null;
    const earned = xp(choice.heroId);
    if (earned === undefined || !policy[choice.heroId](earned, choice.candidateId)?.pick) return null;
    selected.push(choice);
    cursor++;
  }
  const candidateIds: string[] = selected.map(choice => choice.candidateId);
  const continued = cursor < through;
  let chosen: { earnedTier: 2 | 4; candidateId: string } | undefined = selected.at(-1);
  let state = { ...victory, revision: victory.revision + selected.length };
  let selectedCheckpoint: DungeonState | null = null;
  // Derive the next entitlement from each hero's replayed XP and prior choice.
  // Keep the first-victory codec restricted to its original three actions.
  type Hero = typeof choices[number]['heroId'];

  const spent = new Set<Hero>();
  function remaining(heroId: Hero) {
    if (!continued) {
      const earned = xp(heroId);
      if (earned === undefined || selected.some(choice => choice.heroId === heroId)) return null;
      return policy[heroId](earned)?.offer ?? null;
    }
    if (state.phase !== 'ready' || spent.has(heroId)) return null;
    if (battles.length !== tierFourCheckpoint && !(heroId === 'mage' && battles.length === mageTierFourCheckpoint)) return null;
    const hero = state.party.find(member => member.heroId === heroId);
    const prior = selected.find(choice => choice.heroId === heroId);
    if (!hero || !prior) return null;
    const picks = [{ earnedTier: prior.earnedTier, candidateId: prior.candidateId }];
    const view = policy.offers({ ...freshClassFeatLedger(heroId), xp: hero.xp, picks });
    return view?.pending === 1 && view.offer?.earnedTier === 4 ? view.offer : null;
  }
  function nextChoice(candidateId: unknown) {
    if (!continued) return choices.find(option => option.candidateId === candidateId &&
      !selected.some(prior => prior.heroId === option.heroId));
    for (const { heroId } of selected) {
      const option = remaining(heroId)?.options.find(option => option.id === candidateId);
      if (option) return { type: 'feat', heroId, earnedTier: 4, candidateId: option.id } as const;
    }
    return null;
  }
  while (cursor < through) {
    if (!chosen || (battles.length > 1 && selected.length !== choices.length) || battles.length >= issuedBattleLimit) return null;
    selectedCheckpoint = state;
    const steps: IssuedStep[] = [], decisions: unknown[] = [];
    while (cursor < through) {
      const input = inputs[cursor];
      if (hasShape(input, ['type', 'destination']) && input.type === 'walk' &&
          typeof input.destination === 'number' && Number.isSafeInteger(input.destination)) {
        if (decisions.length) break;
        steps.push(input.destination);
      } else if (decisions.length && hasShape(input, Object.keys(choices[0])) && input.type === 'feat') {
        break;
      } else if (!decisions.length && isMageRevival(input)) {
        steps.push(input);
      } else if (hasShape(input, ['type', 'decision']) && input.type === 'combat' && issuedDecision(input.decision, candidateIds))
        decisions.push(input.decision);
      else return null;
      cursor++;
    }
    const entry = issuedEncounterEntry(state, steps, candidateIds);
    const resolved = entry && replayIssuedRankedCombat(progress, entry, decisions);
    if (!resolved) return null;
    state = resolved;
    if (battles.length === tierFourCheckpoint || battles.length === mageTierFourCheckpoint) {
      while (cursor < through) {
        const raw = inputs[cursor];
        if (!hasShape(raw, Object.keys(choices[0])) || raw.type !== 'feat') break;
        cursor++;
        const choice = nextChoice(raw.candidateId);
        if (!choice || choice.heroId !== raw.heroId || choice.earnedTier !== raw.earnedTier) return null;
        spent.add(choice.heroId);
        candidateIds.push(choice.candidateId);
        chosen = choice;
        state = { ...state, revision: state.revision + 1 };
      }
    }
  }

  const fighterOffer = remaining('fighter'), rangerOffer = remaining('ranger'), mageOffer = remaining('mage');
  if (!chosen && !fighterOffer) return null;
  const review = chosen ? { offer: null, pick: { earnedTier: chosen.earnedTier, candidateId: chosen.candidateId } }
    : { offer: fighterOffer, pick: null };
  if (journal.head.digest !== digest(state)) return null;
  const { admission, chunks } = journal;
  const head = { through: through + 1, digest: digest({ ...state, revision: state.revision + 1 }) };
  return {
    state, review, candidateIds, fighterOffer, rangerOffer, mageOffer, selectedCheckpoint,
    // Return proposed bytes only. A paired primary/journal writer is separate.
    appendEncounter(at: number, suffix: readonly RankedDungeonInput[], expectedDigest: string): { text: string; state: DungeonState } | null {
      if (!chosen || battles.length >= issuedBattleLimit || state.phase !== 'ready' || at < now ||
          through + suffix.length > rankedInputLimits.inputs || suffix[0]?.type !== 'walk') return null;
      const updated = [...chunks];
      for (let i = 0; i < suffix.length; i += rankedInputLimits.chunk) {
        updated.push({ runId, from: through + i, inputs: suffix.slice(i, i + rankedInputLimits.chunk) });
      }
      const head = { through: through + suffix.length, digest: expectedDigest };
      const proposed = JSON.stringify({ admission, head, chunks: updated });
      const verified = replayIssuedFeatJournal(proposed, owner, at);
      // One write must resolve exactly one encounter from this checkpoint.
      if (!verified?.selectedCheckpoint || verified.candidateIds.length !== candidateIds.length ||
          digest(verified.selectedCheckpoint) !== digest(state)) return null;
      if (verified.state.phase !== 'defeat') return { text: proposed, state: verified.state };
      // Keep feat inputs in their own codec. The legacy group encoder cannot represent picks.
      const finish = { at, status: 'pending', replay: proposed };
      const text = JSON.stringify({ admission, head, chunks: [], finish });
      return utf8Bytes(text) <= rankedInputLimits.bytes ? { text, state: verified.state } : null;
    },
    appendChoice(at: number, candidateId: string) {
      // The offer may have been left open until the issued attempt expired.
      if (through === rankedInputLimits.inputs || at < now) return null;
      const current = issuedRankedDungeonFeats(admission, owner, at);
      const choice = nextChoice(candidateId);
      if (!choice || !current) return null;
      const hero = victory.party.find(member => member.heroId === choice.heroId);
      if (!continued && (!hero || !current.policy[choice.heroId](hero.xp, candidateId)?.pick)) return null;
      const updated = JSON.stringify({ admission, head, chunks: [...chunks, { runId, from: through, inputs: [choice] }] });
      return utf8Bytes(updated) <= rankedInputLimits.bytes ? updated : null;
    },
  };
}

type Owner = Pick<PlayerAccount, 'rankedOwner' | 'rankedNamespace'>;

function inspectFinish(storage: RunStorageAccess, account: Owner, runId: string,
  retry?: { staged: string | null; expected: string }) {
  const owner = account.rankedOwner;
  if (!owner || isDungeonEnded(storage, runId)) return null;
  const key = rankedOwnerPrefix(account.rankedNamespace, owner) + runId;
  const commitKey = issuedCommitKey(key);
  const text = storage.getItem(key);
  const commit = storage.getItem(commitKey);
  if (!text || utf8Bytes(text) > rankedInputLimits.bytes || (commit !== null && commit !== text)) return null;
  const journal: unknown = JSON.parse(text);
  const fields = ['admission', 'head', 'chunks', 'finish'];
  if ((!hasShape(journal, fields) && !hasShape(journal, [...fields, 'source'])) ||
      !isDenseArray(journal.chunks, 0) || !hasShape(journal.finish, ['at', 'status', 'replay'])) return null;
  const { at, status, replay } = journal.finish;
  if (typeof at !== 'number' || status !== 'pending' || typeof replay !== 'string' ||
      issuedRankedDungeonFeats(journal.admission, owner, at)?.runId !== runId) return null;
  // Reject impossible reads and retries before replaying the run.
  // These checks never authorize a write. Recheck the pair after replay and
  // the live window inside the primary write guard.
  const { source, admission } = journal;
  if (retry && (retry.staged !== text || typeof source !== 'string' ||
      JSON.stringify(admission) !== retry.expected)) return null;
  if (commit === null) {
    const primary = storage.getItem(DUNGEON_KEYS.primary);
    if (!primary) return null;
    if (retry && primary === source) {
      const now = Date.now();
      if (now < at || !issuedRankedDungeonFeats(admission, owner, now)) return null;
    } else {
      const saved = decodeDungeon(primary);
      if (!saved.ok || saved.state.id !== runId || saved.state.phase !== 'defeat') return null;
    }
  }
  const inner = JSON.parse(replay);
  if (JSON.stringify(inner.admission) !== JSON.stringify(journal.admission) ||
      JSON.stringify(inner.head) !== JSON.stringify(journal.head)) return null;
  const verified = replayIssuedFeatJournal(replay, owner, at);
  if (verified?.state.phase !== 'defeat' || !verified.selectedCheckpoint) return null;
  if (source !== undefined) {
    if (typeof source !== 'string') return null;
    const previous = decodeDungeon(source);
    if (!previous.ok || digest(previous.state) !== digest(verified.selectedCheckpoint)) return null;
  } else if (commit !== null) return null;
  const current = () => account.rankedOwner === owner && rankedOwnerPrefix(account.rankedNamespace, owner) + runId === key &&
    storage.getItem(key) === text && !isDungeonEnded(storage, runId);
  const paired = (primary: string | null) => {
    if (!primary) return false;
    const saved = decodeDungeon(primary);
    return saved.ok && saved.state.id === runId && saved.state.phase === 'defeat' &&
      digest(saved.state) === digest(verified.state) && storage.getItem(DUNGEON_KEYS.primary) === primary;
  };
  return { finish: { at, status, replay } as const, commit, commitKey, text, source, admission, owner,
    state: verified.state, current, paired };
}

/** Local freeze time never authorizes first submission. Keep pre-commit-format
 * evidence readable only while the matching terminal save is still present. */
export function readIssuedFinish(storage: RunStorageAccess, account: Owner, runId: string) {
  try {
    const record = inspectFinish(storage, account, runId);
    if (!record || (record.commit === null && !record.paired(storage.getItem(DUNGEON_KEYS.primary))) ||
        !record.current() || storage.getItem(record.commitKey) !== record.commit) return null;
    return record.finish;
  } catch { return null; }
}

/** Keep the committed journal and its exact duplicate immutable. A receipt
 * only describes this owner's specific committed evidence, never a staged save. */
export function issuedFinishOutbox(storage: Storage, account: Owner, runId: string) {
  const owner = account.rankedOwner;
  if (!owner) return;
  const journal = rankedOwnerPrefix(account.rankedNamespace, owner) + runId;
  const commit = issuedCommitKey(journal);
  const original = storage.getItem(commit);
  if (!original || storage.getItem(journal) !== original) return;
  const frozen = readIssuedFinish(storage, account, runId);
  if (!frozen) return;
  const key = 'issued-receipt:v1:' + journal + ':' + hashCanonical(original);
  const text = storage.getItem(key);
  let finish: LocalRankedFinish = frozen;
  if (text !== null) {
    const receipt: unknown = JSON.parse(text);
    if (hasShape(receipt, ['status']) && (receipt.status === 'verified' || receipt.status === 'pending'))
      finish = { at: frozen.at, status: receipt.status };
    else if (hasShape(receipt, ['status', 'reason']) && receipt.status === 'rejected' && typeof receipt.reason === 'string')
      finish = { at: frozen.at, status: 'rejected', reason: receipt.reason };
    else return;
  }
  const current = () => account.rankedOwner === owner && rankedOwnerPrefix(account.rankedNamespace, owner) + runId === journal &&
    storage.getItem(journal) === original && storage.getItem(commit) === original && !isDungeonEnded(storage, runId);
  return { key, text, finish, current };
}

/** Explicit synthetic retry. Never rewind to an offer or infer a checkpoint
 * from a backup. A paired defeat may be archived after cutoff, but publishing
 * a missing primary still requires a currently playable attempt. */
export function recoverIssuedFinish(account: Owner, runId: string, expectedAdmission: unknown) {
  const owner = account.rankedOwner;
  const namespace = account.rankedNamespace;
  if (!owner) return Promise.resolve(false);
  let storage: Storage, expected: string, staged: string | null;
  try {
    storage = window.localStorage;
    expected = JSON.stringify(expectedAdmission);
    staged = storage.getItem(rankedOwnerPrefix(namespace, owner) + runId);
  } catch { return Promise.resolve(false); }
  const sameStore = () => window.localStorage === storage && localStorage === storage &&
    account.rankedOwner === owner && account.rankedNamespace === namespace;
  return new Promise<boolean>(resolve => serializeBrowserDungeonWrite(() => {
    try {
      const record = inspectFinish(storage, account, runId, { staged, expected });
      if (!record || typeof record.source !== 'string' || !record.current() || !sameStore()) return resolve(false);
      const { commitKey, text, state, source, admission } = record;
      if (record.commit !== null) return resolve(storage.getItem(commitKey) === text);
      const unchanged = () => sameStore() && record.current() && storage.getItem(commitKey) === null;
      let primary = storage.getItem(DUNGEON_KEYS.primary);
      if (primary === source) {
        const previous = decodeDungeon(source);
        if (!previous.ok || !previous.state.stats || !state.stats) return resolve(false);
        const saves = createDungeonStorage(() => sameStore() ? storage : null);
        const pendingMs = saves.tryClockCheckpoint(runId, source);
        if (pendingMs === undefined) return resolve(false);
        const activeMs = Math.max(previous.state.stats.activeMs, pendingMs);
        const next = { ...state, stats: { ...state.stats, activeMs } };
        const guard = (access: RunStorageAccess) => access === storage && unchanged() &&
          Date.now() >= record.finish.at && !!issuedRankedDungeonFeats(admission, record.owner, Date.now());
        if (!saves.save(next, source, undefined, guard).ok) return resolve(false);
        saves.clearClockCheckpoint();
        primary = saves.lastSavedText() ?? null;
      }
      if (!record.paired(primary) || !unchanged()) return resolve(false);
      storage.setItem(commitKey, text);
      resolve(sameStore() && record.current() && storage.getItem(commitKey) === text);
    } catch { resolve(false); }
  }, () => resolve(false)));
}
