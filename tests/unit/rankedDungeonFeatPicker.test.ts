import { assert, beforeAll, describe, expect, it } from 'vitest';
import { classFeatCandidates } from '../../src/content/classFeatCandidates';
import { playerFeatPins as pins, rankedOfferIds } from '../../src/domain/rankedDungeonProductionFeats';
import { combatStats } from '../../src/domain/effects';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE, scopedMageShieldProfile } from '../../src/domain/mageShield';
import { advanceProductionCheckpoint, openProductionCheckpoint, reduceProductionFeats, replayProductionFeats } from '../../src/domain/rankedProductionFeatReplay';
import { productionBattle, productionLedgers, stepProductionWorld, decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { decodeDungeon, encodeDungeonWithState } from '../../src/persistence/playableDungeonSave';
import { ownsScopedPointBlankShot, POINT_BLANK_SHOT } from '../../src/domain/pointBlankShot';
import { record, route, window } from '../helpers/rankedEarned';

import { rankedOffers } from '../../src/app/rankedDungeonFeatPicker';
import { HERO_IDS } from '../../src/content/constants';
import { qualifiedL10Ids } from '../../src/domain/classFeatL10Qualification';
import { freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { freshRankedDungeon } from '../../src/domain/dungeon';
import { isPlayableDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { dormantFeatBoard, productionFeatBoard as board, issuedFeatFixtureId } from '../../src/domain/rankedDungeonVersions';
import { productionRoster } from '../../src/domain/rankedProductionEncounter';

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

it('accepts issued feat pins through the enrollment cutoff and rejects mixed versions', () => {
  const attempt = { playerId: 'owner', runId, seed: 1, status: 'open', rulesetId: board.id,
    createdAt: 1, ruleset: { ...board, opensAt: 0, closesAt: 2, finishBy: 4 } };
  expect(isPlayableDungeonAdmission(attempt, 'owner')).toBe(true);
  const previous = 'ranked-dungeon-feats-six-v1';
  expect(isPlayableDungeonAdmission({ ...attempt, rulesetId: previous, ruleset: { ...attempt.ruleset, id: previous } }, 'owner')).toBe(false);
  expect(isPlayableDungeonAdmission(attempt, 'other')).toBe(false);
  expect(isPlayableDungeonAdmission({ ...attempt, createdAt: 2 }, 'owner')).toBe(false);
  expect(isPlayableDungeonAdmission({ ...attempt, rulesetId: issuedFeatFixtureId }, 'owner')).toBe(false);
  expect(isPlayableDungeonAdmission({ ...attempt, ruleset: { ...attempt.ruleset, replayVersion: 1 } }, 'owner')).toBe(false);
});

it('shows only executable choices and stops advertising picks when they run out', () => {
  const fresh = freshRankedDungeon(runId, 1, board);
  expect(productionLedgers(fresh)).toBeNull();
  const xp = 1800;
  const world = { ...fresh, party: fresh.party.map(row => ({ ...row, xp })) };
  const party = HERO_IDS.map(hero => ({ ...freshClassFeatLedger(hero), xp }));
  expect(rankedOfferIds).toHaveLength(7);
  const offers = rankedOffers(party, runId, 0);
  expect(offers.map(row => row.cards.map(card => card.label))).toEqual([
    ['Second Wind', 'Taunt'], ['Mark Target', 'Pinning Shot'], ['Frost Snare', 'Shield'],
  ]);
  const chosen = party.map((hero, index) => ({ ...hero, picks: offers[index].cards.map((card, i) => ({
    earnedTier: i === 0 ? 2 as const : 4 as const, candidateId: qualifiedL10Ids.find(id => id === card.id)!,
  })) }));
  const projected = productionRoster(world, chosen, pins);
  assert(projected);
  const remaining = rankedOffers(productionLedgers({ ...world, party: projected })!, runId, 0);
  expect(remaining).toMatchObject([{ heroId: 'ranger', tier: 6, remaining: 1, cards: [{ label: 'Point Blank Shot' }] }]);
  const all = chosen.map(row => row.heroId === 'ranger' ? { ...row, picks: [...row.picks,
    { earnedTier: 6, candidateId: 'class-feat:ranger:point-blank-shot' } as const] } : row);
  assert(productionRoster(world, all, pins));
  expect(rankedOffers(all, runId, 0)).toEqual([]);
});

const issued = { ...window, rulesetId: pins.id };
function recording(inputs: unknown[]) {
  const base = JSON.parse(record(inputs));
  return JSON.stringify({ ...base, rulesetId: pins.id, versions: { ...base.versions,
    mechanics: pins.mechanicsVersion, progression: pins.progressionVersion } });
}

it('keeps dormant recordings and saves outside player admission', () => {
  expect(isPlayableDungeonAdmission({ runId, playerId: 'owner', seed: 1, status: 'open', createdAt: 1,
    rulesetId: dormantFeatBoard.id, ruleset: { ...dormantFeatBoard, opensAt: 0, closesAt: 2, finishBy: 4 } }, 'owner')).toBe(false);
  expect(replayProductionFeats(record([]), issued, 3)).toBeNull();
  expect(replayProductionFeats(recording([]), window, 3)).toBeNull();
  const mixed = { ...JSON.parse(record([])), rulesetId: pins.id };
  expect(replayProductionFeats(JSON.stringify(mixed), issued, 3)).toBeNull();
  const unavailable = { type: 'feat', heroId: 'fighter', earnedTier: 4, candidateId: 'class-feat:fighter:power-attack' };
  expect(replayProductionFeats(recording([...route.slice(0, -4), unavailable]), issued, 3)).toBeNull();
});

describe.each(rankedOfferIds)('%s', candidateId => {
  const { heroId, tier } = classFeatCandidates.find(row => row.id === candidateId)!;
  // Walk from the first loot pickup to the elite, or from the ninth victory
  // to the third boss for Ranger's earned tier 4. No injected XP or grants.
  const prefix = tier === 2 ? [...route.slice(0, 2), route[5]] : route.slice(0, -4);
  const next = tier === 2 ? route[6] : route.at(-4)!;
  let earned: NonNullable<ReturnType<typeof replayProductionFeats>>;
  beforeAll(() => {
    const result = replayProductionFeats(recording(prefix), issued, 3);
    assert(result);
    earned = result;
  }, 5_000);

  it('offers, saves, reopens and verifies the next encounter', () => {
    assert('cells' in next && next.cells);
    const { dungeon, party } = earned;
    const offer = rankedOffers(party, dungeon.id, dungeon.revision).find(row => row.heroId === heroId);
    expect(offer?.cards.map(card => card.id)).toContain(candidateId);
    assert(offer && (offer.tier === 2 || offer.tier === 4));
    const choice = { type: 'feat', heroId, candidateId, earnedTier: offer.tier } as const;
    const chosen = reduceProductionFeats(party, choice);
    const roster = chosen && productionRoster(dungeon, chosen, pins);
    assert(roster);
    const save = encodeDungeonWithState({ ...dungeon, party: roster });
    assert(save.ok);
    expect(decodeProductionWorld(save.text)).toBeNull();
    const opened = decodeDungeon(save.text);
    assert(opened.ok);
    let state = opened.state;
    const ledger = productionLedgers(state)!;
    for (const cell of next.cells) {
      const step = stepProductionWorld(state, ledger, cell, pins);
      assert(step.ok);
      state = step.state;
    }
    const source = productionBattle(state, ledger, pins);
    assert(source);
    if (candidateId === POINT_BLANK_SHOT.id) expect(ownsScopedPointBlankShot(source.catalog)).toBe(true);
    else {
      const pick = source.roster.find(row => row.heroId === heroId)?.selected.at(-1);
      assert(pick?.kind === 'action');
      expect(source.catalog.abilities[pick.profile.id]).toEqual(pick.profile);
      expect(source.roster.find(row => row.heroId === heroId)?.learned).toContain(pick.profile.id);
    }
    const verified = replayProductionFeats(recording([...prefix, choice, next]), issued, 3);
    expect(verified?.dungeon).toEqual(state);
  }, 5_000);
});

it('counts deferred Ranger picks across tiers without exposing future cards or reusing a choice', () => {
  const ranger = { ...freshClassFeatLedger('ranger'), xp: 840 };
  const offer = (hero: typeof ranger) => rankedOffers([hero], runId, 0)[0];
  expect(offer({ ...ranger, xp: 60 }).remaining).toBe(1);
  expect(offer({ ...ranger, xp: 360 }).remaining).toBe(2);
  expect(offer(ranger)).toMatchObject({ remaining: 3, tier: 2, cards: [{ label: 'Mark Target' }, { label: 'Pinning Shot' }] });
  const first = { type: 'feat', heroId: 'ranger', earnedTier: 2, candidateId: 'class-feat:ranger:mark-target' } as const;
  const picked = reduceProductionFeats([ranger], first)!;
  expect(offer(picked[0])).toMatchObject({ remaining: 2, tier: 4, cards: [{ label: 'Pinning Shot' }, { label: 'Point Blank Shot' }] });
  expect(reduceProductionFeats(picked, { ...first, earnedTier: 4 })).toBeNull();
  const second = reduceProductionFeats(picked, { ...first, earnedTier: 4, candidateId: POINT_BLANK_SHOT.id })!;
  expect(offer(second[0])).toMatchObject({ remaining: 1, tier: 6, cards: [{ label: 'Pinning Shot' }] });
  const last = reduceProductionFeats(second, { ...first, earnedTier: 6, candidateId: 'class-feat:ranger:pinning-shot' })!;
  expect(offer(last[0])).toBeUndefined();
});

it('rebuilds an active Shield from the earned Mage choice after a verified reload', () => {
  const choice = { type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: MAGE_SHIELD_CANDIDATE };
  const cast = { type: 'useAbility', unitId: 3, abilityId: MAGE_SHIELD.id, target: { unitId: 3 } };
  const inputs = [...route.slice(0, 2), choice, route[5], route[6],
    { type: 'combat', decisions: [cast, { type: 'reload' }] }];
  expect(advanceProductionCheckpoint(null, recording(inputs.filter(group => group !== choice)), issued, 3)).toBeNull();
  const bytes = advanceProductionCheckpoint(null, recording(inputs), issued, 3);
  assert(bytes);
  const saved = openProductionCheckpoint(bytes, issued, 3);
  assert(saved);
  const state = saved.progress.dungeon;
  const source = productionBattle(state, saved.party, pins);
  assert(source);
  expect(scopedMageShieldProfile(source.catalog)).toBe(MAGE_SHIELD);
  const mage = state.activeBattle!.units.find(unit => unit.id === 3)!;
  const before = source.initial.units.find(unit => unit.id === 3)!;
  expect(mage.mageShield?.remaining).toBe(2);
  expect(combatStats(mage, source.catalog).armorClass).toBe(combatStats(before, source.catalog).armorClass + 4);
  expect(saved.progress.reloads).toHaveLength(2);
});
