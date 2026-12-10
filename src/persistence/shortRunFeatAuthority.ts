import { HERO_IDS } from '../content/constants';
import type { ClassFeatChoiceAuthority } from '../domain/classFeatChoice';
import { chooseClassFeatCandidate } from '../domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave, type ClassFeatSaveContext } from '../domain/classFeatSaveEnvelope';
import type { RunSaveContext } from '../domain/runSaveEnvelope';
import { decodeShortRunFeatSnapshot, encodeShortRunFeatSnapshot,
  type ShortRunFeatScope, type ShortRunFeatSnapshot } from '../domain/shortRunFeatEnvelope';
import type { createRunStorage } from './runStorage';

type Admission = {
  /** Independent opt-in session authority, not inferred from a tag or a candidate ID. */
  optedIn(scope: ShortRunFeatScope): boolean;
  option: ClassFeatChoiceAuthority['admitOption'];
};

function context(scope: ShortRunFeatScope, snapshot: ShortRunFeatSnapshot): ClassFeatSaveContext {
  return { ...scope, revision: snapshot.revision, party: snapshot.party.map(({heroId,xp})=>({heroId,xp})) };
}

/** Not attached to any game/session; the writer cannot initialize a run. */
export function shortRunFeatAuthority(storage: Pick<ReturnType<typeof createRunStorage>, 'encodedRevisions'>,
  expected: ShortRunFeatScope, definition: RunSaveContext, admission: Admission): ClassFeatChoiceAuthority {
  const scope = { ...expected };
  const writer = storage.encodedRevisions(text => {
    const loaded = decodeShortRunFeatSnapshot(text, scope, definition);
    return loaded && { id: scope.runId, seed: loaded.snapshot.seed, revision: loaded.snapshot.revision, state: loaded.snapshot };
  });
  return {
    async read() {
      if (!admission.optedIn(scope)) return null;
      const current = writer.read();
      if (!current) return null;
      const { checkpoint, state } = current;
      return { checkpoint, context: context(scope, state), phase: state.phase, hasActiveBattle: false, featText: state.featText };
    },
    admitOption: (ctx, heroId, id) => admission.option(ctx, heroId, id),
    compareAndSwap(checkpoint, patch, guard) {
      return writer.commit(checkpoint, ({ state, revision, id }) => {
        if (guard.mode !== scope.mode || guard.runId !== id || guard.revision !== revision || patch.revision !== revision + 1) return null;
        const ctx = context(scope, state), original = decodeClassFeatSave(state.featText, ctx);
        if (!original.ok) return null;
        const position = HERO_IDS.indexOf(guard.heroId);
        const next = chooseClassFeatCandidate(original.ledgers[position],
          { heroId: guard.heroId, earnedTier: guard.earnedTier, candidateId: guard.candidateId });
        if (!next.ok) return null;
        const ledgers = original.ledgers.map((ledger,index)=>index === position ? next.ledger : ledger);
        const component = encodeClassFeatSave(ledgers, { ...ctx, revision: patch.revision });
        return component.ok && component.text === patch.featText
          ? encodeShortRunFeatSnapshot({ ...state, revision: patch.revision, featText: component.text },scope,definition) : null;
      }, ({ state }) => admission.optedIn(scope) &&
        admission.option(context(scope,state),guard.heroId,guard.candidateId) === 'admitted');
    },
  };
}
