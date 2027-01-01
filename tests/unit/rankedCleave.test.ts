import { DRIVING_BASH, DRIVING_BASH_CANDIDATE, scopedDrivingBashProfile } from '../../src/domain/drivingBash';
import { CLEAVE_CANDIDATE, ownsCleaveCatalog } from '../../src/domain/cleave';
import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import { reduceProductionFeats, decodeProductionFeatReplay, advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay';
import { cleavePins as pins, bashPins, magePairPins, mageRayPins, fighterL4Pins, rangerL4Pins, playerFeatPins, type OfferPins } from '../../src/domain/rankedDungeonProductionFeats';
import { fighterSixJourney } from '../helpers/fighterSixJourney';
import { combat } from '../helpers/rankedEarned';
import { end, move, strike } from '../helpers/partyFloorTwo';
import { productionBattle, decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { BattleSession } from '../../src/app/BattleSession';
import { rankedOffers } from '../../src/app/rankedDungeonFeatPicker';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
import { checkpointLevelFour } from '../helpers/settleLevelFour';
import { productionRoster } from '../../src/domain/rankedProductionEncounter';

const choice = { type: 'feat', heroId: 'fighter', earnedTier: 6, candidateId: CLEAVE_CANDIDATE } as const;
const { inputs, runId, issued, recording } = fighterSixJourney(pins, choice);
const previous = [playerFeatPins, rangerL4Pins, fighterL4Pins, mageRayPins, magePairPins, bashPins];
const reload = { type: 'reload' } as const;
const approach = [move(1, 3, 8), strike(4), end(1), move(1, 5, 9), strike(6), end(1)];

// The approach and each signed claim replay all fourteen victories under separate deadlines.
function cleave() {
  const checkpoint = advanceProductionCheckpoint(null, recording([...inputs, combat([...approach, reload])]), issued, 3);
  assert(checkpoint);
  const { world } = JSON.parse(checkpoint);
  const restored = decodeProductionWorld(world, pins);
  assert(restored?.state.activeBattle);
  const { state, party } = restored;

  const battle = restored.state.activeBattle;
  const source = productionBattle(state, party, pins);
  assert(source);
  expect(ownsCleaveCatalog(source.catalog)).toBe(true);
  expect(ownsCleaveCatalog({ ...source.catalog })).toBe(false);
  const session = new BattleSession(source.catalog, battle, battle.seed, undefined, false, source.battlefield);
  const guard = 'ability:guarded_strike';
  expect(ownedAbilities(session).map(ability => ability.id)).toContain(guard);
  const command = actionCommand(session, guard, { x: 6, y: 9 });
  assert(command);
  expect(command).toEqual(strike(6));
  expect(session.prepare(command)).toMatchObject({ ok: true });
  const step = session.confirm();
  assert(step);
  expect(step.events.filter(event => event.type === 'attackRolled')).toMatchObject([
    { targetId: 6, natural: 10, result: 'hit' }, { targetId: 4, natural: 20, result: 'critical' },
  ]);
  expect(step.events.filter(event => event.type === 'damaged')).toMatchObject([
    { unitId: 6, damage: 5, hp: 0 }, { unitId: 4, damage: 10, hp: 0 },
  ]);
  expect(step.events.filter(event => event.type === 'guarded')).toHaveLength(1);
  expect(step.after.units.find(u => u.id === 1)).toMatchObject({ hasActed: true, cell: { x: 5, y: 9 } });

  return { world, state, party, command, after: step.after };
}

let result: ReturnType<typeof cleave>;
beforeAll(() => { result = cleave(); }, 5_000);

it('offers earned Cleave only on the successor and rejects earlier boards', () => {
  const { world, state, party } = result;
  // No XP or picks change on the walk to encounter fifteen. Replay the last
  // choice against the earned ledger and require the exact saved result.
  const [chosen, ...others] = party;
  expect(chosen).toMatchObject({ heroId: 'fighter', xp: 840 });
  const fighter = { ...chosen, picks: chosen.picks.slice(0, -1) };
  const cards = (policy: OfferPins, hero = fighter) =>
    rankedOffers([hero], runId, state.revision, policy)[0]?.cards.map(card => card.label);
  expect(cards(pins, { ...fighter, xp: 839 })).toBeUndefined();
  expect(cards(pins)).toEqual(['Power Attack', 'Total Defense', 'Cleave', 'Driving Bash']);
  expect(reduceProductionFeats([fighter, ...others], choice)).toEqual(party);
  expect(reduceProductionFeats(party, choice)).toBeNull();
  const alternative = reduceProductionFeats([fighter, ...others], { ...choice, candidateId: DRIVING_BASH_CANDIDATE });
  assert(alternative);
  const bash = productionBattle(state, alternative, pins);
  assert(bash);
  expect(scopedDrivingBashProfile(bash.catalog)).toBe(DRIVING_BASH);
  expect(ownsCleaveCatalog(bash.catalog)).toBe(false);
  for (const board of previous) {
    expect(cards(board)).toEqual(board === playerFeatPins || board === rangerL4Pins ? undefined :
      board === bashPins ? ['Power Attack', 'Total Defense', 'Driving Bash'] : ['Power Attack', 'Total Defense']);
    expect(productionRoster(state, party, board)).toBeNull();
    expect(decodeProductionWorld(world, board)).toBeNull();
    const old = { ...issued, rulesetId: board.id };
    expect(decodeProductionFeatReplay(recording(inputs).replace(pins.id, board.id), old, 3)).toBeNull();
    expect(decodeProductionFeatReplay(recording(inputs, board), old, 3)).toBeNull();
  }
}, 5_000);

describe('signed finish after reloading Cleave', () => {
  let close: (() => void) | undefined;
  let complete: ReturnType<typeof checkpointLevelFour>;
  afterAll(() => close?.());

  beforeAll(() => {
    const passes = Array.from({ length: 11 }, () => end(1));
    const replay = recording([...inputs, combat([...approach, reload, result.command, reload, ...passes])]);
    complete = checkpointLevelFour(pins, runId, replay, cleanup => { close = cleanup; });
  }, 5_000);

  it('reconstructs both strikes and settles encounter fifteen exactly once', () => {
    expect(complete().state.activeBattle).toEqual(result.after);
  }, 5_000);
});
