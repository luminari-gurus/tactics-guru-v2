import { assert, expect, it } from 'vitest';
import { openIssuedDungeonCombat } from '../../src/app/issuedDungeonCombat';
import { rangerElite } from '../helpers/issuedRanger';
import { replayIssuedFeatJournal } from '../../src/persistence/issuedFeatJournal';
import opening from '../fixtures/replays/ranked-dungeon-v2-vault.json';
import { setupSecondWind } from './rankedDungeonReplayFixture';

const suite = setupSecondWind();
it('earns Mark Target, reloads and replays one Ranger pick after enrollment closes', async () => {
  const { resume, bytes, key, state } = suite.scenario();
  const { runId, playerId } = suite.fixture;
  const candidateId = 'class-feat:ranger:mark-target';
  expect(state.party.find(hero => hero.heroId === 'ranger')?.xp).toBe(70);
  const first = resume();
  expect(first.issuedRangerOffer?.earnedTier).toBe(2);
  expect(await first.confirmIssuedFeat(runId, state.revision, candidateId)).toBe('saved');
  first.dispose();
  const session = resume();
  expect(session.issuedFeatReview?.pick).toEqual({ candidateId, earnedTier: 2 });
  expect(session.issuedRangerOffer).toBeNull();
  const selected = bytes.get(key);
  expect(await session.confirmIssuedFeat(runId, session.snapshot.revision, candidateId)).toBe('stale');
  expect(bytes.get(key)).toBe(selected);
  const [,, pickup,, path] = opening.inputs;
  const combat = openIssuedDungeonCombat(session, [...pickup.cells!, ...path.cells!]);
  assert(combat);
  for (const command of rangerElite) {
    while (combat.active.side === 'enemy') assert(combat.act());
    assert(combat.act(command));
    if (command.type === 'useAbility' && command.abilityId === 'ability:mark_target')
      expect(combat.state.units.find(u => u.id === 5)?.markedBy).toBe(2);
  }
  expect(combat.state.outcome).toBe('playerWin');
  expect(await combat.finish()).toBe('saved');
  const journal = bytes.get(key)!;
  expect(replayIssuedFeatJournal(journal, playerId, 3)?.state).toEqual(session.snapshot);
  const reloaded = resume();
  expect(reloaded.issuedFeatReview).toEqual({ offer: null, pick: { candidateId, earnedTier: 2 } });
  expect(reloaded.snapshot).toEqual(session.snapshot);
  expect(bytes.get(key)).toBe(journal);
}, 60_000);
