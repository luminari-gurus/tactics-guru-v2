import { assert, expect, it } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import { CLASS_FEAT_L10_PLAYTEST_POLICY, readClassFeatL10PlaytestPolicy } from '../../src/domain/classFeatL10PlaytestPolicy';
import { chooseClassFeatCandidate, freshClassFeatLedger, nextClassFeatOffer, type ClassFeatLedger } from '../../src/domain/classFeatProgression';
import { isRankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { rankedDungeonFeatPolicy as policy, rankedDungeonFeatsL10 as pin } from '../../src/domain/rankedDungeonFeatPolicy';
import { prepareRankedDungeonReplay } from '../../src/domain/rankedDungeonReplay';
import { rankedDungeonRuleset, rankedDungeonV1, rankedDungeonV2 } from '../../src/domain/rankedDungeonVersions';

it('recognizes only the exact frozen ranked feat contract', () => {
  expect(Object.isFrozen(pin)).toBe(true);
  expect(pin.id).toBe('ranked-dungeon-feats-l10-v1');
  assert(policy(JSON.parse(JSON.stringify(pin))));
  for (const key of Object.keys(pin)) expect(policy({ ...pin, [key]: 'changed' })).toBeNull();
  for (const other of [null, rankedDungeonV1, rankedDungeonV2, CLASS_FEAT_L10_PLAYTEST_POLICY, { ...pin, extra: true }])
    expect(policy(other)).toBeNull();
  expect(readClassFeatL10PlaytestPolicy(pin)).toBeNull();
});

it.each(HERO_IDS)('limits %s to five ordered picks even with deferred XP', heroId => {
  const rules = policy(pin);
  assert(rules);
  let ledger: ClassFeatLedger = { ...freshClassFeatLedger(heroId), xp: 4200 };
  const seen = new Set<string>();
  for (const earnedTier of [2, 4, 6, 8, 10]) {
    const view = rules.offers(ledger);
    assert(view?.offer);
    expect(view.pending).toBe(6 - earnedTier / 2);
    expect(view.offer.earnedTier).toBe(earnedTier);
    const pair = view.offer.options.filter(option => option.tier === earnedTier);
    expect(pair).toHaveLength(2);
    pair.forEach(option => seen.add(option.id));
    const request = { heroId, earnedTier, candidateId: pair[0].id };
    const picked = rules.choose(ledger, request);
    assert(picked.ok);
    ledger = picked.ledger;
    expect(rules.choose(ledger, request).ok).toBe(false);
  }
  expect(seen.size).toBe(10);
  expect(rules.offers(ledger)).toEqual({ pending: 0, offer: null });
  const future = nextClassFeatOffer(ledger)!;
  const request = { heroId, earnedTier: 12, candidateId: future.options[0].id };
  expect(rules.choose(ledger, request).ok).toBe(false);
  const later = chooseClassFeatCandidate(ledger, request);
  assert(later.ok);
  expect(rules.offers(later.ledger)).toBeNull();
});

it.each([rankedDungeonV1, rankedDungeonV2, pin])('keeps admission and replay isolated for $id', ruleset => {
  const playerId = 'player';
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const attempt = { playerId, runId, seed: 1, status: 'open' as const, rulesetId: ruleset.id, createdAt: 1,
    ruleset: { ...ruleset, opensAt: 0, closesAt: 2, finishBy: 3 } };
  const supported = ruleset.id !== pin.id;
  expect(rankedDungeonRuleset(ruleset.id)).toBe(supported ? ruleset : undefined);
  expect(isRankedDungeonAdmission(attempt, playerId)).toBe(supported);
  expect(isRankedDungeonAdmission(attempt, 'other')).toBe(false);
  const prepare = (inputs: unknown[]) => prepareRankedDungeonReplay(JSON.stringify({
    runId, seed: 1, rulesetId: ruleset.id, encounterPolicy: ruleset.encounterPolicy, version: ruleset.replayVersion,
    versions: { rules: ruleset.rulesVersion, rng: ruleset.rngVersion, content: ruleset.contentVersion }, inputs,
  }), attempt, playerId);
  expect(prepare([]).ok).toBe(supported);
  expect(prepare([{ type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:shield' }]))
    .toMatchObject({ ok: false, reason: supported ? 'invalidReplay' : 'unsupportedVersion' });
});

it('spends the oldest entitlement without taking XP or rewards from a choice', () => {
  const rules = policy(pin);
  assert(rules);
  const mage = freshClassFeatLedger('mage');
  const request = { heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:shield' };
  expect(rules.choose({ ...mage, xp: 59 }, request).ok).toBe(false);
  const deferred = { ...mage, xp: 360 };
  for (const change of [{ xp: 4200 }, { loot: [] }, { heroId: 'fighter' }, { earnedTier: 4 },
    { candidateId: 'class-feat:mage:fireball' }])
    expect(rules.choose(deferred, { ...request, ...change }).ok).toBe(false);
  const first = rules.choose(deferred, request);
  assert(first.ok);
  expect(first.ledger.xp).toBe(360);
  expect(rules.choose(first.ledger, { ...request, earnedTier: 4 }).ok).toBe(false);
  expect(rules.choose(first.ledger, { ...request, earnedTier: 4, candidateId: 'class-feat:mage:frost-snare' }).ok).toBe(true);
  expect(deferred.picks).toEqual([]);
});
