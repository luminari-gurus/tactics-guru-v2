import { resolveRunBattlefield } from '../../src/domain/runSaveEnvelope';
import { runSaveContext } from '../../src/app/runContext';
import { battleMusic } from '../../src/phaser/battleMusic';
import { landscapeFor } from '../../src/phaser/skyBelow';
import { battleAbilityProgressionHints } from '../../src/ui/hud';
import { MAGE_SHIELD, scopedMageShieldProfile } from '../../src/domain/mageShield';
import { assert, expect, it } from 'vitest';
import { shortFeatJourney as journey, shortItemBoundary } from '../../src/domain/shortFeatJourney';
import { dungeonFeatJourney } from '../../src/domain/dungeonFeatJourney';
import { qualifiedL10Offers } from '../../src/domain/classFeatL10Qualification';
import { BattleSession } from '../../src/app/BattleSession';
import { playerDecision } from '../helpers/playerPolicy';

async function read(text: string | null) {
  assert(text, 'expected a new checkpoint');
  const state = await journey.read(text);
  assert(state, 'checkpoint must reload');
  return state;
}
type State = Awaited<ReturnType<typeof read>>;
async function fight(rest: State, wait = false) {
  let state = await read(await journey.next(rest, { type: 'begin' }));
  assert(state.battle);
  const expected = resolveRunBattlefield(rest.snapshot.items, runSaveContext); assert(expected?.ok);
  expect(state.battle.battlefield).toEqual(expected.descriptor);
  if (rest.save.encounterIndex < 2) {
    expect(landscapeFor(state.battle.initial.mapId, state.battle.battlefield)).toBe('desert');
    expect(battleMusic(state.battle.initial.mapId, state.battle.battlefield)).toBe('desert');
  } else expect(state.battle.battlefield.kind).toBe('authored');
  const battle = new BattleSession(state.battle.catalog, state.battle.initial, state.battle.initial.seed,
    undefined, true, state.battle.battlefield);
  for (let i = 0; i < 150 && battle.phase !== 'ended'; i++) {
    if (battle.phase === 'player') assert(battle.prepare(wait
      ? { type: 'endTurn', unitId: battle.active.id } : playerDecision(battle.state, battle.catalog)).ok);
    const step = battle.phase === 'enemy' ? battle.nextEnemy() : battle.confirm();
    assert(step);
    const command = battle.replay?.commands.at(-1); assert(command);
    state = await read(await journey.next(state, { type: 'turn', command }));
    if (state.battle) expect(state.battle.state).toEqual(battle.state);
    battle.finishPresentation(step.token);
  }
  expect(battle.phase).toBe('ended');
  return state;
}
async function claim(state: State) {
  const { items } = state.snapshot, { offer } = items;
  assert(offer);
  const reward = offer.options.find(o => o.itemId === 'item:healing_draught') ?? offer.options[0];
  return read(await journey.next(state, { type: 'item', command: {
    ...shortItemBoundary(items), type: 'claimReward', itemId: reward.itemId, offerId: offer.id,
  } }));
}
it('earns a real second reward, retains the pick through claim and reconstructs a terminal boss run', async () => {
  const first = await read(journey.fresh('short-journey', 90));
  expect(await dungeonFeatJourney.read(first.text)).toBeNull();
  const one = await fight(first);
  expect(one.save.phase).toBe('reward');
  expect(one.ledgers.every(h => !qualifiedL10Offers(h).pending)).toBe(true);
  const pick = { type: 'pick', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:shield' } as const;
  expect(await journey.next(one, pick)).toBeNull();
  const reward = await fight(await claim(one));
  expect(reward.save.phase).toBe('reward');
  expect(reward.save.party.map(row => row.xp)).toEqual([60,60,60]);
  const taunt = { ...pick, heroId: 'fighter', candidateId: 'class-feat:fighter:taunt' } as const;
  const chosen = await read(await journey.next(reward, pick));
  expect(chosen.save.items).toEqual(reward.save.items);
  expect(await journey.next(chosen, pick)).toBeNull();
  const prepared = await claim(chosen);
  expect(prepared.save.encounterIndex).toBe(2);
  const deferred = await claim(reward);
  expect(await journey.next(deferred, pick)).toBe(prepared.text);
  const fighter = await read(await journey.next(prepared, taunt));
  const active = await read(await journey.next(fighter, { type: 'begin' }));
  expect(await journey.next(active, pick)).toBeNull();
  assert(active.battle);
  expect(scopedMageShieldProfile(active.battle.catalog)).toBe(MAGE_SHIELD);
  const mage = active.battle.state.units.find(unit => unit.defId === 'mage')!;
  expect(battleAbilityProgressionHints(active.battle.catalog, mage, [MAGE_SHIELD], MAGE_SHIELD)).toEqual({
    level: '', progression: ' · Choose earned feats at rewards or before the final encounter',
  });
  expect(scopedMageShieldProfile({ ...active.battle.catalog })).toBeNull();
  expect(active.battle.catalog.abilities).toHaveProperty('ability:shield');
  expect(active.battle?.catalog.abilities).toHaveProperty('ability:taunt');
  expect(active.battle?.catalog.abilities).not.toHaveProperty('ability:frost_snare');
  expect(active.battle?.catalog.abilities).not.toHaveProperty('ability:second_wind');
  const finish = await fight(fighter);
  expect(finish.ended).toBe(true);
  expect(finish.battle?.state.outcome).toBe('playerWin');
  expect(finish.battle?.state.units.filter(u => u.side === 'player').map(u => u.hp)).toEqual([24,17,7]);
  expect(finish.battle?.state.draughts).toEqual({ stock: 2, used: { fighter: 0, ranger: 0, mage: 0 } });
  expect(await journey.next(finish, { type: 'begin' })).toBeNull();
}, 15000);

it('restores an early defeat with no earned choices or second attempt', async () => {
  const finish = await fight(await read(journey.fresh('defeat-short', 90)), true);
  expect(finish.ended).toBe(true);
  expect(finish.battle?.state.outcome).toBe('playerLoss');
  expect(finish.battle?.state.units.filter(u => u.side === 'player').map(u => u.hp)).toEqual([0,0,0]);
  expect(finish.ledgers.every(row => row.xp === 0 && row.picks.length === 0)).toBe(true);
  expect(await journey.next(finish, { type: 'begin' })).toBeNull();
});
