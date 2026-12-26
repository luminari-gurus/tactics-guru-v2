import { assert, expect, it } from 'vitest';
import { CLASS_FEAT_CANDIDATE_VERSION, CLASS_FEAT_TIERS, classFeatCandidates } from '../../src/content/classFeatCandidates';
import { HERO_IDS } from '../../src/content/constants';
import { dungeonIdentity } from '../../src/content/dungeon';
import { HERO_PROGRESSION } from '../../src/content/progression';
import { CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID } from '../../src/domain/classFeatL10PlaytestProjection';
import { chooseQualifiedL10Candidate, L10_OFFER_CEILING, qualifiedL10Ids, qualifiedL10Offers } from '../../src/domain/classFeatL10Qualification';
import { CLASS_FEAT_MAX_XP, CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS,
  freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { RNG_VERSION, RULES_VERSION } from '../../src/domain/constants';
import { hashJson } from '../../src/domain/contentIdentity';
import { isRankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { rankedDungeonFeatPolicy, rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import { rankedDungeonProductionFeats as pins, readRankedDungeonProductionFeats as read,
  type RankedFeatDecision, type RankedProductionFeatReplay } from '../../src/domain/rankedDungeonProductionFeats';
import { prepareRankedDungeonReplay } from '../../src/domain/rankedDungeonReplay';
import { rankedDungeonRuleset, rankedDungeonV1, rankedDungeonV2, rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions';

const progression = hashJson({
  version: CLASS_FEAT_PROGRESSION_VERSION, thresholds: CLASS_FEAT_XP_THRESHOLDS, maxXp: CLASS_FEAT_MAX_XP,
  awards: HERO_PROGRESSION.awards, hpPerLevel: HERO_PROGRESSION.hpPerLevel, heroes: HERO_IDS,
  candidates: CLASS_FEAT_CANDIDATE_VERSION, ceiling: L10_OFFER_CEILING,
  tiers: CLASS_FEAT_TIERS.filter(tier => tier <= L10_OFFER_CEILING),
  options: classFeatCandidates.filter(candidate => qualifiedL10Ids.some(id => id === candidate.id))
    .map(({ id, heroId, tier }) => ({ id, heroId, tier })),
});

it('pins v2 plus the qualified recipes and full XP curve independently of the private issuer', () => {
  expect(pins).toEqual({
    ...rankedDungeonV2, id: 'ranked-dungeon-production-feats-l10-v1', replayVersion: 3,
    rulesVersion: RULES_VERSION, rngVersion: RNG_VERSION,
    contentVersion: hashJson({ dungeonIdentity, progression: HERO_PROGRESSION }),
    mechanicsVersion: CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID, progressionVersion: progression,
    offerThrough: L10_OFFER_CEILING,
  });
  expect(qualifiedL10Ids).toHaveLength(30);
  expect(Object.isFrozen(pins)).toBe(true);
  expect(read(JSON.parse(JSON.stringify(pins)))).toBe(pins);
  for (const key of Object.keys(pins)) expect(read({ ...pins, [key]: 'changed' })).toBeNull();
  expect(read({ ...pins, gathering: rankedDungeonV3.gathering })).toBeNull();
  expect(rankedDungeonFeatPolicy(pins)).toBeNull();
});

it.each(HERO_IDS)('derives five ordered %s decisions even when all choices are deferred', heroId => {
  let ledger = { ...freshClassFeatLedger(heroId), xp: CLASS_FEAT_MAX_XP };
  for (const earnedTier of [2, 4, 6, 8, 10] as const) {
    const { offer } = qualifiedL10Offers(ledger);
    assert(offer);
    expect(offer.earnedTier).toBe(earnedTier);
    const pair = offer.options.filter(option => option.tier === earnedTier);
    expect(pair).toHaveLength(2);
    const candidateId = qualifiedL10Ids.find(id => id === pair[1].id);
    assert(candidateId);
    const decision: RankedFeatDecision = { type: 'feat', heroId, earnedTier, candidateId };
    const { type, ...request } = decision;
    expect(type).toBe('feat');
    const result = chooseQualifiedL10Candidate(ledger, request);
    assert(result.ok);
    ledger = result.ledger;
  }
  expect(qualifiedL10Offers(ledger)).toEqual({ pending: 0, offer: null });
});

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const replay: RankedProductionFeatReplay = {
  runId, seed: 1, rulesetId: pins.id, encounterPolicy: pins.encounterPolicy, version: pins.replayVersion,
  versions: { rules: pins.rulesVersion, rng: pins.rngVersion, content: pins.contentVersion,
    mechanics: pins.mechanicsVersion, progression: pins.progressionVersion },
  inputs: [{ type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:shield' }],
};

it.each([rankedDungeonV1, rankedDungeonV2, rankedDungeonV3, rankedDungeonFeatsL10, pins])(
  'keeps admission and replay formats separate for $id', ruleset => {
    const playerId = 'player';
    const attempt = { playerId, runId, seed: 1, status: 'open' as const, rulesetId: ruleset.id, createdAt: 1,
      ruleset: { ...ruleset, opensAt: 0, closesAt: 2, finishBy: 3 } };
    const ordinary = ruleset !== pins && ruleset !== rankedDungeonFeatsL10;
    expect(read(ruleset)).toBe(ruleset === pins ? pins : null);
    expect(rankedDungeonRuleset(ruleset.id)).toBe(ordinary ? ruleset : undefined);
    expect(isRankedDungeonAdmission(attempt, playerId)).toBe(ordinary);
    const prepare = (value: unknown) => prepareRankedDungeonReplay(JSON.stringify(value), attempt, playerId);
    expect(prepare(replay)).toMatchObject({ ok: false, reason: 'unsupportedVersion' });
    const legacy = { ...replay, rulesetId: ruleset.id, encounterPolicy: ruleset.encounterPolicy,
      version: ruleset.replayVersion, versions: { rules: ruleset.rulesVersion, rng: ruleset.rngVersion,
        content: ruleset.contentVersion } };
    expect(prepare({ ...legacy, inputs: [] }).ok).toBe(ordinary);
    expect(prepare(legacy).ok).toBe(false);
  });
