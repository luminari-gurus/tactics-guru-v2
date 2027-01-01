import { MANYSHOT, scopedManyshotProfile } from '../../src/domain/manyshot';
import { ownsScopedRapidShot, RAPID_SHOT_CANDIDATE } from '../../src/domain/rapidShot';
import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import { reduceProductionFeats, decodeProductionFeatReplay, advanceProductionCheckpoint } from '../../src/domain/rankedProductionFeatReplay';
import { manyshotPins as pins, cleavePins, bashPins, magePairPins, mageRayPins, fighterL4Pins, rangerL4Pins, playerFeatPins, type OfferPins } from '../../src/domain/rankedDungeonProductionFeats';
import { choice, manyshotJourney } from '../helpers/manyshotJourney';
import { combat } from '../helpers/rankedEarned';
import { attack, end, shot } from '../helpers/partyFloorTwo';
import { productionBattle, decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { BattleSession } from '../../src/app/BattleSession';
import { rankedOffers } from '../../src/app/rankedDungeonFeatPicker';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
import { checkpointLevelFour } from '../helpers/settleLevelFour';
import { productionRoster } from '../../src/domain/rankedProductionEncounter';

const { inputs, runId, issued, recording } = manyshotJourney;
const previous = [playerFeatPins, rangerL4Pins, fighterL4Pins, mageRayPins, magePairPins, bashPins, cleavePins];
const reload = { type: 'reload' } as const;
const approach = [shot(5), end(2), end(1)];

// The approach and each signed claim replay all fourteen victories under separate deadlines.
function volley() {
  const checkpoint = advanceProductionCheckpoint(null, recording([...inputs, combat([...approach, reload])]), issued, 3);
  assert(checkpoint);
  const { world } = JSON.parse(checkpoint);
  const restored = decodeProductionWorld(world, pins);
  assert(restored?.state.activeBattle);
  const { state, party } = restored;

  const battle = restored.state.activeBattle;
  const source = productionBattle(state, party, pins);
  assert(source);
  expect(scopedManyshotProfile(source.catalog)).toBe(MANYSHOT);
  expect(scopedManyshotProfile({ ...source.catalog })).toBeNull();
  const session = new BattleSession(source.catalog, battle, battle.seed, undefined, false, source.battlefield);
  expect(ownedAbilities(session).map(ability => ability.id)).toContain(MANYSHOT.id);
  const command = actionCommand(session, MANYSHOT.id, { x: 8, y: 9 });
  assert(command);
  expect(command).toEqual(attack(2, MANYSHOT.id, 5));
  expect(session.prepare(command)).toMatchObject({ ok: true, manyshot: { arrows: 2 } });
  const step = session.confirm();
  assert(step);
  expect(step.events.filter(event => event.type === 'attackRolled')).toMatchObject([
    { targetId: 5, natural: 13, bonus: 3, result: 'hit', manyshot: true },
  ]);
  expect(step.events.filter(event => event.type === 'damaged')).toMatchObject([
    { unitId: 5, damage: 5, hp: 12 }, { unitId: 5, damage: 5, hp: 7 },
  ]);
  expect(step.after.units.find(u => u.id === 2)).toMatchObject({ hasActed: true, hasMoved: false });

  return { world, state, party, command, after: step.after };
}

let result: ReturnType<typeof volley>;
beforeAll(() => { result = volley(); }, 5_000);

it('offers earned Manyshot only on the successor and rejects earlier boards', () => {
  const { world, state, party } = result;
  // No XP or picks change on the walk to encounter fifteen. Replay the last
  // choice against the earned ledger and require the exact saved result.
  const [fighter, chosen, mage] = party;
  expect(chosen).toMatchObject({ heroId: 'ranger', xp: 840 });
  const ranger = { ...chosen, picks: chosen.picks.slice(0, -1) };
  const before = [fighter, ranger, mage];
  const cards = (policy: OfferPins, hero = ranger) =>
    rankedOffers([hero], runId, state.revision, policy)[0]?.cards.map(card => card.label);
  expect(cards(pins, { ...ranger, xp: 839 })).toBeUndefined();
  expect(cards(pins)).toEqual(['Pinning Shot', 'Rapid Shot', 'Manyshot']);
  expect(reduceProductionFeats(before, choice)).toEqual(party);
  expect(reduceProductionFeats(party, choice)).toBeNull();
  const deferred = { ...ranger, picks: ranger.picks.slice(0, 1) };
  expect(cards(pins, deferred)).toEqual(['Pinning Shot', 'Point Blank Shot', 'Rapid Shot']);
  expect(reduceProductionFeats([fighter, deferred, mage], { ...choice, earnedTier: 4 })).toBeNull();
  const alternative = reduceProductionFeats(before, { ...choice, candidateId: RAPID_SHOT_CANDIDATE });
  assert(alternative);
  const rapid = productionBattle(state, alternative, pins);
  assert(rapid);
  expect(ownsScopedRapidShot(rapid.catalog)).toBe(true);
  expect(scopedManyshotProfile(rapid.catalog)).toBeNull();
  for (const board of previous) {
    expect(cards(board)).toEqual(board === playerFeatPins ? ['Pinning Shot'] : ['Pinning Shot', 'Rapid Shot']);
    expect(productionRoster(state, party, board)).toBeNull();
    expect(decodeProductionWorld(world, board)).toBeNull();
    const old = { ...issued, rulesetId: board.id };
    expect(decodeProductionFeatReplay(recording(inputs).replace(pins.id, board.id), old, 3)).toBeNull();
    expect(decodeProductionFeatReplay(recording(inputs, board), old, 3)).toBeNull();
  }
}, 5_000);

describe('signed finish after reloading Manyshot', () => {
  let close: (() => void) | undefined;
  let complete: ReturnType<typeof checkpointLevelFour>;
  afterAll(() => close?.());

  beforeAll(() => {
    const passes = [2, 1, 2, 1, 2, 1, 1, 1, 1, 1].map(end);
    const replay = recording([...inputs, combat([...approach, reload, result.command, reload, ...passes])]);
    complete = checkpointLevelFour(pins, runId, replay, cleanup => { close = cleanup; });
  }, 5_000);

  it('reconstructs both arrows and settles encounter fifteen exactly once', () => {
    expect(complete().state.activeBattle).toEqual(result.after);
  }, 5_000);
});
