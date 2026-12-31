import { FALSE_LIFE, FALSE_LIFE_CANDIDATE, scopedFalseLifeBonus } from '../../src/domain/falseLife';
import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import { playProductionCombat, reduceProductionFeats, decodeProductionFeatReplay, advanceProductionCheckpoint, openProductionCheckpoint, replayProductionFeats } from '../../src/domain/rankedProductionFeatReplay';
import { magePairPins as pins, mageRayPins, fighterL4Pins, rangerL4Pins, playerFeatPins, type OfferPins } from '../../src/domain/rankedDungeonProductionFeats';
import { combat, record, route, window } from '../helpers/rankedEarned';
import { attack, end, strike } from '../helpers/partyFloorTwo';
import { productionBattle, stepProductionWorld, decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { BattleSession } from '../../src/app/BattleSession';
import { rankedOffers } from '../../src/app/rankedDungeonFeatPicker';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
import { checkpointLevelFour } from '../helpers/settleLevelFour';
import { productionRoster } from '../../src/domain/rankedProductionEncounter';
import type { RankedDungeonReplayProgress } from '../../src/domain/rankedDungeonReplay';
import { matchesMageL4Grant } from '../../src/domain/mageL4Scope';
import { SCORCHING_RAY, SCORCHING_RAY_CANDIDATE, scopedScorchingRayProfile } from '../../src/domain/scorchingRay';

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const issued = { ...window, runId, rulesetId: pins.id };
function recording(inputs: unknown[], policy: OfferPins = pins) {
  const base = JSON.parse(record(inputs).replaceAll(window.runId, runId));
  return JSON.stringify({ ...base, rulesetId: policy.id, versions: { ...base.versions,
    mechanics: policy.mechanicsVersion, progression: policy.progressionVersion } });
}
const prefix = route.slice(0, 30);
const choice = { type: 'feat', heroId: 'mage', earnedTier: 4, candidateId: FALSE_LIFE_CANDIDATE } as const;
const inputs = [...prefix, choice, route[30]];
const opening = [strike(4), end(1)];
const reload = { type: 'reload' } as const;
const previous = [playerFeatPins, rangerL4Pins, fighterL4Pins, mageRayPins];

let earned: NonNullable<ReturnType<typeof replayProductionFeats>>;
beforeAll(() => {
  const result = replayProductionFeats(recording(prefix), issued, 3);
  assert(result);
  earned = result;
}, 5000);

it('offers False Life at tier four only on the new board', () => {
  const mage = earned.party[2];
  expect(mage).toMatchObject({ heroId: 'mage', xp: 385 });
  const cards = (policy: OfferPins, hero = mage) =>
    rankedOffers([hero], runId, earned.dungeon.revision, policy)[0]?.cards.map(card => card.label);
  expect(cards(pins, { ...mage, xp: 359 })).toBeUndefined();
  expect(cards(pins, { ...mage, picks: [] })).toEqual(['Frost Snare', 'Shield']);
  expect(cards(pins)).toEqual(['Shield', 'Scorching Ray', 'False Life']);
  for (const board of previous) {
    expect(cards(board)).toEqual(board === mageRayPins ? ['Shield', 'Scorching Ray'] : ['Shield']);
    const old = { ...issued, rulesetId: board.id };
    expect(decodeProductionFeatReplay(recording(inputs).replace(pins.id, board.id), old, 3)).toBeNull();
    expect(decodeProductionFeatReplay(recording(inputs, board), old, 3)).toBeNull();
  }
});

const life = attack(3, FALSE_LIFE.id, 3);
const ray = attack(3, SCORCHING_RAY.id, 5);
it.each([
  [FALSE_LIFE_CANDIDATE, SCORCHING_RAY_CANDIDATE],
  [SCORCHING_RAY_CANDIDATE, FALSE_LIFE_CANDIDATE],
] as const)('binds both spells across reload when %s was picked first', (first, second) => {
  // Projection fixture only. The signed finish below uses actual earned XP throughout.
  const levelSix = earned.party.map(hero => hero.heroId === 'mage' ? { ...hero, xp: 840 } : hero);
  const one = reduceProductionFeats(levelSix, { ...choice, candidateId: first });
  assert(one);
  const offered = rankedOffers([one[2]], runId, earned.dungeon.revision, pins)[0];
  expect(offered.tier).toBe(6);
  expect(offered.cards.map(card => card.id)).toEqual(['class-feat:mage:shield', second]);
  expect(reduceProductionFeats(one, { ...choice, earnedTier: 6, candidateId: first })).toBeNull();
  const both = reduceProductionFeats(one, { ...choice, earnedTier: 6, candidateId: second });
  assert(both);
  const entry = { ...earned.dungeon, party: earned.dungeon.party.map(hero => hero.heroId === 'mage' ? { ...hero, xp: 840 } : hero) };
  expect(productionRoster(entry, both, mageRayPins)).toBeNull();
  const roster = productionRoster(entry, both, pins);
  assert(roster);
  const path = route[30];
  assert('cells' in path && path.cells);
  const progress: RankedDungeonReplayProgress = { dungeon: { ...entry, party: roster }, inputIndex: 0, decisionIndex: 0,
    battle: null, commands: 0, battles: [...earned.battles], reloads: [] };
  for (const cell of path.cells) {
    const step = stepProductionWorld(progress.dungeon, both, cell, pins);
    assert(step.ok);
    progress.dungeon = step.state;
  }
  assert(playProductionCombat(progress, both, [...opening, life, reload, end(3), end(1), ray, reload], true, pins));
  expect(progress.reloads).toHaveLength(2);
  const source = productionBattle(progress.dungeon, both, pins);
  assert(source);
  expect(scopedFalseLifeBonus(source.catalog)).toBe(6);
  expect(scopedScorchingRayProfile(source.catalog)).toBe(SCORCHING_RAY);
  expect(progress.dungeon.activeBattle?.units.find(u => u.id === 3)).toMatchObject({ falseLifeHp: 7, scorchingRayUsed: true });
  const copy = Object.freeze({ ...source.catalog });
  expect(matchesMageL4Grant(copy, FALSE_LIFE.id)).toBe(false);
  expect(matchesMageL4Grant(copy, SCORCHING_RAY.id)).toBe(false);
});

describe('earned False Life in encounter ten', () => {
  let checkpoint: string;
  beforeAll(() => {
    const bytes = advanceProductionCheckpoint(null, recording([...inputs, combat([...opening, reload])]), issued, 3);
    assert(bytes);
    checkpoint = bytes;
  }, 5000);

  function cast() {
    const restored = openProductionCheckpoint(checkpoint, issued, 3);
    assert(restored);
    const state = restored.progress.dungeon;
    const source = productionBattle(state, restored.party, pins);
    assert(source && state.activeBattle);
    expect(scopedScorchingRayProfile(source.catalog)).toBeNull();
    const session = new BattleSession(source.catalog, state.activeBattle, state.activeBattle.seed, undefined, false, source.battlefield);
    expect(ownedAbilities(session).map(ability => ability.id)).toContain(FALSE_LIFE.id);
    const command = actionCommand(session, FALSE_LIFE.id, session.active.cell);
    assert(command);
    expect(command).toEqual(life);
    expect(session.prepare(command)).toMatchObject({ ok: true, kind: 'falseLife', die: 10, levelBonus: 4 });
    const step = session.confirm();
    assert(step);
    return { command, after: step.after };
  }

  let castResult: ReturnType<typeof cast>;
  beforeAll(() => { castResult = cast(); }, 5000);

  it('adds only temporary HP and rejects saves on all earlier boards', () => {
    expect(castResult.after.units.find(unit => unit.id === 3)).toMatchObject({ hp: 23, falseLifeHp: 5 });
    for (const board of previous) {
      expect(decodeProductionWorld(JSON.parse(checkpoint).world, board)).toBeNull();
      expect(openProductionCheckpoint(checkpoint, { ...issued, rulesetId: board.id }, 3)).toBeNull();
    }
  });

  describe('signed finish', () => {
    let close: (() => void) | undefined;
    let complete: ReturnType<typeof checkpointLevelFour>;
    afterAll(() => close?.());
    beforeAll(() => {
      const passes = [3,1,3,1,3,1,1,1,1,1].map(end);
      const replay = recording([...inputs, combat([...opening, reload, castResult.command, reload, ...passes])]);
      complete = checkpointLevelFour(pins, runId, replay, cleanup => { close = cleanup; });
    }, 5000);

    it('restores the pool and settles the fictional defeat exactly once', () => {
      expect(complete().state.activeBattle).toEqual(castResult.after);
    });
  });
});
