import { DRIVING_BASH, DRIVING_BASH_CANDIDATE, scopedDrivingBashProfile } from '../../src/domain/drivingBash';
import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import { reduceProductionFeats, decodeProductionFeatReplay, advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay';
import { bashPins as pins, magePairPins, mageRayPins, fighterL4Pins, rangerL4Pins, playerFeatPins, type OfferPins } from '../../src/domain/rankedDungeonProductionFeats';
import { fighterSixJourney } from '../helpers/fighterSixJourney';
import { combat } from '../helpers/rankedEarned';
import { attack, end, move } from '../helpers/partyFloorTwo';
import { productionBattle, decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { BattleSession } from '../../src/app/BattleSession';
import { rankedOffers } from '../../src/app/rankedDungeonFeatPicker';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
import { checkpointLevelFour } from '../helpers/settleLevelFour';
import { productionRoster } from '../../src/domain/rankedProductionEncounter';

const choice = { type: 'feat', heroId: 'fighter', earnedTier: 6, candidateId: DRIVING_BASH_CANDIDATE } as const;
const { inputs, runId, issued, recording } = fighterSixJourney(pins, choice);
const previous = [playerFeatPins, rangerL4Pins, fighterL4Pins, mageRayPins, magePairPins];
const reload = { type: 'reload' } as const;
const approach = move(1, 3, 8);

// Share the earned checkpoint, not the time budget. The approach and each
// signed claim independently replay all fourteen victories.
function bash() {
  const checkpoint = advanceProductionCheckpoint(null, recording([...inputs, combat([approach, reload])]), issued, 3);
  assert(checkpoint);
  const { world } = JSON.parse(checkpoint);
  const restored = decodeProductionWorld(world, pins);
  assert(restored?.state.activeBattle);
  const { state, party } = restored;

  const battle = restored.state.activeBattle;
  const source = productionBattle(state, party, pins);
  assert(source);
  expect(scopedDrivingBashProfile(source.catalog)).toBe(DRIVING_BASH);
  const session = new BattleSession(source.catalog, battle, battle.seed, undefined, false, source.battlefield);
  expect(ownedAbilities(session).map(ability => ability.id)).toContain(DRIVING_BASH.id);
  const command = actionCommand(session, DRIVING_BASH.id, { x: 3, y: 7 });
  assert(command);
  expect(command).toEqual(attack(1, DRIVING_BASH.id, 4));
  expect(session.prepare(command)).toMatchObject({ ok: true, kind: 'drivingBash', push: { to: { x: 3, y: 6 } } });
  const step = session.confirm();
  assert(step);
  expect(step.after.units.find(u => u.id === 4)).toMatchObject({ hp: 14, cell: { x: 3, y: 6 } });
  expect(step.after.units.find(u => u.id === 1)).toMatchObject({ hasActed: true, cell: { x: 3, y: 8 } });

  return { world, state, party, command, after: step.after };
}

let result: ReturnType<typeof bash>;
beforeAll(() => { result = bash(); }, 5_000);

it('offers earned Driving Bash only on the successor and rejects earlier boards', () => {
  const { world, state, party } = result;
  // No XP or picks change on the walk to encounter fifteen. Replay the last
  // choice against the earned ledger and require the exact saved result.
  const [chosen, ...others] = party;
  expect(chosen).toMatchObject({ heroId: 'fighter', xp: 840 });
  const fighter = { ...chosen, picks: chosen.picks.slice(0, -1) };
  const cards = (policy: OfferPins, hero = fighter) =>
    rankedOffers([hero], runId, state.revision, policy)[0]?.cards.map(card => card.label);
  expect(cards(pins, { ...fighter, xp: 839 })).toBeUndefined();
  expect(cards(pins)).toEqual(['Power Attack', 'Total Defense', 'Driving Bash']);
  expect(reduceProductionFeats([fighter, ...others], choice)).toEqual(party);
  expect(reduceProductionFeats(party, choice)).toBeNull();
  for (const board of previous) {
    expect(cards(board)).toEqual(board === playerFeatPins || board === rangerL4Pins ? undefined : ['Power Attack', 'Total Defense']);
    expect(productionRoster(state, party, board)).toBeNull();
    expect(decodeProductionWorld(world, board)).toBeNull();
    const old = { ...issued, rulesetId: board.id };
    expect(decodeProductionFeatReplay(recording(inputs).replace(pins.id, board.id), old, 3)).toBeNull();
    expect(decodeProductionFeatReplay(recording(inputs, board), old, 3)).toBeNull();
  }
}, 5_000);

describe('signed finish after reloading Driving Bash', () => {
  let close: (() => void) | undefined;
  let complete: ReturnType<typeof checkpointLevelFour>;
  afterAll(() => close?.());

  beforeAll(() => {
    const replay = recording([...inputs, combat([approach, reload, result.command, reload, end(1), end(1), end(1), end(1)])]);
    complete = checkpointLevelFour(pins, runId, replay, cleanup => { close = cleanup; });
  }, 5_000);

  it('reconstructs the push and settles encounter fifteen exactly once', () => {
    expect(complete().state.activeBattle).toEqual(result.after);
  }, 5_000);
});
