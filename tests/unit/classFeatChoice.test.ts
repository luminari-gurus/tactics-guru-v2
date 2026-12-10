import { readFileSync } from 'node:fs';
import { assert, describe, expect, it } from 'vitest';
import { commitClassFeatChoice, type ClassFeatChoiceAuthority, type ClassFeatChoiceSnapshot } from '../../src/domain/classFeatChoice';
import { CLASS_FEAT_PROGRESSION_VERSION, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave, type ClassFeatSaveContext } from '../../src/domain/classFeatSaveEnvelope';
import { canonical, hashJson } from '../../src/domain/contentIdentity';

const reference = readFileSync('tests/fixtures/saves/issue-726/class-feats-local-dungeon-v1.json', 'utf8');
const context: ClassFeatSaveContext = {
  mode: 'local-dungeon', runId: 'class-feat-codec-test', revision: 42, policy: CLASS_FEAT_PROGRESSION_VERSION,
  party: [{ heroId: 'fighter', xp: 4200 }, { heroId: 'ranger', xp: 59 }, { heroId: 'mage', xp: 360 }],
};
const pick = {
  mode: context.mode, runId: context.runId, revision: context.revision,
  heroId: 'fighter', earnedTier: 4, candidateId: 'class-feat:fighter:power-attack',
} as const;
type Outer = Omit<ClassFeatChoiceSnapshot, 'checkpoint'> & { readonly inventory: readonly number[] };
type Outcome = Awaited<ReturnType<ClassFeatChoiceAuthority['compareAndSwap']>>;
type Admission = ReturnType<ClassFeatChoiceAuthority['admitOption']>;

function fixture() {
  // One durable value contains the entire enclosing state AND the feat component.
  let state: Outer = { context, phase: 'reward', hasActiveBattle: false, featText: reference, inventory: [2, 17] };
  let compareCalls = 0;
  let writes = 0;
  let outcome: Outcome = 'committed';
  let throws = false;
  let admission: Admission = 'admitted';
  let currentlyImplemented = true;
  let beforeCompare: () => void = () => {};
  const currentCheckpoint = () => hashJson({ state, admission });
  const authority: ClassFeatChoiceAuthority = {
    async read() {
      const { inventory: _, ...source } = structuredClone(state);
      return { ...source, checkpoint: currentCheckpoint() };
    },
    admitOption(_context, hero, id) {
      return currentlyImplemented && hero === pick.heroId && id === pick.candidateId ? admission : 'unimplemented';
    },
    async compareAndSwap(checkpoint, patch, expected) {
      compareCalls++;
      beforeCompare();
      if (checkpoint !== currentCheckpoint()) return 'stale';
      if (!currentlyImplemented || state.context.policy !== CLASS_FEAT_PROGRESSION_VERSION ||
          expected.mode !== state.context.mode || expected.runId !== state.context.runId ||
          expected.revision !== state.context.revision || patch.revision !== expected.revision + 1 ||
          expected.heroId !== pick.heroId || expected.earnedTier !== pick.earnedTier ||
          expected.candidateId !== pick.candidateId || admission !== 'admitted' || state.hasActiveBattle ||
          !(state.phase === 'reward' || state.phase === (state.context.mode === 'short-run' ? 'preparation' : 'ready')))
        return 'stale';
      if (outcome === 'failed') return outcome;
      state = { ...state, context: { ...state.context, revision: patch.revision }, featText: patch.featText };
      writes++;
      if (throws) throw Error('storage readback failed after commit');
      return outcome;
    },
  };
  return {
    authority, snapshot: () => state, bytes: () => canonical(state), writes: () => writes, compareCalls: () => compareCalls,
    patch: (partial: Partial<Outer>) => { state = { ...state, ...partial }; },
    setOutcome: (next: Outcome) => { outcome = next; },
    throwAfterWrite: () => { throws = true; },
    dropImplementation: () => { currentlyImplemented = false; },
    setAdmission: (next: Admission) => { admission = next; },
    onCompare: (fn: () => void) => { beforeCompare = fn; },
  };
}

describe('isolated class-feat choice transaction', () => {
  it('commits the exact hero and oldest slot in one revision with other snapshot fields unchanged', async () => {
    const f = fixture();
    const before = f.snapshot();
    const original = decodeClassFeatSave(reference, context);
    assert(original.ok);
    expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: true, revision: 43 });
    expect(f.writes()).toBe(1);
    expect(f.snapshot()).toEqual({ ...before, context: { ...context, revision: 43 }, featText: f.snapshot().featText });
    expect(decodeClassFeatSave(f.snapshot().featText, context)).toEqual({ ok: false, reason: 'incompatible' });
    const result = decodeClassFeatSave(f.snapshot().featText, f.snapshot().context);
    assert(result.ok);
    expect(result.ledgers[0].picks).toEqual([
      { earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' },
      { earnedTier: 4, candidateId: pick.candidateId },
    ]);
    expect(result.ledgers.slice(1)).toEqual(original.ledgers.slice(1));
    expect(f.snapshot().featText).not.toContain('ability:');
    expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: false, reason: 'stale' });
    expect(f.writes()).toBe(1);
  });

  it('requires the correct safe phase per mode and never admits an active encounter', async () => {
    const f = fixture();
    for (const source of [
      { phase: 'battle' }, { phase: 'victory' }, { phase: 'defeat' }, { phase: 'preparation' },
      { hasActiveBattle: true }, { context: { ...context, policy: 'legacy' } },
      { context: { ...context, mode: 'standalone' } }, { context: { ...context, mode: 'ranked-dungeon' } },
    ]) {
      f.patch({ phase: 'reward', context, hasActiveBattle: false, ...source } as Partial<Outer>);
      const bytes = f.bytes();
      expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: false, reason: 'notAdmitted' });
      expect(f.bytes()).toBe(bytes);
    }
    expect(f.compareCalls()).toBe(0);
    f.patch({ context, phase: 'ready', hasActiveBattle: false });
    expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: true, revision: 43 });

    const short = fixture();
    const shortContext = { ...context, mode: 'short-run' as const };
    const decoded = decodeClassFeatSave(reference, context);
    assert(decoded.ok);
    const encoded = encodeClassFeatSave(decoded.ledgers, shortContext);
    assert(encoded.ok);
    short.patch({ context: shortContext, phase: 'ready', featText: encoded.text });
    const shortPick = { ...pick, mode: 'short-run' };
    expect(await commitClassFeatChoice(short.authority, shortPick)).toEqual({ ok: false, reason: 'notAdmitted' });
    short.patch({ phase: 'preparation' });
    expect(await commitClassFeatChoice(short.authority, shortPick)).toEqual({ ok: true, revision: 43 });
  });

  it('rejects stale scope, malformed requests and snapshots, and attempts against the wrong hero/slot', async () => {
    const f = fixture();
    const tests = [
      [null, 'invalidRequest'],
      [{ ...pick, implemented: true }, 'invalidRequest'],
      [{ ...pick, mode: 'ranked-dungeon' }, 'invalidRequest'],
      [{ ...pick, runId: 'replacement' }, 'scopeMismatch'],
      [{ ...pick, mode: 'short-run' }, 'scopeMismatch'],
      [{ ...pick, revision: 41 }, 'stale'],
      [{ ...pick, earnedTier: 6 }, 'wrongTier'],
      [{ ...pick, heroId: 'mage' }, 'wrongHero'],
      [{ ...pick, heroId: 'mage', earnedTier: 4, candidateId: 'class-feat:ranger:mark-target' }, 'wrongHero'],
      [{ ...pick, heroId: 'ranger' }, 'noPendingPick'],
      [{ ...pick, candidateId: 'ability:power_attack' }, 'unknownCandidate'],
      [{ ...pick, candidateId: 'class-feat:fighter:taunt', earnedTier: 2 }, 'wrongTier'],
      [{ ...pick, candidateId: 'class-feat:fighter:second-wind' }, 'alreadyChosen'],
      [{ ...pick, candidateId: 'class-feat:fighter:fourfold-assault' }, 'futureCandidate'],
    ] as const;
    const bytes = f.bytes();
    for (const [request, reason] of tests)
      expect(await commitClassFeatChoice(f.authority, request)).toEqual({ ok: false, reason });
    expect(f.bytes()).toBe(bytes);
    f.patch({ featText: 'not a canonical save' });
    expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: false, reason: 'invalidSnapshot' });
    expect(f.compareCalls()).toBe(0);
  });

  it('does not accept unimplemented or inactive candidates, even if the ledger permits the choice', async () => {
    const f = fixture();
    const bytes = f.bytes();
    for (const outcome of ['unimplemented', 'inactive'] as const) {
      f.setAdmission(outcome);
      expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: false, reason: 'optionNotActive' });
      expect(f.bytes()).toBe(bytes);
    }
    expect(f.compareCalls()).toBe(0);
    const restored = decodeClassFeatSave(reference, context);
    assert(restored.ok);
    expect(nextClassFeatOffer(restored.ledgers[0])?.options.map(option => option.id)).toContain(pick.candidateId);
  });

  it('serializes concurrent requests and refuses changed outer bytes even at the same revision', async () => {
    const f = fixture();
    const results = await Promise.all([commitClassFeatChoice(f.authority, pick), commitClassFeatChoice(f.authority, pick)]);
    expect(results).toEqual([{ ok: true, revision: 43 }, { ok: false, reason: 'stale' }]);
    expect(f.compareCalls()).toBe(2);
    expect(f.writes()).toBe(1);
    const changed = fixture();
    changed.onCompare(() => changed.patch({ inventory: [8, 17] }));
    expect(await commitClassFeatChoice(changed.authority, pick)).toEqual({ ok: false, reason: 'stale' });
    expect(changed.snapshot().context.revision).toBe(42);
    expect(changed.snapshot().featText).toBe(reference);
    expect(changed.writes()).toBe(0);
    const revoked = fixture();
    revoked.onCompare(() => revoked.setAdmission('inactive'));
    expect(await commitClassFeatChoice(revoked.authority, pick)).toEqual({ ok: false, reason: 'stale' });
    expect(revoked.snapshot().featText).toBe(reference);
    expect(revoked.writes()).toBe(0);
  });

  it('rechecks the exact option under the writer lock even when snapshot bytes have not changed', async () => {
    const f = fixture();
    const before = f.bytes();
    f.onCompare(() => f.dropImplementation());
    expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: false, reason: 'stale' });
    expect(f.bytes()).toBe(before);
    expect(f.writes()).toBe(0);
  });

  it('preserves the exact pending choice across a known refusal and allows an explicit retry after reload', async () => {
    const f = fixture();
    const before = f.bytes();
    f.setOutcome('failed');
    expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: false, reason: 'writeFailed' });
    expect(f.bytes()).toBe(before);
    expect(f.writes()).toBe(0);
    const reloaded = await f.authority.read();
    assert(reloaded);
    const decoded = decodeClassFeatSave(reloaded.featText, reloaded.context);
    assert(decoded.ok);
    expect(nextClassFeatOffer(decoded.ledgers[0])?.earnedTier).toBe(4);
    f.setOutcome('committed');
    expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: true, revision: 43 });
    expect(f.writes()).toBe(1);
  });

  it('does not turn uncertain readback into success or repeat the write; reload reconciles the result', async () => {
    for (const transport of ['reported', 'thrown'] as const) {
      const f = fixture();
      if (transport === 'reported') f.setOutcome('uncertain');
      else f.throwAfterWrite();
      expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: false, reason: 'writeUncertain' });
      expect(f.writes()).toBe(1);
      expect(f.compareCalls()).toBe(1);
      const restored = await f.authority.read();
      assert(restored);
      const decoded = decodeClassFeatSave(restored.featText, restored.context);
      assert(decoded.ok);
      expect(nextClassFeatOffer(decoded.ledgers[0])?.earnedTier).toBe(6);
      expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: false, reason: 'stale' });
      expect(f.writes()).toBe(1);
    }
  });

  it('reconciles an uncertain non-commit as still pending before an explicit retry', async () => {
    const f = fixture();
    const before = f.bytes();
    const unavailableReadback: ClassFeatChoiceAuthority = {
      ...f.authority, compareAndSwap: async () => 'uncertain',
    };
    expect(await commitClassFeatChoice(unavailableReadback, pick)).toEqual({ ok: false, reason: 'writeUncertain' });
    const restored = await f.authority.read();
    assert(restored);
    const decoded = decodeClassFeatSave(restored.featText, restored.context);
    assert(decoded.ok);
    expect(nextClassFeatOffer(decoded.ledgers[0])?.earnedTier).toBe(4);
    expect(f.bytes()).toBe(before);
    expect(await commitClassFeatChoice(f.authority, pick)).toEqual({ ok: true, revision: 43 });
    expect(f.writes()).toBe(1);
  });

  it('fails closed without an available authority and at the revision limit', async () => {
    const f = fixture();
    expect(await commitClassFeatChoice({ ...f.authority, read: async () => null }, pick))
      .toEqual({ ok: false, reason: 'notAdmitted' });
    expect(await commitClassFeatChoice({ ...f.authority, read: async () => { throw Error('unavailable'); } }, pick))
      .toEqual({ ok: false, reason: 'unavailable' });
    const decoded = decodeClassFeatSave(reference, context);
    assert(decoded.ok);
    const last = { ...context, revision: Number.MAX_SAFE_INTEGER };
    const encoded = encodeClassFeatSave(decoded.ledgers, last);
    assert(encoded.ok);
    f.patch({ context: last, featText: encoded.text });
    expect(await commitClassFeatChoice(f.authority, { ...pick, revision: last.revision }))
      .toEqual({ ok: false, reason: 'revisionLimit' });
    expect(f.compareCalls()).toBe(0);
  });
});
