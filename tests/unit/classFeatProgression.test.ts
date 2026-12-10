import { assert, describe, expect, it } from 'vitest';
import { CLASS_FEAT_CANDIDATE_VERSION, CLASS_FEAT_TIERS } from '../../src/content/classFeatCandidates';
import { HERO_IDS } from '../../src/content/constants';
import { awardClassFeatXp, chooseClassFeatCandidate, classFeatLevel, CLASS_FEAT_MAX_XP,
  CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS, freshClassFeatLedger, nextClassFeatOffer,
  readClassFeatLedger } from '../../src/domain/classFeatProgression';
import { hashJson } from '../../src/domain/contentIdentity';

type Ledger = ReturnType<typeof freshClassFeatLedger>;

function gain(ledger: Ledger, amount: number, eligible = true): Ledger {
  const earned = awardClassFeatXp(ledger, amount, eligible);
  assert(earned.ok);
  return earned.ledger;
}

const fighter = freshClassFeatLedger('fighter');
const wind = { heroId: 'fighter', earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' } as const;
const taunt = { ...wind, candidateId: 'class-feat:fighter:taunt' };
const power = { ...wind, earnedTier: 4, candidateId: 'class-feat:fighter:power-attack' };

describe('isolated class feat progression v1', () => {
  it('validates all twenty cumulative XP thresholds and their adjacent values', () => {
    expect(CLASS_FEAT_MAX_XP).toBe(4_200);
    expect(CLASS_FEAT_XP_THRESHOLDS).toEqual([
      0, 60, 180, 360, 600, 840, 1080, 1320, 1560, 1800,
      2040, 2280, 2520, 2760, 3000, 3240, 3480, 3720, 3960, 4200,
    ]);
    for (const [index, boundary] of CLASS_FEAT_XP_THRESHOLDS.entries()) {
      expect(classFeatLevel(boundary)).toBe(index + 1);
      expect(classFeatLevel(boundary - 1)).toBe(index === 0 ? null : index);
      expect(classFeatLevel(boundary + 1)).toBe(boundary === CLASS_FEAT_MAX_XP ? null : index + 1);
    }
    for (const value of [-1, 4201, NaN, Infinity, 1.99, '60', null, Number.MAX_SAFE_INTEGER + 1])
      expect(classFeatLevel(value)).toBeNull();
  });

  it('keeps ordinary small awards, eligibility, and a safe saturation boundary', () => {
    expect(nextClassFeatOffer(fighter)).toBeNull();
    const first = gain(fighter, 30);
    expect(nextClassFeatOffer(first)).toBeNull();
    expect(gain(first, 30, false)).toEqual(first);
    expect(nextClassFeatOffer(gain(first, 30))?.earnedTier).toBe(2);
    expect(gain(first, 0)).toEqual(first);
    const capped = gain(first, Number.MAX_SAFE_INTEGER);
    expect(capped).toMatchObject({ xp: 4200, picks: [] });
    expect(gain(capped, Number.MAX_SAFE_INTEGER)).toEqual(capped);
    expect(gain(capped, 90, false)).toEqual(capped);
    for (const award of [-1, 0.01, Infinity, NaN, '90', Number.MAX_SAFE_INTEGER + 1])
      expect(awardClassFeatXp(first, award, true)).toEqual({ ok: false, reason: 'invalidAward' });
    expect(awardClassFeatXp({ ...first, xp: 4201 }, 90, true)).toEqual({ ok: false, reason: 'invalidLedger' });
    expect(awardClassFeatXp(first, 90, 'true' as unknown as boolean)).toEqual({ ok: false, reason: 'invalidAward' });
  });

  it.each(HERO_IDS)('offers two new %s candidates at each earned even level without exceeding ten picks', heroId => {
    let ledger = gain(freshClassFeatLedger(heroId), 4200);
    for (const [index, expectedTier] of CLASS_FEAT_TIERS.entries()) {
      const offer = nextClassFeatOffer(ledger);
      assert(offer);
      expect(offer.earnedTier).toBe(expectedTier);
      expect(offer.options.length).toBe(index + 2);
      expect(offer.options.filter(candidate => candidate.tier === expectedTier)).toHaveLength(2);
      expect(offer.options.some(candidate => candidate.tier === expectedTier - 2)).toBe(index > 0);
      expect(offer.options.every(candidate => candidate.heroId === heroId && candidate.status === 'candidate')).toBe(true);
      expect(offer.options.some(candidate => ledger.picks.some(pick => candidate.id === pick.candidateId))).toBe(false);
      const selected = offer.options.find(candidate => candidate.tier === expectedTier);
      assert(selected);
      const result = chooseClassFeatCandidate(ledger, { heroId, earnedTier: expectedTier, candidateId: selected.id });
      assert(result.ok);
      const exact = CLASS_FEAT_XP_THRESHOLDS[expectedTier - 1];
      expect(readClassFeatLedger({ ...result.ledger, xp: exact - 1 })).toBeNull();
      expect(nextClassFeatOffer({ ...result.ledger, xp: exact })).toBeNull();
      ledger = result.ledger;
    }
    expect(ledger.picks.map(pick => pick.earnedTier)).toEqual(CLASS_FEAT_TIERS);
    expect(nextClassFeatOffer(ledger)).toBeNull();
    expect(readClassFeatLedger(JSON.parse(JSON.stringify(ledger)))).toEqual(ledger);
  });

  it('binds a deferred L2 choice to early options even after a multi-tier award', () => {
    const banked = gain(fighter, 1500);
    expect(nextClassFeatOffer(banked)?.options.map(candidate => candidate.id)).toEqual([wind.candidateId, taunt.candidateId]);
    expect(chooseClassFeatCandidate(banked, power)).toEqual({ ok: false, reason: 'wrongTier' });
    expect(chooseClassFeatCandidate(banked, { ...power, earnedTier: 2 })).toEqual({ ok: false, reason: 'futureCandidate' });
    const selected = chooseClassFeatCandidate(banked, wind);
    assert(selected.ok);
    expect(nextClassFeatOffer(selected.ledger)?.options.map(candidate => candidate.id)).toEqual([
      'class-feat:fighter:taunt', 'class-feat:fighter:power-attack', 'class-feat:fighter:total-defense',
    ]);
    const earlierOption = chooseClassFeatCandidate(selected.ledger, { ...taunt, earnedTier: 4 });
    assert(earlierOption.ok);
    expect(earlierOption.ledger.picks[1]).toEqual({ earnedTier: 4, candidateId: taunt.candidateId });
    expect(nextClassFeatOffer(earlierOption.ledger)?.earnedTier).toBe(6);
  });

  it('rejects illegal or repeated transitions and never consumes a different tier', () => {
    const banked = Object.freeze(gain(fighter, 360));
    const hash = hashJson(banked);
    expect(chooseClassFeatCandidate(fighter, wind)).toEqual({ ok: false, reason: 'noPendingPick' });
    for (const invalid of [null, { ...wind, earnedTier: 3 }, { ...wind, effect: 'grant' }])
      expect(chooseClassFeatCandidate(banked, invalid)).toEqual({ ok: false, reason: 'invalidChoice' });
    expect(chooseClassFeatCandidate(banked, { ...wind, heroId: 'ranger' })).toEqual({ ok: false, reason: 'wrongHero' });
    expect(chooseClassFeatCandidate(banked, { ...wind, candidateId: 'class-feat:ranger:mark-target' })).toEqual({ ok: false, reason: 'wrongHero' });
    expect(chooseClassFeatCandidate(banked, { ...wind, candidateId: 'ability:second_wind' })).toEqual({ ok: false, reason: 'unknownCandidate' });
    expect(chooseClassFeatCandidate({ ...banked, candidateVersion: 'unknown' }, wind)).toEqual({ ok: false, reason: 'invalidLedger' });
    expect(hashJson(banked)).toBe(hash);
    const first = chooseClassFeatCandidate(banked, wind);
    assert(first.ok);
    expect(chooseClassFeatCandidate(first.ledger, wind)).toEqual({ ok: false, reason: 'wrongTier' });
    expect(chooseClassFeatCandidate(first.ledger, { ...wind, earnedTier: 4 })).toEqual({ ok: false, reason: 'alreadyChosen' });
    Object.freeze(first.ledger.picks);
    const second = chooseClassFeatCandidate(first.ledger, power);
    expect(first.ledger.picks).toEqual([{ earnedTier: 2, candidateId: wind.candidateId }]);
    assert(second.ok);
    expect(chooseClassFeatCandidate(second.ledger, power)).toEqual({ ok: false, reason: 'noPendingPick' });
    expect(second.ledger.xp).toBe(banked.xp);
    expect(second.ledger.picks).toEqual([
      { earnedTier: 2, candidateId: wind.candidateId }, { earnedTier: 4, candidateId: power.candidateId },
    ]);
  });

  it('rederives structural provenance instead of trusting stored level or an unearned prefix', () => {
    const banked = gain(fighter, 360);
    const windPick = { earnedTier: 2, candidateId: wind.candidateId };
    const powerPick = { earnedTier: 4, candidateId: power.candidateId };
    const ledger = { ...banked, picks: [windPick, powerPick] };
    expect(readClassFeatLedger(ledger)).toEqual(ledger);
    expect(readClassFeatLedger(ledger)).not.toBe(ledger);
    for (const tampered of [
      { ...ledger, version: 'v0' }, { ...ledger, candidateVersion: 'v0' }, { ...ledger, heroId: 'rogue' },
      { ...ledger, level: 20 }, { ...ledger, xp: 59 }, { ...ledger, xp: 359 }, { ...ledger, xp: '360' },
      { ...ledger, picks: [powerPick] }, { ...ledger, picks: [powerPick, windPick] },
      { ...ledger, picks: [{ ...powerPick, earnedTier: 2 }] },
      { ...ledger, picks: [{ ...windPick, candidateId: 'class-feat:ranger:pinning-shot' }] },
      { ...ledger, picks: [windPick, { ...windPick, earnedTier: 4 }] },
      { ...ledger, picks: [windPick, { ...powerPick, abilityId: 'ability:power_attack' }] },
      { ...ledger, picks: new Array(2) },
      { heroId: 'fighter', hp: 10, maxHp: 42, xp: 600, level: 5, learned: ['ability:second_wind'] },
    ]) expect(readClassFeatLedger(tampered)).toBeNull();
  });

  it('does not let a caller mutate version-pinned eligibility or source through an offer', () => {
    const banked = gain(fighter, 60);
    const candidate = nextClassFeatOffer(banked)?.options[0];
    assert(candidate?.source.kind === 'rule');
    const original = { tier: candidate.tier, page: candidate.source.page };
    try {
      Reflect.set(candidate, 'tier', 20);
      Reflect.set(candidate.source, 'page', 'feat');
      expect(nextClassFeatOffer(banked)?.options[0]).toMatchObject({
        id: wind.candidateId, tier: 2, source: { page: 'fighterLegacy' },
      });
      expect(chooseClassFeatCandidate(banked, wind).ok).toBe(true);
    } finally {
      Reflect.set(candidate, 'tier', original.tier);
      Reflect.set(candidate.source, 'page', original.page);
    }
  });

  it('reconstructs the same candidate-only state from the same accepted transitions', () => {
    const replay = () => {
      let ledger = gain(freshClassFeatLedger('fighter'), 360);
      for (const choice of [wind, power]) {
        const accepted = chooseClassFeatCandidate(ledger, choice);
        assert(accepted.ok);
        ledger = accepted.ledger;
      }
      return ledger;
    };
    const ledger = replay();
    expect(ledger).toMatchObject({ version: CLASS_FEAT_PROGRESSION_VERSION, candidateVersion: CLASS_FEAT_CANDIDATE_VERSION });
    expect(hashJson(ledger)).toBe(hashJson(replay()));
    expect(Object.keys(ledger).sort()).toEqual(['candidateVersion', 'heroId', 'picks', 'version', 'xp']);
    expect(JSON.stringify(ledger)).not.toContain('ability:');
  });
});
