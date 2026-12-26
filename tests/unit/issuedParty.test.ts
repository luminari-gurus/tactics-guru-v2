import { isDeepStrictEqual } from 'node:util';
import { assert, expect, it, vi } from 'vitest';
import { clearedDungeonSlots, currentFloor } from '../../src/domain/dungeon';
import { CLASS_FEAT_XP_THRESHOLDS, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { rankedDungeonFeatPolicy, rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import { openIssuedDungeonCombat } from '../../src/app/issuedDungeonCombat';
import { reviveMage } from '../../src/domain/issuedDungeonEncounter';
import { dungeonProgressStats } from '../../src/domain/runStats';
import type { Command } from '../../src/domain/types';
import { replayIssuedFeatJournal } from '../../src/persistence/issuedFeatJournal';
import opening from '../fixtures/replays/ranked-dungeon-v2-vault.json';
import { mageElite } from '../helpers/issuedMage';
import { rangerElite } from '../helpers/issuedRanger';
import { pick, setupSecondWind } from './rankedDungeonReplayFixture';

// Save validation rebuilds the same battle catalog for consecutive commands.
// Compare against a detached snapshot to avoid re-encoding the entire catalog
// on every command. Only an exact match can reuse the last real digest.
// Every state, journal and replay still goes through the normal checks.
vi.mock(import('../../src/domain/contentIdentity'), async importOriginal => {
  const identity = await importOriginal();
  let last: { snapshot: unknown; digest: string } | undefined;
  return {
    ...identity,
    hashJson(value: unknown) {
      if (!value || typeof value !== 'object' || !('maps' in value) || !('abilities' in value)) {
        return identity.hashJson(value);
      }
      if (last && isDeepStrictEqual(value, last.snapshot)) return last.digest;
      last = { snapshot: structuredClone(value), digest: identity.hashJson(value) };
      return last.digest;
    },
  };
});

const suite = setupSecondWind();
const ids = ['class-feat:mage:frost-snare', pick.candidateId, 'class-feat:ranger:mark-target'];

// Floor two. Close on the hermit first, then take the southern route to the boss.
const move = (unitId: number, x: number, y: number): Command => ({ type: 'move', unitId, to: { x, y } });
const end = (unitId: number): Command => ({ type: 'endTurn', unitId });
const attack = (unitId: number, abilityId: Extract<Command, { type: 'useAbility' }>['abilityId'], target: number): Command =>
  ({ type: 'useAbility', unitId, abilityId, target: { unitId: target } });
const missile = (target: number) => attack(3, 'ability:magic_missile', target);
const strike = (target: number) => attack(1, 'ability:guarded_strike', target);
const shot = (target: number) => attack(2, 'ability:high_shot', target);
const floorTwoElite = [
  move(3, 4, 7), missile(4), end(3), move(1, 5, 5), strike(4), end(1), move(2, 6, 5), shot(4), end(2),
  missile(4), end(3), strike(4), end(1), shot(4), end(2),
  missile(5), end(3), move(1, 7, 4), strike(5), end(1), attack(2, 'ability:basic_attack', 5), end(2), missile(5),
];
const melee = attack(2, 'ability:basic_attack', 4);
const floorTwoBoss = [
  shot(5), end(2), move(3, 7, 8), missile(5), end(3), strike(4), end(1),
  shot(4), end(2), missile(4), end(3), move(1, 6, 7), strike(4), end(1),
  melee, end(2), missile(4), end(3), strike(4), end(1),
  melee, end(2), missile(4), end(3), strike(4), end(1), melee,
];

it('replays earned party feats and Mage revivals through three floor bosses', async () => {
  const { resume, bytes, key, state } = suite.scenario();
  const { runId, playerId } = suite.fixture;
  expect(state.party.map(hero => hero.xp)).toEqual([70, 70, 70]);
  // Saving reattaches the committed journal and runs canonical replay. Reuse
  // that result only for the next identical Continue in this scenario.
  const observe = vi.fn(replayIssuedFeatJournal);
  function reload() {
    const savedArgs = observe.mock.lastCall;
    const saved = observe.mock.results.at(-1);
    assert(savedArgs && saved?.type === 'return' && saved.value);
    expect(savedArgs).toEqual([bytes.get(key), playerId, 3]);
    observe.mockClear();
    observe.mockImplementationOnce((text, owner, now) =>
      text === savedArgs[0] && owner === savedArgs[1] && now === savedArgs[2]
        ? saved.value : replayIssuedFeatJournal(text, owner, now));
    const session = resume(observe);
    expect(observe.mock.lastCall).toEqual([bytes.get(key), playerId, 3]);
    const result = observe.mock.results.at(-1);
    assert(result?.type === 'return' && result.value);
    expect(result.value).toBe(saved.value);
    observe.mockClear();
    return { session, replay: result.value };
  }
  let session = resume(observe);
  for (const [index, id] of ids.entries()) {
    const offers = [session.issuedMageOffer, session.issuedFighterOffer, session.issuedRangerOffer];
    expect(offers[index]?.options.some(option => option.id === id)).toBe(true);
    expect(await session.confirmIssuedFeat(runId, session.snapshot.revision, id)).toBe('saved');
    session.dispose();
    session = reload().session;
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

  const [,, pickup,, path, elite, loot, normalPath, normal, kit,, bossPath, boss, reward,,, stairs, secondPath] = opening.inputs;
  // Keep Second Wind, then snare and mark the turtle. Mage survives to cast a second missile.
  const partyElite = [
    ...(elite.decisions as Command[]).slice(0, 21), ...mageElite.slice(20, 24), rangerElite[23],
    ...mageElite.slice(25, 34), mageElite[28],
  ];
  const encounters = [
    { cells: [...pickup.cells!, ...path.cells!], decisions: partyElite, wins: 2, xp: [125, 125, 125] },
    { cells: [...loot.cells!, ...normalPath.cells!], decisions: normal.decisions as Command[], wins: 3, xp: [155, 155, 125] },
    { cells: [...kit.cells!, reviveMage, ...bossPath.cells!], decisions: boss.decisions as Command[], wins: 4, xp: [245, 245, 125] },
    { cells: [...reward.cells!, reviveMage, ...stairs.cells!, ...secondPath.cells!],
      decisions: floorTwoElite, wins: 5, xp: [300, 300, 180] },
    { cells: [127, 151, 150, 149, 173, 197, 221, 245, 269, 293, 317, 341, 365, 389, 413, 437, 461, 485, 509, 510, 511, 512],
      decisions: floorTwoBoss, wins: 6, xp: [390, 390, 270] },
  ];
  const policy = rankedDungeonFeatPolicy(rankedDungeonFeatsL10);
  assert(policy);
  for (const { cells, decisions, wins, xp } of encounters) {
    const before = new Map(bytes);
    if (wins === 4 || wins === 5) {
      expect(openIssuedDungeonCombat(session, cells.filter(step => step !== reviveMage))).toBeNull();
    }
    const combat = openIssuedDungeonCombat(session, cells);
    assert(combat);
    if (wins === 4) expect(combat.state.units.some(unit => unit.defId === 'maw_of_the_fen')).toBe(true);
    if (wins === 6) expect(combat.state.units.some(unit => unit.defId === 'hollow_matriarch_boss')).toBe(true);
    if (wins === 4 || wins === 5) expect(combat.state.units.find(u => u.defId === 'mage')?.hp).toBe(5);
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
    if (wins === 2) {
      expect(used).toEqual(['ability:second_wind', 'ability:frost_snare', 'ability:mark_target']);
      const events = combat.events;
      const consumed = events.findIndex(event => event.type === 'markConsumed');
      expect(events.filter(event => event.type === 'markConsumed')).toEqual([{ type: 'markConsumed', unitId: 5, sourceId: 2 }]);
      expect(events[consumed - 1]).toMatchObject({
        type: 'attackRolled', unitId: 1, targetId: 5, natural: 18, bonus: 4, total: 22,
        bonusBreakdown: { baseAccuracy: 4, modifiers: [{ kind: 'guardedStrike', amount: -2 }, { kind: 'mark', amount: 2 }] },
      });
    }
    expect(bytes).toEqual(before);
    expect(combat.state.outcome).toBe('playerWin');
    expect(await combat.finish()).toBe('saved');
    const saved = session.snapshot;
    expect(dungeonProgressStats(saved).battlesWon).toBe(wins);
    expect(saved.party.map(hero => hero.xp)).toEqual(xp);
    if (wins === 2) expect(saved.floors[0].loot?.at(-1)).toMatchObject({ cell: 267, remaining: 1 });
    expect(saved.depth).toBe(wins >= 5 ? 2 : 1);
    if (wins === 4) expect(saved.party.map(hero => hero.level)).toEqual([3, 3, 2]);
    if (wins === 5) expect(saved.party.map(hero => hero.level)).toEqual([3, 3, 3]);
    if (wins === 6) expect(saved.party.map(hero => hero.level)).toEqual([4, 4, 3]);
    if (wins === 3 || wins === 4) expect(saved.party.find(hero => hero.heroId === 'mage')?.hp).toBe(0);
    session.dispose();
    const { session: resumed, replay } = reload();
    session = resumed;
    expect(session.snapshot).toEqual(saved);
    expect(session.issuedCandidates).toEqual(ids);
    assert(replay);
    expect(replay.state).toEqual(saved);
    expect(replay.candidateIds).toEqual(ids);
    expect(session.issuedMageOffer).toBeNull();
    if (wins === 5) expect(replay.appendChoice(3, 'class-feat:fighter:power-attack')).toBeNull();
    if (wins < 6) {
      expect(session.issuedFighterOffer).toBeNull();
      expect(session.issuedRangerOffer).toBeNull();
    }
    for (const { heroId, xp } of replay.state.party) {
      const candidateId = replay.candidateIds.find(id => id.startsWith(`class-feat:${heroId}:`));
      const view = policy.offers({ ...freshClassFeatLedger(heroId), xp, picks: [{ earnedTier: 2, candidateId }] });
      if (wins === 6 && heroId !== 'mage') expect(view).toMatchObject({ pending: 1, offer: { earnedTier: 4 } });
      else expect(view).toEqual({ pending: 0, offer: null });
    }
  }
  expect(openIssuedDungeonCombat(session, [512, 513, 514])).toBeNull();

  const seventhPath = [512, 513, 489];
  expect(openIssuedDungeonCombat(session, seventhPath)).toBeNull();
  const sixth = session.snapshot;
  const fourthTier = [
    { heroId: 'fighter', candidateId: 'class-feat:fighter:power-attack' },
    { heroId: 'ranger', candidateId: 'class-feat:ranger:rapid-shot' },
  ] as const;
  expect(session.issuedRangerOffer?.earnedTier).toBe(4);
  let replay: ReturnType<typeof replayIssuedFeatJournal> = null;
  for (const [index, { heroId, candidateId }] of fourthTier.entries()) {
    const offer = heroId === 'fighter' ? session.issuedFighterOffer : session.issuedRangerOffer;
    expect(offer?.earnedTier).toBe(4);
    expect(offer?.options).toContainEqual(expect.objectContaining({ id: candidateId, tier: 4 }));
    const revision = session.snapshot.revision;
    const before = new Map(bytes);
    expect(await session.confirmIssuedFeat(runId, revision, 'class-feat:mage:scorching-ray')).toBe('refused');
    expect(bytes).toEqual(before);
    expect(await session.confirmIssuedFeat(runId, revision, candidateId)).toBe('saved');
    session.dispose();
    ({ session, replay } = reload());
    const expected = [...ids, ...fourthTier.slice(0, index + 1).map(pick => pick.candidateId)];
    expect(session.snapshot).toEqual({ ...sixth, revision: sixth.revision + index + 1 });
    expect(session.issuedCandidates).toEqual(expected);
    expect(session.issuedFeatReview?.pick).toEqual({ earnedTier: 4, candidateId });
    expect(session.issuedFighterOffer).toBeNull();
    expect(session.issuedMageOffer).toBeNull();
    const paired = new Map(bytes);
    if (index === 0) {
      expect(openIssuedDungeonCombat(session, seventhPath)).toBeNull();
      expect(await session.confirmIssuedFeat(runId, revision + 1, 'class-feat:fighter:total-defense')).toBe('refused');
    }
    expect(await session.confirmIssuedFeat(runId, revision + 1, candidateId)).toBe('stale');
    expect(bytes).toEqual(paired);
  }
  expect(session.issuedRangerOffer).toBeNull();
  const journal = bytes.get(key)!;
  expect(JSON.parse(journal).chunks.slice(-2).map((chunk: { inputs: unknown[] }) => chunk.inputs))
    .toEqual(fourthTier.map(choice => [{ type: 'feat', earnedTier: 4, ...choice }]));
  assert(replay);
  expect(replay.state).toEqual(session.snapshot);
  expect(replay.candidateIds).toEqual(session.issuedCandidates);
  expect(replay.appendChoice(3, 'class-feat:fighter:total-defense')).toBeNull();
  expect(replay.appendChoice(3, 'class-feat:mage:scorching-ray')).toBeNull();
  expect(openIssuedDungeonCombat(session, [512, 513, 514])).toBeNull();

  const before = new Map(bytes);
  const seventh = openIssuedDungeonCombat(session, seventhPath);
  assert(seventh);
  const power = (target: number) => attack(1, 'ability:power_attack', target);
  const rapid = (target: number) => attack(2, 'ability:rapid_shot', target);
  const commands = [
    end(3), move(1, 4, 6), power(4), end(1), rapid(4), end(2),
    missile(5), end(3), move(1, 5, 8), power(5), end(1), rapid(6), end(2), missile(6),
  ];
  for (const command of commands) {
    while (seventh.active.side === 'enemy') assert(seventh.act());
    assert(seventh.act(command), JSON.stringify(command));
  }
  expect(seventh.state.outcome).toBe('playerWin');
  const rolls = seventh.events.filter(event => event.type === 'attackRolled' && event.unitId <= 2);
  const powerPenalty = { baseAccuracy: 4, modifiers: [{ kind: 'powerAttack', amount: -2 }] };
  const rapidPenalty = { baseAccuracy: 5, modifiers: [{ kind: 'rapidShot', amount: -2 }] };
  // First arrow kills the slinger. The next volley rolls both arrows.
  expect(rolls).toMatchObject([
    { unitId: 1, targetId: 4, natural: 13, bonusBreakdown: powerPenalty },
    { unitId: 2, targetId: 4, natural: 16, bonusBreakdown: rapidPenalty },
    { unitId: 1, targetId: 5, natural: 12, bonusBreakdown: powerPenalty },
    { unitId: 2, targetId: 6, natural: 4, result: 'miss', bonusBreakdown: rapidPenalty },
    { unitId: 2, targetId: 6, natural: 20, result: 'critical', bonusBreakdown: rapidPenalty },
  ]);
  expect(seventh.events.find(event => event.type === 'damaged')).toEqual({ type: 'damaged', unitId: 4, damage: 7, hp: 3 });
  expect(bytes).toEqual(before);
  expect(await seventh.finish()).toBe('saved');
  const saved = session.snapshot;
  expect(dungeonProgressStats(saved).battlesWon).toBe(7);
  expect(saved.party.map(hero => hero.xp)).toEqual([420, 420, 300]);
  const paired = new Map(bytes);
  const recorded = JSON.parse(bytes.get(key)!);
  const priorChunks = JSON.parse(journal).chunks.length;
  expect(recorded.chunks.slice(priorChunks).flatMap((chunk: { inputs: unknown[] }) => chunk.inputs)).toEqual([
    ...seventhPath.map(destination => ({ type: 'walk', destination })),
    ...commands.map(decision => ({ type: 'combat', decision })),
  ]);
  // A different legal pick leaves the dungeon digest unchanged but cannot authorize Power Attack.
  recorded.chunks[priorChunks - 2].inputs[0].candidateId = 'class-feat:fighter:total-defense';
  expect(replayIssuedFeatJournal(JSON.stringify(recorded), playerId, 3)).toBeNull();
  expect(await seventh.finish()).toBe('refused');
  session.dispose();
  ({ session, replay } = reload());
  const allPicks = [...ids, ...fourthTier.map(choice => choice.candidateId)];
  expect(session.snapshot).toEqual(saved);
  expect(session.issuedCandidates).toEqual(allPicks);
  expect(replay.state).toEqual(saved);
  expect(replay.candidateIds).toEqual(allPicks);
  expect(session.issuedMageOffer).toBeNull();
  expect(session.issuedFighterOffer).toBeNull();
  expect(session.issuedRangerOffer).toBeNull();
  expect(bytes).toEqual(paired);

  // Descend from floor two and intercept the roaming elite. The shardling
  // leaves the Mage at 1 HP. Retreat until the sapper falls, then snare the laborer.
  const elitePath = [514, 515, 516, 517, 541, 97, 125, 153, 152, 151, 150, 149, 148, 147, 146, 145, 173];
  const eighth = openIssuedDungeonCombat(session, elitePath);
  assert(eighth);
  const snare = attack(3, 'ability:frost_snare', 6);
  const eliteCommands = [
    rapid(4), end(2), missile(4), move(3, 2, 11), end(3), move(1, 5, 7), end(1),
    rapid(5), end(2), end(3), power(6), end(1),
    rapid(5), end(2), move(3, 4, 9), snare, end(3), move(1, 6, 7), power(6), end(1),
    move(2, 8, 10), shot(6), end(2), snare, end(3), power(6), end(1), rapid(6), end(2), missile(6),
  ];
  for (const command of eliteCommands) {
    while (eighth.active.side === 'enemy') assert(eighth.act());
    assert(eighth.act(command), JSON.stringify(command));
    if (command === snare) expect(eighth.state.units.find(u => u.id === 6)?.movementBlock)
      .toEqual({ sourceId: 3, abilityId: 'ability:frost_snare' });
  }
  expect(eighth.state.outcome).toBe('playerWin');
  expect(eighth.state.units.find(u => u.defId === 'mage')?.hp).toBe(1);
  expect(bytes).toEqual(paired);
  expect(await eighth.finish()).toBe('saved');
  const cleared = session.snapshot;
  expect(cleared.depth).toBe(3);
  const floor = currentFloor(cleared);
  expect(clearedDungeonSlots(floor)).toEqual([1]);
  expect(floor.descriptor.encounters[1].selection.kind).toBe('elite');
  expect(dungeonProgressStats(cleared).battlesWon).toBe(8);
  expect(cleared.party.map(hero => hero.xp)).toEqual([475, 475, 355]);
  expect(cleared.party.map(hero => hero.level)).toEqual([4, 4, 3]);
  const committed = new Map(bytes);
  const chunks = JSON.parse(bytes.get(key)!).chunks;
  expect(chunks.slice(recorded.chunks.length).flatMap((chunk: { inputs: unknown[] }) => chunk.inputs)).toEqual([
    ...elitePath.map(destination => ({ type: 'walk', destination })),
    ...eliteCommands.map(decision => ({ type: 'combat', decision })),
  ]);
  expect(await eighth.finish()).toBe('refused');
  session.dispose();
  ({ session, replay } = reload());
  expect(session.snapshot).toEqual(cleared);
  expect(replay.state).toEqual(cleared);
  expect(session.issuedCandidates).toEqual(allPicks);
  expect(replay.candidateIds).toEqual(allPicks);
  const mage = replay.state.party.find(hero => hero.heroId === 'mage');
  assert(mage && mage.hp > 0);
  expect(CLASS_FEAT_XP_THRESHOLDS[3] - mage.xp).toBe(5);
  expect(policy.offers({ ...freshClassFeatLedger('mage'), xp: mage.xp,
    picks: [{ earnedTier: 2, candidateId: replay.candidateIds[0] }] })).toEqual({ pending: 0, offer: null });
  expect(session.issuedMageOffer).toBeNull();
  expect(replay.appendChoice(3, 'class-feat:mage:scorching-ray')).toBeNull();
  expect(bytes).toEqual(committed);

  // Reach the roaming patrol. Finish the blast adept before it can hit the 1 HP Mage.
  const patrolPath = [173, 201, 229, 257, 285, 313, 341, 369, 397, 425, 453, 452, 480, 508, 536, 564, 592];
  const ninth = openIssuedDungeonCombat(session, patrolPath);
  assert(ninth);
  const patrolCommands = [
    move(3, 4, 9), missile(4), end(3), move(1, 5, 5), power(4), end(1), move(2, 8, 9), shot(5), end(2),
    missile(5), end(3), power(6), end(1), end(2), move(3, 4, 7), missile(6), end(3), power(6),
  ];
  for (const command of patrolCommands) {
    while (ninth.active.side === 'enemy') assert(ninth.act());
    assert(ninth.act(command), JSON.stringify(command));
  }
  expect(ninth.state.outcome).toBe('playerWin');
  expect(ninth.state.units.find(u => u.defId === 'mage')?.hp).toBe(1);
  expect(bytes).toEqual(committed);
  expect(await ninth.finish()).toBe('saved');
  const won = session.snapshot;
  expect(won.depth).toBe(3);
  expect(clearedDungeonSlots(currentFloor(won))).toEqual([0, 1]);
  expect(won.party.map(hero => hero.xp)).toEqual([505, 505, 385]);
  expect(won.party.map(hero => hero.level)).toEqual([4, 4, 4]);
  expect(JSON.parse(bytes.get(key)!).chunks.slice(chunks.length).flatMap((chunk: { inputs: unknown[] }) => chunk.inputs)).toEqual([
    ...patrolPath.map(destination => ({ type: 'walk', destination })),
    ...patrolCommands.map(decision => ({ type: 'combat', decision })),
  ]);
  expect(dungeonProgressStats(won).battlesWon).toBe(9);
  const settled = new Map(bytes);
  expect(await ninth.finish()).toBe('refused');
  session.dispose();
  ({ session, replay } = reload());
  expect(session.snapshot).toEqual(won);
  expect(replay.state).toEqual(won);
  expect(replay.candidateIds).toEqual(allPicks);
  expect(bytes).toEqual(settled);

  const choice = { heroId: 'mage', earnedTier: 4, candidateId: 'class-feat:mage:scorching-ray' } as const;
  const promoted = replay.state.party.find(hero => hero.heroId === 'mage');
  assert(promoted && promoted.xp >= CLASS_FEAT_XP_THRESHOLDS[3]);
  const ledger = { ...freshClassFeatLedger('mage'), xp: promoted.xp,
    picks: [{ earnedTier: 2, candidateId: ids[0] }] };
  expect(policy.choose(ledger, choice).ok).toBe(true);
  expect(session.issuedMageOffer).toEqual(policy.offers(ledger)?.offer);
  expect(session.issuedMageOffer?.earnedTier).toBe(4);
  expect(session.issuedMageOffer?.options.map(option => option.id)).toEqual([
    'class-feat:mage:shield', choice.candidateId, 'class-feat:mage:false-life',
  ]);
  expect(session.issuedFighterOffer).toBeNull();
  expect(session.issuedRangerOffer).toBeNull();
  expect(await session.confirmIssuedFeat(runId, won.revision, choice.candidateId)).toBe('saved');
  session.dispose();
  ({ session, replay } = reload());
  expect(session.snapshot).toEqual({ ...won, revision: won.revision + 1 });
  expect(replay.state).toEqual(session.snapshot);
  expect(session.issuedCandidates).toEqual([...allPicks, choice.candidateId]);
  expect(replay.candidateIds).toEqual(session.issuedCandidates);
  expect(JSON.parse(bytes.get(key)!).chunks.at(-1).inputs).toEqual([{ type: 'feat', ...choice }]);
  expect(session.issuedMageOffer).toBeNull();
  expect(replay.appendChoice(3, 'class-feat:mage:false-life')).toBeNull();
  const final = new Map(bytes);
  expect(await session.confirmIssuedFeat(runId, session.snapshot.revision, choice.candidateId)).toBe('stale');
  expect(bytes).toEqual(final);

  // Intercept the roaming floor-three boss. Step into range of the Glass Squire.
  const bossRoute = [565, 566, 567, 595, 623, 624, 625, 626, 627, 628, 629, 630, 631, 632, 633, 661, 662, 663];
  const tenth = openIssuedDungeonCombat(session, bossRoute);
  assert(tenth);
  const ray = attack(3, 'ability:scorching_ray', 5);
  const bossCommands = [
    move(3, 7, 9), ray, end(3), power(4), end(1), rapid(4), end(2),
    missile(5), end(3), move(1, 5, 8), power(4), end(1), attack(2, 'ability:basic_attack', 4), end(2),
    missile(4), end(3), move(1, 6, 8), power(4), end(1), rapid(4), end(2), missile(4),
  ];
  for (const command of bossCommands) {
    while (tenth.active.side === 'enemy') assert(tenth.act());
    assert(tenth.act(command), JSON.stringify(command));
    if (command === ray) {
      expect(tenth.active.scorchingRayUsed).toBe(true);
      expect(tenth.state.units.find(unit => unit.id === 5)).toMatchObject({ defId: 'glass_squire', hp: 1 });
    }
  }
  expect(tenth.state.outcome).toBe('playerWin');
  expect(bytes).toEqual(final);
  expect(await tenth.finish()).toBe('saved');
  const bossWin = session.snapshot;
  expect(bossWin).toMatchObject({ depth: 3, phase: 'ready' });
  expect(bossWin.party).toEqual(won.party.map((hero, index) => ({
    ...hero, xp: hero.xp + 90, hp: [22, 3, 11][index],
  })));
  expect([...bytes.keys()]).toEqual([...final.keys()]);
  expect(dungeonProgressStats(bossWin).battlesWon).toBe(10);
  expect(clearedDungeonSlots(currentFloor(bossWin))).toEqual([0, 1, 2]);
  const bossJournal = bytes.get(key)!;
  expect(JSON.parse(bossJournal).chunks.at(-1).inputs).toEqual([
    ...bossRoute.map(destination => ({ type: 'walk', destination })),
    ...bossCommands.map(decision => ({ type: 'combat', decision })),
  ]);
  expect(JSON.parse(bossJournal).chunks.slice(0, -1)).toEqual(JSON.parse(final.get(key)!).chunks);
  const savedBoss = new Map(bytes);
  expect(await tenth.finish()).toBe('refused');
  session.dispose();
  // Observe Continue's fresh canonical replay without reusing the save result.
  const verify = vi.fn(replayIssuedFeatJournal);
  const continued = resume(verify);
  expect(verify).toHaveBeenCalledExactlyOnceWith(bossJournal, playerId, 3);
  const fresh = verify.mock.results[0].value;
  expect(fresh?.state).toEqual(bossWin);
  expect(fresh?.candidateIds).toEqual([...allPicks, choice.candidateId]);
  expect(continued.snapshot).toEqual(bossWin);
  expect(continued.issuedCandidates).toEqual(fresh?.candidateIds);
  expect(continued.issuedMageOffer).toBeNull();
  expect(bytes).toEqual(savedBoss);
  continued.dispose();
}, 60_000);
