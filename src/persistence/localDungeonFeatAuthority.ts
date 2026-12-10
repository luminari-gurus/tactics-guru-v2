import { HERO_IDS } from '../content/constants';
import type { ClassFeatChoiceAuthority } from '../domain/classFeatChoice';
import { chooseClassFeatCandidate } from '../domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave, type ClassFeatSaveContext } from '../domain/classFeatSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot,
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

type LocalFeatStorage = Pick<ReturnType<typeof createDungeonStorage>, 'encodedRevisions'>;

function featRevisions(storage: LocalFeatStorage, scope: LocalDungeonFeatScope) {
  return storage.encodedRevisions(text => {
    const loaded = decodeLocalDungeonFeatSnapshot(text, scope);
    return loaded && { id: loaded.snapshot.world.id, seed: loaded.snapshot.world.seed, revision: loaded.snapshot.world.revision, state: loaded.snapshot };
  });
}

/**
 * Dev/test provisioning only. The trusted host supplies the local scope and
 * admission independently of storage/URLs. The storage handle requires a
 * disposable store and the writer rechecks the same grant under both locks.
 * This never accepts an existing save or publishes an active battle.
 */
export async function provisionLocalDungeonFeatTestRun(storage: LocalFeatStorage, expected: LocalDungeonFeatScope,
  seed: number, localTestOnly?: (scope: LocalDungeonFeatScope, seed: number) => boolean) {
  if (import.meta.env.DEV !== true || !localTestOnly) return 'notAdmitted' as const;
  try {
    const scope = Object.freeze({ ...expected });
    if (localTestOnly(scope, seed) !== true) return 'notAdmitted' as const;
    const fresh = freshLocalDungeonFeatSnapshot(scope.runId, seed);
    const text = encodeLocalDungeonFeatSnapshot(fresh, scope);
    if (!text) return 'failed' as const;
    return await featRevisions(storage, scope).initialize(text, initial =>
      initial.id === scope.runId && initial.seed === seed && localTestOnly(scope, seed) === true);
  } catch { return 'failed' as const; }
}

/** Not registered with any game/session. Use the separate explicit test start to create a slot. */
export function localDungeonFeatAuthority(storage: LocalFeatStorage,
  expected: LocalDungeonFeatScope, admission: Admission): ClassFeatChoiceAuthority {
  const scope = { ...expected };
  const writer = featRevisions(storage, scope);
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
