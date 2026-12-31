import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { rankedOffers } from '../../src/app/rankedDungeonFeatPicker';
import { fighterL4Pins as pins, playerFeatPins, rangerL4Pins } from '../../src/domain/rankedDungeonProductionFeats';
import { decodeProductionFeatReplay, advanceProductionCheckpoint, openProductionCheckpoint, replayProductionFeats } from '../../src/domain/rankedProductionFeatReplay';
import { productionBattle, decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { combatStats } from '../../src/domain/effects';
import { checkpointLevelFour } from '../helpers/settleLevelFour';
import { actionCommand, ownedAbilities } from '../../src/ui/battleActions';
import { combat, record, route, window } from '../helpers/rankedEarned';
import { attack, end, move } from '../helpers/partyFloorTwo';

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const issued = { ...window, runId, rulesetId: pins.id };
function recording(inputs: unknown[], policy: typeof pins | typeof playerFeatPins | typeof rangerL4Pins = pins) {
  const base = JSON.parse(record(inputs).replaceAll(window.runId, runId));
  return JSON.stringify({ ...base, rulesetId: policy.id, versions: { ...base.versions,
    mechanics: policy.mechanicsVersion, progression: policy.progressionVersion } });
}
const prefix = route.slice(0, 24);
const choices = [
  ['class-feat:fighter:power-attack', 'ability:power_attack', 4],
  ['class-feat:fighter:total-defense', 'ability:total_defense', 1],
] as const;
const opening = [end(3), move(1, 4, 6)];
const reload = { type: 'reload' } as const;

// The issued party earns 390 Fighter XP in six victories, spending tier two on Second Wind.
it('offers the Fighter pair only on its successor and only after earning tier four', () => {
  const earned = replayProductionFeats(recording(prefix), issued, 3);
  assert(earned);
  const fighter = earned.party[0];
  expect(fighter).toMatchObject({ heroId: 'fighter', xp: 390 });
  const cards = (hero: typeof fighter, policy: typeof pins | typeof rangerL4Pins | typeof playerFeatPins) =>
    rankedOffers([hero], runId, earned.dungeon.revision, policy)[0]?.cards.map(card => card.label);
  expect(cards({ ...fighter, picks: [] }, pins)).toEqual(['Second Wind', 'Taunt']);
  expect(cards({ ...fighter, xp: 359 }, pins)).toBeUndefined();
  expect(cards(fighter, playerFeatPins)).toEqual(['Taunt']);
  expect(cards(fighter, rangerL4Pins)).toEqual(['Taunt']);
  expect(cards(fighter, pins)).toEqual(['Taunt', 'Power Attack', 'Total Defense']);
  expect(rankedOffers(earned.party, runId, 0, pins).find(row => row.heroId === 'ranger')?.cards
    .map(card => card.label)).toEqual(['Pinning Shot', 'Point Blank Shot', 'Rapid Shot']);
});

describe.each(choices)('%s', (candidateId, id, target) => {
  const choice = { type: 'feat', heroId: 'fighter', earnedTier: 4, candidateId };
  const inputs = [...prefix, choice, route[24]];

  // Both checkpoint creation and authenticated reopening replay all six wins.
  // Share only this choice's verified start, under the same deadline as each test.
  let checkpoint: string;
  let restored: NonNullable<ReturnType<typeof openProductionCheckpoint>>;
  beforeAll(() => {
    const bytes = advanceProductionCheckpoint(null, recording([...inputs, combat([...opening, reload])]), issued, 3);
    assert(bytes);
    checkpoint = bytes;
  }, 5_000);
  beforeAll(() => {
    const opened = openProductionCheckpoint(checkpoint, issued, 3);
    assert(opened);
    restored = opened;
  }, 5000);

  it('reopens the earned choice only under the successor pins', () => {
    expect(restored.party[0].picks.at(-1)).toMatchObject({ candidateId, earnedTier: 4 });
    for (const previous of [playerFeatPins, rangerL4Pins]) {
      expect(decodeProductionFeatReplay(recording(inputs, previous), { ...issued, rulesetId: previous.id }, 3)).toBeNull();
      expect(decodeProductionWorld(JSON.parse(checkpoint).world, previous)).toBeNull();
      expect(openProductionCheckpoint(checkpoint, { ...issued, rulesetId: previous.id }, 3)).toBeNull();
    }
  });

  describe('signed finish', () => {
    let close: (() => void) | undefined;
    let complete: ReturnType<typeof checkpointLevelFour>;
    let after: NonNullable<typeof restored.progress.dungeon.activeBattle>;
    let catalog: BattleSession['catalog'];
    let beforeAC: number;
    afterAll(() => close?.());
    beforeAll(() => {
      const state = restored.progress.dungeon;
      const source = productionBattle(state, restored.party, pins);
      assert(source && state.activeBattle);
      const session = new BattleSession(source.catalog, state.activeBattle, state.activeBattle.seed, undefined, false, source.battlefield);
      expect(ownedAbilities(session).map(ability => ability.id)).toContain(id);
      const command = actionCommand(session, id, session.state.units.find(unit => unit.id === target)!.cell);
      assert(command);
      expect(command).toEqual(attack(1, id, target));
      catalog = source.catalog;
      beforeAC = combatStats(session.active, source.catalog).armorClass;
      const preview = session.prepare(command);
      if (target === 4) {
        const basic = session.preview(attack(1, 'ability:basic_attack', target));
        assert(basic.ok && 'bonus' in basic && 'damage' in basic);
        expect(preview).toMatchObject({ ok: true, bonus: basic.bonus - 2, damage: basic.damage + 2 });
      } else expect(preview).toMatchObject({ ok: true, kind: 'totalDefense', dodgeBonus: 4 });
      const step = session.confirm();
      assert(step);

      // Pass to defeat after the action. Defense keeps the other heroes alive one extra round.
      const passes = [1,2,3, 1,2,3, 1,2,3, 1,2,3, ...(target === 1 ? [1,2,3] : []), 1,1,1,1].map(end);
      const replay = recording([...inputs, combat([...opening, reload, command, reload, ...passes])]);
      after = step.after;
      complete = checkpointLevelFour(pins, runId, replay, cleanup => { close = cleanup; });
    }, 5_000);

    it('uses the battle controls and settles once after reload', () => {
      const saved = complete();
      expect(saved.state.activeBattle).toEqual(after);
      if (target === 1) {
        const actor = saved.state.activeBattle!.units.find(unit => unit.id === 1)!;
        expect(combatStats(actor, catalog).armorClass).toBe(beforeAC + 4);
        expect(actor.totalDefense).toBe(true);
      }
    }, 5_000);
  });
});
