import { DRIVING_BASH, DRIVING_BASH_CANDIDATE, scopedDrivingBashProfile } from '../../src/domain/drivingBash';
import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import { reduceProductionFeats, decodeProductionFeatReplay, advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay';
import { bashPins as pins, magePairPins, mageRayPins, fighterL4Pins, rangerL4Pins, playerFeatPins, type OfferPins } from '../../src/domain/rankedDungeonProductionFeats';
import { combat, record, full, window } from '../helpers/rankedEarned';
import { attack, end, move, strike } from '../helpers/partyFloorTwo';
import { productionBattle, decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { BattleSession } from '../../src/app/BattleSession';
import { rankedOffers } from '../../src/app/rankedDungeonFeatPicker';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
import { checkpointLevelFour } from '../helpers/settleLevelFour';
import { productionRoster } from '../../src/domain/rankedProductionEncounter';

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const issued = { ...window, runId, rulesetId: pins.id };
function recording(inputs: unknown[], policy: OfferPins = pins) {
  const base = JSON.parse(record(inputs).replaceAll(window.runId, runId));
  return JSON.stringify({ ...base, rulesetId: policy.id, versions: { ...base.versions,
    mechanics: policy.mechanicsVersion, progression: policy.progressionVersion } });
}
const choice = { type: 'feat', heroId: 'fighter', earnedTier: 6, candidateId: DRIVING_BASH_CANDIDATE } as const;
const walk = (cells: number[]) => ({ type: 'walk', cells });
const heal = attack(1, 'ability:second_wind', 1);
// Finish floor four with the surviving Fighter. Three victories take 625 XP to 840.
const prefix = [
  ...full,
  walk([259, 260, 261, 293, 325, 357, 358, 359, 360, 361, 393, 425, 457, 489, 490, 491, 492, 493, 494, 495, 496, 464, 432, 433, 434]),
  combat([
    move(1, 5, 5), strike(4), end(1), move(1, 7, 5), strike(5), end(1), strike(4),
    end(1), move(1, 5, 5), strike(5), end(1), move(1, 4, 5), heal, end(1),
    move(1, 6, 4), strike(6), end(1), move(1, 5, 2), strike(6), end(1), strike(4),
  ]),
  walk([434, 435, 436, 468, 500, 532, 564, 596, 628, 629, 630, 631, 632, 633, 634, 635]),
  combat([
    heal, end(1), strike(4), end(1), end(1), strike(6), end(1),
    move(1, 5, 11), strike(6), end(1), strike(5), end(1), move(1, 6, 11), end(1),
    strike(4), end(1), strike(4), end(1), move(1, 7, 10), strike(5), end(1),
    strike(5),
  ]),
  walk([635, 636, 637, 669, 701, 702, 734]),
  combat([
    move(1, 7, 10), heal, end(1), move(1, 8, 9), strike(5), end(1), move(1, 7, 7),
    strike(4), end(1), move(1, 6, 4), end(1), move(1, 7, 2), end(1), move(1, 8, 2),
    strike(4), end(1), move(1, 6, 2), strike(5), end(1), strike(4), end(1),
    move(1, 7, 1), strike(4), end(1), strike(4),
  ]),
];
const inputs = [...prefix, choice, walk([
  734, 766, 798, 797, 796, 795, 794, 793, 792, 791, 790, 789, 788, 820,
  819, 818, 817, 816, 815, 814, 813, 812, 811, 810, 809, 841, 873, 905,
  937, 969, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49,
  50, 51, 52, 53, 54, 55, 56, 92, 128, 164, 200, 236, 272, 271,
])];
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
