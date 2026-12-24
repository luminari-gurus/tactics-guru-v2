import { assert, expect, it } from 'vitest';
import { openIssuedDungeonCombat } from '../../src/app/issuedDungeonCombat';
import { issuedDecision } from '../../src/domain/issuedDungeonEncounter';
import { rankedDungeonFeatPolicy, rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import { mageElite } from '../helpers/issuedMage';
import { replayIssuedFeatJournal } from '../../src/persistence/issuedFeatJournal';
import opening from '../fixtures/replays/ranked-dungeon-v2-vault.json';
import { setupSecondWind } from './rankedDungeonReplayFixture';

const candidateId = 'class-feat:mage:frost-snare';
const suite = setupSecondWind();

it('requires earned Mage XP and authorizes only the selected Tier 2 action', () => {
  const policy = rankedDungeonFeatPolicy(rankedDungeonFeatsL10);
  assert(policy);
  expect(policy.mage(55, candidateId)).toBeNull();
  expect(policy.mage(70, candidateId)?.pick).toEqual({ earnedTier: 2, candidateId });
  const snare = { type: 'useAbility', abilityId: 'ability:frost_snare' };
  expect(issuedDecision(snare, 'class-feat:fighter:second-wind')).toBe(false);
  expect(issuedDecision(snare, 'class-feat:ranger:mark-target')).toBe(false);
  for (const abilityId of ['ability:second_wind', 'ability:mark_target'])
    expect(issuedDecision({ type: 'useAbility', abilityId }, candidateId)).toBe(false);
});

it('earns Frost Snare, reloads and replays one Mage pick after enrollment closes', async () => {
  const { clock, resume, bytes, key, state } = suite.scenario();
  const { runId, playerId } = suite.fixture;
  expect(state.party.find(hero => hero.heroId === 'mage')?.xp).toBe(70);
  clock.mockReturnValue(1);
  const first = resume();
  expect(first.issuedMageOffer?.earnedTier).toBe(2);
  expect(await first.confirmIssuedFeat(runId, state.revision, candidateId)).toBe('saved');
  first.dispose();
  clock.mockReturnValue(3);
  const session = resume();
  expect(session.issuedFeatReview?.pick).toEqual({ candidateId, earnedTier: 2 });
  expect(session.issuedMageOffer).toBeNull();
  expect(session.snapshot.party.find(hero => hero.heroId === 'mage')?.learned).not.toContain('ability:frost_snare');
  const selected = new Map(bytes);
  const checkpoint = session.snapshot;
  expect(await session.confirmIssuedFeat(runId, session.snapshot.revision, candidateId)).toBe('stale');
  expect(bytes).toEqual(selected);
  expect(session.snapshot).toEqual(checkpoint);
  const [,, pickup,, path] = opening.inputs;
  const combat = openIssuedDungeonCombat(session, [...pickup.cells!, ...path.cells!]);
  assert(combat);
  let snared = false;
  for (const command of mageElite) {
    while (combat.active.side === 'enemy') assert(combat.act());
    assert(combat.act(command), JSON.stringify(command));
    if (command.type === 'useAbility' && command.abilityId === 'ability:frost_snare') {
      snared = true;
      expect(combat.state.units.find(u => u.id === 5)?.movementBlock).toEqual({ sourceId: 3, abilityId: command.abilityId });
    }
  }
  expect(snared).toBe(true);
  expect(combat.state.outcome).toBe('playerWin');
  expect(bytes).toEqual(selected);
  expect(await combat.finish()).toBe('saved');
  const journal = bytes.get(key)!;
  expect(replayIssuedFeatJournal(journal, playerId, 3)?.state).toEqual(session.snapshot);
  const reloaded = resume();
  expect(reloaded.issuedFeatReview).toEqual({ offer: null, pick: { candidateId, earnedTier: 2 } });
  expect(reloaded.snapshot).toEqual(session.snapshot);
  expect(bytes.get(key)).toBe(journal);
}, 60_000);
