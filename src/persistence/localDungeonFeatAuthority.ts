import { HERO_IDS } from '../content/constants';
import type { ClassFeatChoiceAuthority } from '../domain/classFeatChoice';
import { chooseClassFeatCandidate } from '../domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave, type ClassFeatSaveContext } from '../domain/classFeatSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot,
  type LocalDungeonFeatScope, type LocalDungeonFeatSnapshot } from '../domain/localDungeonFeatEnvelope';
import type { createDungeonStorage } from './dungeonStorage';

type Admission = {
  /** Independent session/ranked ownership state, not inferred from tagged save bytes. */
  localOnly(scope: LocalDungeonFeatScope): boolean;
  option: ClassFeatChoiceAuthority['admitOption'];
};

function context(scope: LocalDungeonFeatScope, state: LocalDungeonFeatSnapshot): ClassFeatSaveContext {
  return { ...scope, revision: state.world.revision, party: state.party.map(({ heroId, xp }) => ({ heroId, xp })) };
}

/** Not registered with any game/session. The authority has no initial writer. */
export function localDungeonFeatAuthority(storage: Pick<ReturnType<typeof createDungeonStorage>, 'encodedRevisions'>,
  expected: LocalDungeonFeatScope, admission: Admission): ClassFeatChoiceAuthority {
  const scope = { ...expected };
  const writer = storage.encodedRevisions(text => {
    const loaded = decodeLocalDungeonFeatSnapshot(text, scope);
    return loaded && { id: loaded.snapshot.world.id, seed: loaded.snapshot.world.seed, revision: loaded.snapshot.world.revision, state: loaded.snapshot };
  });
  return {
    async read() {
      if (!admission.localOnly(scope)) return null;
      const current = writer.read();
      if (!current) return null;
      const { checkpoint, state } = current;
      return { checkpoint, context: context(scope, state), phase: state.world.phase, hasActiveBattle: false, featText: state.featText };
    },
    admitOption: (ctx, heroId, id, featText) => admission.option(ctx, heroId, id, featText),
    compareAndSwap(checkpoint, patch, guard) {
      const admitted = ({ state }: { state: LocalDungeonFeatSnapshot }) =>
        admission.localOnly(scope) && admission.option(context(scope, state), guard.heroId, guard.candidateId, state.featText) === 'admitted';
      return writer.commit(checkpoint, ({ state, revision, id }) => {
        if (guard.mode !== scope.mode || guard.runId !== id || guard.revision !== revision || patch.revision !== revision + 1) return null;
        const ctx = context(scope, state), original = decodeClassFeatSave(state.featText, ctx);
        if (!original.ok) return null;
        const position = HERO_IDS.indexOf(guard.heroId);
        const next = chooseClassFeatCandidate(original.ledgers[position],
          { heroId: guard.heroId, earnedTier: guard.earnedTier, candidateId: guard.candidateId });
        if (!next.ok) return null;
        const ledgers = original.ledgers.map((ledger, index) => index === position ? next.ledger : ledger);
        const component = encodeClassFeatSave(ledgers, { ...ctx, revision: patch.revision });
        if (!component.ok || component.text !== patch.featText) return null;
        return encodeLocalDungeonFeatSnapshot({ ...state, world: { ...state.world, revision: patch.revision }, featText: component.text }, scope);
      }, admitted);
    },
  };
}
