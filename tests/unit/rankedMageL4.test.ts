import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import { decodeProductionFeatReplay, advanceProductionCheckpoint, openProductionCheckpoint, replayProductionFeats } from '../../src/domain/rankedProductionFeatReplay';
import { mageRayPins as pins, fighterL4Pins, rangerL4Pins, playerFeatPins, type OfferPins } from '../../src/domain/rankedDungeonProductionFeats';
import { combat, record, route, window } from '../helpers/rankedEarned';
import { attack, end, strike } from '../helpers/partyFloorTwo';
import { productionBattle, decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { BattleSession } from '../../src/app/BattleSession';
import { rankedOffers } from '../../src/app/rankedDungeonFeatPicker';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
import { checkpointLevelFour } from '../helpers/settleLevelFour';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE, scopedMageShieldProfile } from '../../src/domain/mageShield';
import { SCORCHING_RAY, SCORCHING_RAY_CANDIDATE, scopedScorchingRayProfile } from '../../src/domain/scorchingRay';

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const issued = { ...window, runId, rulesetId: pins.id };
function recording(inputs: unknown[], policy: OfferPins = pins) {
  const base = JSON.parse(record(inputs).replaceAll(window.runId, runId));
  return JSON.stringify({ ...base, rulesetId: policy.id, versions: { ...base.versions,
    mechanics: policy.mechanicsVersion, progression: policy.progressionVersion } });
}
const prefix = route.slice(0, 30);
const choice = { type: 'feat', heroId: 'mage', earnedTier: 4, candidateId: SCORCHING_RAY_CANDIDATE } as const;
const inputs = [...prefix, choice, route[30]];
const opening = [strike(4), end(1)];
const reload = { type: 'reload' } as const;
const previous = [playerFeatPins, rangerL4Pins, fighterL4Pins];

it('earns the Mage offer after nine wins and leaves the preceding boards unchanged', () => {
  const earned = replayProductionFeats(recording(prefix), issued, 3);
  assert(earned);
  const mage = earned.party[2];
  expect(mage).toMatchObject({ heroId: 'mage', xp: 385 });
  const cards = (policy: OfferPins, hero = mage) =>
    rankedOffers([hero], runId, earned.dungeon.revision, policy)[0]?.cards.map(card => card.label);
  expect(cards(pins, { ...mage, xp: 359 })).toBeUndefined();
  expect(cards(pins, { ...mage, picks: [] })).toEqual(['Frost Snare', 'Shield']);
  expect(cards(pins)).toEqual(['Shield', 'Scorching Ray']);
  for (const board of previous) {
    expect(cards(board)).toEqual(['Shield']);
    expect(decodeProductionFeatReplay(recording(inputs).replace(pins.id, board.id), { ...issued, rulesetId: board.id }, 3)).toBeNull();
    expect(decodeProductionFeatReplay(recording(inputs, board), { ...issued, rulesetId: board.id }, 3)).toBeNull();
  }
});

describe('third-floor Mage encounter', () => {
  // Creating and reopening the checkpoint each independently replay nine victories.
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
    expect(scopedMageShieldProfile(source.catalog)).toBeNull();
    // Projection only. The earned recording itself uses Frost Snare in the second battle.
    const alternate = restored.party.map(hero => hero.heroId === 'mage' ? { ...hero,
      picks: hero.picks.map(pick => pick.earnedTier === 2 ? { ...pick, candidateId: MAGE_SHIELD_CANDIDATE } as const : pick),
    } : hero);
    const paired = productionBattle(state, alternate, pins);
    assert(paired);
    expect(scopedMageShieldProfile(paired.catalog)).toBe(MAGE_SHIELD);
    expect(scopedScorchingRayProfile(paired.catalog)).toBe(SCORCHING_RAY);
    const session = new BattleSession(source.catalog, state.activeBattle, state.activeBattle.seed, undefined, false, source.battlefield);
    expect(ownedAbilities(session).map(ability => ability.id)).toContain(SCORCHING_RAY.id);
    const target = session.state.units.find(unit => unit.id === 5)!;
    expect(target.hp).toBe(12);
    const command = actionCommand(session, SCORCHING_RAY.id, target.cell);
    assert(command);
    expect(command).toEqual(attack(3, SCORCHING_RAY.id, 5));
    expect(session.prepare(command)).toMatchObject({ ok: true, kind: 'scorchingRay',
      scorchingRay: { dice: 4, sides: 6, damageType: 'fire' } });
    const step = session.confirm();
    assert(step);
    return { command, after: step.after };
  }

  let shot: ReturnType<typeof cast>;
  beforeAll(() => { shot = cast(); }, 5000);

  it('fires the selected ray through the battle controls after reload on floor three', () => {
    expect(shot.after.units.find(unit => unit.id === 5)?.hp).toBe(0);
    expect(shot.after.units.find(unit => unit.id === 3)?.scorchingRayUsed).toBe(true);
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
      // Pass until the remaining enemy wins.
      const passes = [3,1,3,1,3,1,1,1,1,1,1,1].map(end);
      const replay = recording([...inputs, combat([...opening, reload, shot.command, reload, ...passes])]);
      complete = checkpointLevelFour(pins, runId, replay, cleanup => { close = cleanup; });
    }, 5000);

    it('restores the spent cast and settles the fictional defeat once', () => {
      expect(complete().state.activeBattle).toEqual(shot.after);
    });
  });
});
