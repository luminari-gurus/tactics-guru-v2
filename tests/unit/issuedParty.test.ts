import { assert, expect, it } from 'vitest';
import { openIssuedDungeonCombat } from '../../src/app/issuedDungeonCombat';
import { dungeonProgressStats } from '../../src/domain/runStats';
import type { Command } from '../../src/domain/types';
import { replayIssuedFeatJournal } from '../../src/persistence/issuedFeatJournal';
import opening from '../fixtures/replays/ranked-dungeon-v2-vault.json';
import { mageElite } from '../helpers/issuedMage';
import { rangerElite } from '../helpers/issuedRanger';
import { pick, setupSecondWind } from './rankedDungeonReplayFixture';

const suite = setupSecondWind();
const ids = ['class-feat:mage:frost-snare', pick.candidateId, 'class-feat:ranger:mark-target'];

it('earns and saves three distinct party feats and replays consecutive wins', async () => {
  const { resume, bytes, key, state } = suite.scenario();
  const { runId, playerId } = suite.fixture;
  expect(state.party.map(hero => hero.xp)).toEqual([70, 70, 70]);
  let session = resume();
  for (const [index, id] of ids.entries()) {
    const offers = [session.issuedMageOffer, session.issuedFighterOffer, session.issuedRangerOffer];
    expect(offers[index]?.options.some(option => option.id === id)).toBe(true);
    expect(await session.confirmIssuedFeat(runId, session.snapshot.revision, id)).toBe('saved');
    session.dispose();
    session = resume();
    expect(session.issuedCandidates).toEqual(ids.slice(0, index + 1));
    const paired = new Map(bytes);
    expect(await session.confirmIssuedFeat(runId, session.snapshot.revision, id)).toBe('stale');
    expect(bytes).toEqual(paired);
  }
  const selected: { chunks: { inputs: { candidateId: string }[] }[] } = JSON.parse(bytes.get(key)!);
  const picks = selected.chunks.slice(-3).map(chunk => chunk.inputs[0]);
  expect(picks.map(choice => choice.candidateId)).toEqual(ids);
  // Keep the same revision, cursor and dungeon digest. Only the duplicate hero is invalid.
  selected.chunks.at(-1)!.inputs[0] = picks[0];
  expect(replayIssuedFeatJournal(JSON.stringify(selected), playerId, 3)).toBeNull();

  const [,, pickup,, path, elite, loot, normalPath, normal] = opening.inputs;
  // Keep Second Wind, then snare and mark the turtle. Mage survives to cast a second missile.
  const partyElite = [
    ...(elite.decisions as Command[]).slice(0, 21), ...mageElite.slice(20, 24), rangerElite[23],
    ...mageElite.slice(25, 34), mageElite[28],
  ];
  const encounters = [
    { cells: [...pickup.cells!, ...path.cells!], decisions: partyElite, wins: 2, xp: [125, 125, 125] },
    { cells: [...loot.cells!, ...normalPath.cells!], decisions: normal.decisions as Command[], wins: 3, xp: [155, 155, 125] },
  ];
  for (const { cells, decisions, wins, xp } of encounters) {
    const before = new Map(bytes);
    const combat = openIssuedDungeonCombat(session, cells);
    assert(combat);
    const used: string[] = [];
    for (const command of decisions) {
      while (combat.active.side === 'enemy') assert(combat.act());
      const hp = combat.active.hp;
      assert(combat.act(command), JSON.stringify(command));
      if (command.type !== 'useAbility') continue;
      const target = combat.state.units.find(unit => unit.id === 5);
      if (command.abilityId === 'ability:second_wind') {
        expect(combat.active.hp).toBeGreaterThan(hp);
      } else if (command.abilityId === 'ability:frost_snare') {
        expect(target?.movementBlock).toEqual({ sourceId: 3, abilityId: command.abilityId });
      } else if (command.abilityId === 'ability:mark_target') {
        expect(target?.markedBy).toBe(2);
      } else continue;
      used.push(command.abilityId);
    }
    if (wins === 2) expect(used).toEqual(['ability:second_wind', 'ability:frost_snare', 'ability:mark_target']);
    expect(bytes).toEqual(before);
    expect(combat.state.outcome).toBe('playerWin');
    expect(await combat.finish()).toBe('saved');
    const saved = session.snapshot;
    expect(dungeonProgressStats(saved).battlesWon).toBe(wins);
    expect(saved.party.map(hero => hero.xp)).toEqual(xp);
    if (wins === 2) expect(saved.floors[0].loot?.at(-1)).toMatchObject({ cell: 267, remaining: 1 });
    else expect(saved.party.find(hero => hero.heroId === 'mage')?.hp).toBe(0);
    session.dispose();
    session = resume();
    expect(session.snapshot).toEqual(saved);
    expect(session.issuedCandidates).toEqual(ids);
    expect(replayIssuedFeatJournal(bytes.get(key)!, playerId, 3)?.state).toEqual(saved);
  }
}, 60_000);
