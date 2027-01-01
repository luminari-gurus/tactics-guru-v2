import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeProductionWorld, encodeProductionWorld, productionBattle, stepProductionWorld } from '../../src/domain/rankedProductionSave';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { productionRoster, projectProductionEncounter } from '../../src/domain/rankedProductionEncounter';
import { pointBlankShotBonus } from '../../src/domain/pointBlankShot';
import { dungeonBattle, freshRankedDungeon } from '../../src/domain/dungeon';

import { advanceProductionCheckpoint, openProductionCheckpoint, playProductionCombat, decodeProductionFeatReplay, reduceProductionFeats, replayProductionFeats } from '../../src/domain/rankedProductionFeatReplay';
import vault from '../fixtures/replays/ranked-dungeon-v2-vault.json';
import skip from '../fixtures/replays/ranked-dungeon-v2-skip.json';
import { assert, beforeAll, describe, expect, it, vi } from 'vitest';
import { CLASS_FEAT_CANDIDATE_VERSION, CLASS_FEAT_TIERS, classFeatCandidates } from '../../src/content/classFeatCandidates';
import { HERO_IDS } from '../../src/content/constants';
import { progressHero } from '../../src/domain/progression';
import { dungeonContent, dungeonIdentity } from '../../src/content/dungeon';
import { HERO_PROGRESSION } from '../../src/content/progression';
import { CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID } from '../../src/domain/classFeatL10PlaytestProjection';
import { L10_OFFER_CEILING, qualifiedL10Ids, qualifiedL10Offers } from '../../src/domain/classFeatL10Qualification';
import { CLASS_FEAT_MAX_XP, CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS,
  freshClassFeatLedger, type ClassFeatLedger } from '../../src/domain/classFeatProgression';
import { RNG_VERSION, RULES_VERSION } from '../../src/domain/constants';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { isRankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { rankedDungeonFeatPolicy, rankedDungeonFeatsL10 } from '../../src/domain/rankedDungeonFeatPolicy';
import { rankedDungeonProductionFeats as pins, readRankedDungeonProductionFeats as read,
  type RankedFeatDecision, type RankedProductionFeatReplay } from '../../src/domain/rankedDungeonProductionFeats';
import { advanceReplayCombat, type RankedDungeonReplayProgress, prepareRankedDungeonReplay, rankedDungeonReplayLimits } from '../../src/domain/rankedDungeonReplay';
import { rankedDungeonRuleset, rankedDungeonV1, rankedDungeonV2, rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions';

const progression = hashJson({
  version: CLASS_FEAT_PROGRESSION_VERSION, thresholds: CLASS_FEAT_XP_THRESHOLDS, maxXp: CLASS_FEAT_MAX_XP,
  awards: HERO_PROGRESSION.awards, hpPerLevel: HERO_PROGRESSION.hpPerLevel, heroes: HERO_IDS,
  candidates: CLASS_FEAT_CANDIDATE_VERSION, ceiling: L10_OFFER_CEILING,
  tiers: CLASS_FEAT_TIERS.filter(tier => tier <= L10_OFFER_CEILING),
  options: classFeatCandidates.filter(candidate => qualifiedL10Ids.some(id => id === candidate.id))
    .map(({ id, heroId, tier }) => ({ id, heroId, tier })),
});

it('pins the dormant v3 successor to published v2 plus the qualified recipes and full XP curve independently of the private issuer', () => {
  expect(pins).toEqual({
    ...rankedDungeonV2, id: 'ranked-dungeon-production-feats-l10-v3', replayVersion: 3,
    rulesVersion: RULES_VERSION, rngVersion: RNG_VERSION,
    contentVersion: hashJson({ dungeonIdentity, progression: HERO_PROGRESSION }),
    mechanicsVersion: CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID, progressionVersion: progression,
    offerThrough: L10_OFFER_CEILING,
  });
  expect(qualifiedL10Ids).toHaveLength(30);
  expect(Object.isFrozen(pins)).toBe(true);
  expect(read(JSON.parse(JSON.stringify(pins)))).toBe(pins);
  for (const key of Object.keys(pins)) expect(read({ ...pins, [key]: 'changed' })).toBeNull();
  expect(read({ ...pins, gathering: rankedDungeonV3.gathering })).toBeNull();
  expect(rankedDungeonFeatPolicy(pins)).toBeNull();
});

it.each(HERO_IDS)('derives five ordered %s decisions even when all choices are deferred', heroId => {
  let party: readonly ClassFeatLedger[] = HERO_IDS.map(freshClassFeatLedger);
  for (let i = 0; i < 47; i++) {
    const next = reduceProductionFeats(party, { type: 'victory', kind: 'boss', survivors: [heroId] });
    assert(next);
    party = next;
  }
  const current = () => party.find(hero => hero.heroId === heroId)!;
  expect(current().xp).toBe(CLASS_FEAT_MAX_XP);
  expect(qualifiedL10Offers(current()).pending).toBe(5);
  expect(party.filter(hero => hero.heroId !== heroId).every(hero => hero.xp === 0)).toBe(true);
  for (const earnedTier of [2, 4, 6, 8, 10] as const) {
    const { offer } = qualifiedL10Offers(current());
    assert(offer);
    expect(offer.earnedTier).toBe(earnedTier);
    const pair = offer.options.filter(option => option.tier === earnedTier);
    expect(pair).toHaveLength(2);
    // Spend the second entitlement on the unselected opening option.
    const selected = earnedTier === 4 ? offer.options.find(option => option.tier === 2) : pair[1];
    const candidateId = qualifiedL10Ids.find(id => id === selected?.id);
    assert(candidateId);
    const decision: RankedFeatDecision = { type: 'feat', heroId, earnedTier, candidateId };
    const next = reduceProductionFeats(party, decision);
    assert(next);
    party = next;
    expect(reduceProductionFeats(party, decision)).toBeNull();
  }
  expect(qualifiedL10Offers(current())).toEqual({ pending: 0, offer: null });
});

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const replay: RankedProductionFeatReplay = {
  runId, seed: 1, rulesetId: pins.id, encounterPolicy: pins.encounterPolicy, version: pins.replayVersion,
  versions: { rules: pins.rulesVersion, rng: pins.rngVersion, content: pins.contentVersion,
    mechanics: pins.mechanicsVersion, progression: pins.progressionVersion },
  inputs: [{ type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:shield' }],
};

it.each([rankedDungeonV1, rankedDungeonV2, rankedDungeonV3, rankedDungeonFeatsL10, pins])(
  'keeps admission and replay formats separate for $id', ruleset => {
    const playerId = 'player';
    const attempt = { playerId, runId, seed: 1, status: 'open' as const, rulesetId: ruleset.id, createdAt: 1,
      ruleset: { ...ruleset, opensAt: 0, closesAt: 2, finishBy: 3 } };
    const ordinary = ruleset !== pins && ruleset !== rankedDungeonFeatsL10;
    expect(read(ruleset)).toBe(ruleset === pins ? pins : null);
    expect(rankedDungeonRuleset(ruleset.id)).toBe(ordinary ? ruleset : undefined);
    expect(isRankedDungeonAdmission(attempt, playerId)).toBe(ordinary);
    const prepare = (value: unknown) => prepareRankedDungeonReplay(JSON.stringify(value), attempt, playerId);
    expect(prepare(replay)).toMatchObject({ ok: false, reason: 'unsupportedVersion' });
    const legacy = { ...replay, rulesetId: ruleset.id, encounterPolicy: ruleset.encounterPolicy,
      version: ruleset.replayVersion, versions: { rules: ruleset.rulesVersion, rng: ruleset.rngVersion,
        content: ruleset.contentVersion } };
    expect(prepare({ ...legacy, inputs: [] }).ok).toBe(ordinary);
    expect(prepare(legacy).ok).toBe(false);
  });

const window = { runId: vault.runId, seed: vault.seed, createdAt: 1, opensAt: 0, closesAt: 2, finishBy: 4 };
const record = (inputs: unknown[], fixture = vault) => JSON.stringify({
  ...replay, runId: fixture.runId, seed: fixture.seed, inputs,
});
const fighter = { type: 'feat', heroId: 'fighter', earnedTier: 2, candidateId: 'class-feat:fighter:taunt' } as const;
const play = (inputs: unknown[]) => replayProductionFeats(record(inputs), window, 3);

it('rejects the earlier dormant 600 XP identity in both formats', () => {
  const previousId = 'ranked-dungeon-production-feats-l10-v2';
  const previous = { ...JSON.parse(record([])), rulesetId: previousId };
  expect(decodeProductionFeatReplay(JSON.stringify(previous), window, 3)).toBeNull();

  const ready = play([])!;
  const body = JSON.parse(encodeProductionWorld(ready.dungeon, ready.party)!);
  delete body.digest;
  body.pins.id = previousId;
  expect(decodeProductionWorld(canonical({ ...body, digest: hashJson(body) }))).toBeNull();
});

it('rejects matching recordings and checkpoints when the running mechanics change', async () => {
  const ready = play([])!;
  const text = encodeProductionWorld(ready.dungeon, ready.party)!;
  expect(decodeProductionWorld(text)?.boundary).toBe('ready');
  vi.resetModules();
  vi.doMock(import('../../src/domain/classFeatL10PlaytestProjection'), async original => ({
    ...await original(), CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID: 'changed',
  }));
  try {
    const replayReader = await import('../../src/domain/rankedProductionFeatReplay');
    const codec = await import('../../src/domain/rankedProductionSave');
    expect(replayReader.decodeProductionFeatReplay(record([]), window, 3)).toBeNull();
    expect(codec.decodeProductionWorld(text)).toBeNull();
    expect(codec.encodeProductionWorld(ready.dungeon, ready.party)).toBeNull();
  } finally {
    vi.doUnmock(import('../../src/domain/classFeatL10PlaytestProjection'));
    vi.resetModules();
  }
});

it('counts choices alongside individual steps and accepts deferred play only until finishBy', () => {
  const cells = Array(rankedDungeonReplayLimits.inputs - 1).fill(1);
  const text = record([{ type: 'walk', cells }, fighter]);
  expect(decodeProductionFeatReplay(text, window, 2)?.inputs[1]).toEqual(fighter);
  expect(decodeProductionFeatReplay(text, window, 4)).toBeNull();
  expect(decodeProductionFeatReplay(text, { ...window, createdAt: 2 }, 3)).toBeNull();
  expect(decodeProductionFeatReplay(record([{ type: 'walk', cells }, fighter, ...replay.inputs]), window, 3)).toBeNull();
});

function vaultDefeat() {
  const [walk, combat, ...rest] = vault.inputs;
  const frost = { type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:frost-snare' };
  const history = [walk, combat, secondWind, ...rest.slice(0, 4), frost, ...rest.slice(4)];
  return { frost, history };
}

describe('final reload at command 43', () => {
  const decisions = vault.inputs.at(-1)!.decisions!;
  const inputs = [...vaultDefeat().history.slice(0, -1),
    { type: 'combat', decisions: [...decisions, { type: 'reload', atCommand: 43 }] }];
  let bytes: string;
  beforeAll(() => {
    const checkpoint = advanceProductionCheckpoint(null, record(inputs), window, 3);
    assert(checkpoint);
    bytes = checkpoint;
  }, 5_000);

  let direct: NonNullable<ReturnType<typeof play>>;
  beforeAll(() => {
    const result = play(inputs);
    assert(result);
    direct = result;
  }, 5_000);

  it('settles the forced enemy defeat without another player decision', () => {
    expect(direct.phase).toBe('defeat');
    expect(direct.dungeon.stats?.boundary).toEqual({ battle: 4, command: 44 });
    const reopened = openProductionCheckpoint(bytes, window, 3);
    assert(reopened);
    expect(reopened.progress.dungeon.phase).toBe('defeat');
    expect(reopened.replay.inputs).toEqual(inputs);
    expect(reopened.progress).toMatchObject({ inputIndex: inputs.length, decisionIndex: 0,
      battles: direct.battles, reloads: direct.reloads, dungeon: direct.dungeon });
    expect(reopened.party).toEqual(direct.party);
  }, 5_000);
});

it('earns choices at the victory boundary, preserving survivor XP and the order of later items and combat', () => {
  const [walk, combat, ...rest] = vault.inputs;
  expect(decodeProductionFeatReplay(JSON.stringify(vault), window, 3)).toBeNull();
  expect(play([walk, fighter, combat])).toBeNull();
  const first = play([walk, combat]);
  expect(first?.party.find(hero => hero.heroId === 'fighter')?.xp).toBe(70);
  expect(play([walk, combat, { ...fighter, earnedTier: 4 }])).toBeNull();
  expect(play([walk, combat, ...replay.inputs])).toBeNull(); // Shield is unavailable.
  expect(play([walk, combat, ...rest.slice(0, 4)])).toBeNull(); // Unselected Second Wind.
  const { frost, history } = vaultDefeat();
  const result = play(history);
  assert(result);
  expect(result.phase).toBe('defeat');
  expect(result.party.find(hero => hero.heroId === 'fighter')?.picks)
    .toEqual([{ earnedTier: 2, candidateId: secondWind.candidateId }]);
  // Mage fell during the normal and boss encounters. Revive kits do not restore those awards.
  expect(result.party.find(hero => hero.heroId === 'mage')?.xp).toBe(70 + 55);
  expect(result.party.find(hero => hero.heroId === 'mage')?.picks)
    .toEqual([{ earnedTier: 2, candidateId: frost.candidateId }]);
  expect(play(history)).toEqual(result);
  expect(play([...history, ...replay.inputs])).toBeNull();
}, 30_000);

it('defers a pick until a second win crosses the threshold', () => {
  const run = { ...window, seed: skip.seed, runId: skip.runId };
  const through = (end: number) => replayProductionFeats(record([...skip.inputs.slice(0, end), fighter], skip), run, 2);
  expect(through(2)).toBeNull();
  expect(through(5)?.party.find(hero => hero.heroId === 'fighter')).toMatchObject({ xp: 85, picks: [{ earnedTier: 2 }] });
});

const secondWind = { ...fighter, candidateId: 'class-feat:fighter:second-wind' };
function secondContact() {
  const prefix = play([...vault.inputs.slice(0, 2), secondWind, ...vault.inputs.slice(2, 5)]);
  assert(prefix?.phase === 'battle');
  return prefix;
}

it.each([
  { scenario: 'earned vault XP', xp: 70 },
  { scenario: 'synthetic level 5 threshold setup', xp: 785 },
])('plays the next encounter and reconstructs Second Wind after healing with $scenario', ({ xp }) => {
  const prefix = secondContact();
  const party = prefix.party.map(hero => hero.heroId === 'fighter' ? { ...hero, xp } : hero);
  const dungeon = { ...prefix.dungeon, party: prefix.dungeon.party.map(hero =>
    hero.heroId === 'fighter' ? { ...hero, xp } : hero) };
  const encounter = projectProductionEncounter(pins, dungeon, party);
  assert(encounter);
  const ordinary = dungeonBattle({ ...prefix.dungeon, party: prefix.dungeon.party.map(({ heroId, xp, hp }) =>
    progressHero(heroId, xp, hp, dungeonContent.catalog)) })!;
  expect(ordinary.catalog.abilities['ability:mark_target']).toBeDefined();
  expect(encounter.catalog.abilities['ability:mark_target']).toBeUndefined();
  expect(encounter.resume(ordinary.state)).toBeNull();
  expect(encounter.victory(encounter.initial)).toBeNull();
  const deferred = projectProductionEncounter(pins, dungeon, party.map(hero => ({ ...hero, picks: [] })));
  assert(deferred);
  expect(deferred.catalog.abilities['ability:second_wind']).toBeUndefined();
  const decisions = vault.inputs[5].decisions!;
  const progress: RankedDungeonReplayProgress = {
    dungeon: { ...dungeon, party: encounter.roster, activeBattle: encounter.initial }, inputIndex: 0, decisionIndex: 0,
    commands: 0, battle: null, battles: [...prefix.battles], reloads: [],
  };
  let source = encounter;
  let reloaded = false;
  while (progress.inputIndex === 0) {
    const before = progress.dungeon.activeBattle!;
    const failure = advanceReplayCombat(progress, { ...source, state: source.initial }, decisions,
      (state, activeBattle) => ({ ok: true, state: { ...state, activeBattle, revision: state.revision + 1 } }));
    expect(failure).toBeUndefined();
    const after = progress.dungeon.activeBattle!;
    const healed = after.units.find(u => u.defId === 'fighter')!;
    if (!reloaded && healed.secondWindUsed) {
      expect(healed.hp).toBeGreaterThan(before.units.find(u => u.defId === 'fighter')!.hp);
      const saved = encodeProductionWorld(progress.dungeon, party);
      assert(saved);
      const restored = decodeProductionWorld(saved);
      assert(restored?.boundary === 'active');
      expect(restored.state).toEqual(progress.dungeon);
      expect(restored.party).toEqual(party);
      const rebuilt = productionBattle(restored.state, restored.party);
      assert(rebuilt);
      expect(deferred.resume(after)).toBeNull();
      expect(rebuilt.resume(restored.state.activeBattle)).toEqual(after);
      expect(encodeProductionWorld({ ...progress.dungeon, revision: progress.dungeon.revision + 1 }, party)).toBeNull();
      progress.dungeon = restored.state;
      source = rebuilt;
      reloaded = true;
    }
  }
  expect(reloaded).toBe(true);
  const won = source.victory(progress.dungeon.activeBattle!);
  assert(won);
  expect(won.party[0]).toMatchObject({ xp: xp + 55, picks: party[0].picks });
  expect(won.heroes[2].xp).toBe(125);
  if (xp === 785) {
    expect(won.heroes[0].level).toBe(6);
    expect(won.heroes[0].hp).toBe(encounter.roster[0].maxHp + HERO_PROGRESSION.hpPerLevel.fighter);
  } else {
    expect(won.heroes[0].hp).toBe(progress.dungeon.activeBattle!.units.find(u => u.defId === 'fighter')!.hp);
  }
});

it('projects synthetic high XP, selected passive and deferred actions without changing ordinary rules', () => {
  const { dungeon, party } = secondContact();
  const xp = [840, 1800, 4200];
  const entry = { ...dungeon, party: dungeon.party.map((hero, i) => ({ ...hero, xp: xp[i] })) };
  const ledgers = party.map((hero, i) => ({ ...hero, xp: xp[i] }));
  const ranger = { type: 'feat', heroId: 'ranger', earnedTier: 2, candidateId: 'class-feat:ranger:mark-target' } as const;
  const marked = reduceProductionFeats(ledgers, ranger)!;
  const chosen = reduceProductionFeats(marked, { ...ranger, earnedTier: 4, candidateId: 'class-feat:ranger:point-blank-shot' })!;
  const projected = projectProductionEncounter(pins, entry, chosen);
  assert(projected);
  expect(projected.roster.map(h => h.level)).toEqual([6, 10, 20]);
  for (const [i, hero] of projected.roster.entries()) {
    const original = dungeon.party[i];
    expect(hero.maxHp).toBe(original.maxHp + (hero.level - original.level) * HERO_PROGRESSION.hpPerLevel[hero.heroId]);
    expect(hero.hp).toBe(original.hp);
  }
  expect(projected.catalog.abilities['ability:taunt']).toBeUndefined();
  expect(projected.catalog.abilities['ability:frost_snare']).toBeUndefined();
  const actor = projected.initial.units.find(u => u.defId === 'ranger')!;
  const shot = 'ability:high_shot';
  expect(pointBlankShotBonus(projected.catalog, actor, shot, projected.catalog.abilities[shot], 2)).toBe(1);
  const unpicked = projectProductionEncounter(pins, entry, marked)!;
  expect(pointBlankShotBonus(unpicked.catalog, actor, shot, unpicked.catalog.abilities[shot], 2)).toBe(0);
  expect(unpicked.resume(projected.initial)).toBeNull();
  const rebuilt = projectProductionEncounter(pins, entry, chosen)!;
  expect(rebuilt.resume(projected.initial)).toEqual(projected.initial);
  expect(pointBlankShotBonus(rebuilt.catalog, actor, shot, rebuilt.catalog.abilities[shot], 2)).toBe(1);
  for (const old of [rankedDungeonV1, rankedDungeonV2, rankedDungeonV3, rankedDungeonFeatsL10])
    expect(projectProductionEncounter(old, entry, chosen)).toBeNull();
  expect(projectProductionEncounter(pins, entry, party)).toBeNull();
  expect(projectProductionEncounter(pins, { ...entry, gathering: rankedDungeonV3.gathering }, chosen)).toBeNull();
  expect(projectProductionEncounter(pins, entry, reduceProductionFeats(chosen, { ...fighter, earnedTier: 4,
    candidateId: 'class-feat:fighter:power-attack' })!)).toBeNull();
});

it('continues through a projected victory and the next contact', () => {
  const decisions = vault.inputs[5].decisions!;
  const heal = decisions.findIndex(d => d.abilityId === 'ability:second_wind');
  assert(heal >= 0);
  const reload = { type: 'combat', decisions: [...decisions.slice(0, heal + 1), { type: 'reload' }, ...decisions.slice(heal + 1)] };
  const prefix = [...vault.inputs.slice(0, 2), secondWind, ...vault.inputs.slice(2, 5)];
  const won = play([...prefix, reload]);
  assert(won);
  expect(won.phase).toBe('ready');
  expect(won.reloads).toHaveLength(2); // Vault marker plus the one immediately after Second Wind.
  expect(won.battles.map(b => [b.kind, b.outcome])).toEqual([['vault', 'playerWin'], ['elite', 'playerWin']]);
  expect(won.dungeon.encounterEntry).toBeUndefined();
  expect(won.dungeon.activeBattle).toBeNull();
  expect(won.dungeon.floors[0]).toMatchObject({ completed: 2, exploration: { active: null, cleared: [1, 3] },
    loot: [{ itemId: 'item:warding_charm', remaining: 0 }, { itemId: 'item:revive_kit', remaining: 1 }] });
  expect(won.dungeon.party.map(h => [h.xp, h.hp])).toEqual([[125, 24], [125, 17], [125, 2]]);
  expect(won.party.map(h => h.xp)).toEqual([125, 125, 125]);
  expect(won.party[0].picks).toEqual([{ earnedTier: 2, candidateId: secondWind.candidateId }]);

  const walk = vault.inputs.slice(6, 8);
  const next = play([...prefix, reload, ...walk]);
  assert(next?.phase === 'battle');
  expect(next.dungeon.party).toEqual(won.dungeon.party);
  expect(next.dungeon.ownership.assignments).toEqual(won.dungeon.ownership.assignments);
  expect(next.dungeon.ownership.assignments).toMatchObject([{ heroId: 'fighter', slot: 'charm' }]);
  const contact = projectProductionEncounter(pins, next.dungeon, next.party);
  assert(contact);
  expect(contact.initial).toEqual(next.dungeon.activeBattle);
  expect(contact.initial.units.filter(u => u.side === 'player').map(u => u.hp)).toEqual([24, 17, 2]);
  expect(contact.catalog.heroes.fighter.stats.armorClass).toBe(dungeonContent.catalog.heroes.fighter.stats.armorClass + 1);
  expect(contact.catalog.abilities['ability:second_wind']).toBeDefined();
  expect(contact.catalog.abilities['ability:mark_target']).toBeUndefined();

  // The normal fight uses the retained Second Wind again. Compare through
  // settlement with the same commands and no extra reconstruction marker.
  const continued = play([...prefix, reload, ...walk, vault.inputs[8]]);
  const direct = play([...prefix, ...vault.inputs.slice(5, 9)]);
  assert(continued && direct);
  expect(continued.battles).toEqual(direct.battles);
  expect(continued.dungeon).toEqual(direct.dungeon);
  expect(continued.party).toEqual(direct.party);
  expect(continued.dungeon.party.map(h => h.xp)).toEqual([155, 155, 125]);
  expect(continued.dungeon.party[2].hp).toBe(0);
});

it.each([[785, 840, 6], [4145, 4200, 20], [4200, 4200, 20]])(
  'settles recorded combat from synthetic fighter XP %i through active reload, ready and another contact', (xp, expected, level) => {
    const prefix = secondContact();
    const party = prefix.party.map(h => h.heroId === 'fighter' ? { ...h, xp } : h);
    const entry = { ...prefix.dungeon, party: prefix.dungeon.party.map(h => h.heroId === 'fighter' ? { ...h, xp } : h) };
    const source = productionBattle(entry, party)!;
    const progress: RankedDungeonReplayProgress = {
      dungeon: { ...entry, party: source.roster, activeBattle: source.initial },
      inputIndex: 0, decisionIndex: 0, commands: 0, battle: null, battles: [...prefix.battles], reloads: [],
    };
    const decisions = vault.inputs[5].decisions!;
    const afterHeal = decisions.findIndex(d => d.abilityId === 'ability:second_wind') + 1;
    const won = playProductionCombat(progress, party, [
      ...decisions.slice(0, afterHeal), { type: 'reload' }, ...decisions.slice(afterHeal),
    ]);
    assert(won);
    expect(progress.reloads).toHaveLength(1);
    expect(won[0]).toMatchObject({ xp: expected, picks: party[0].picks });
    const saved = encodeProductionWorld(progress.dungeon, won)!;
    const ready = decodeProductionWorld(saved)!;
    expect(ready.boundary).toBe('ready');
    expect(ready.state.party[0]).toMatchObject({ xp: expected, level });
    if (xp !== 4200) expect(ready.state.party[0].hp).toBe(ready.state.party[0].maxHp);
    expect(ready.state.floors[0].loot).toHaveLength(2);
    expect(ready.state.ownership.assignments).toEqual(entry.ownership.assignments);
    let state = ready.state;
    for (const destination of vault.inputs.slice(6, 8).flatMap(g => g.cells!)) {
      const result = stepProductionWorld(state, ready.party, destination);
      assert(result.ok);
      state = result.state;
    }
    const contact = decodeProductionWorld(encodeProductionWorld(state, ready.party)!)!;
    expect(contact.boundary).toBe('contact');
    const next = productionBattle(contact.state, contact.party)!;
    expect(next.selection.kind).toBe('normal');
    expect(next.initial.units.find(u => u.defId === 'fighter')!.hp).toBe(ready.state.party[0].hp);
    expect(next.catalog.abilities['ability:second_wind']).toBeDefined();
    expect(next.catalog.abilities['ability:taunt']).toBeUndefined();
  });

it('keeps published saves separate and enforces the original 600 XP limit', () => {
  for (const rules of [rankedDungeonV1, rankedDungeonV2]) {
    const initial = freshRankedDungeon('fictional', 10, rules);
    const at = (xp: number) => encodeDungeon({ ...initial, party: initial.party.map(hero =>
      progressHero(hero.heroId, xp, hero.hp, dungeonContent.catalog)) });
    const old = at(600);
    assert(old.ok);
    expect(decodeDungeon(old.text).ok).toBe(true);
    expect(decodeProductionWorld(old.text)).toBeNull();
    expect(at(601).ok).toBe(false);
  }
  const ready = play([])!;
  expect(decodeDungeon(encodeProductionWorld(ready.dungeon, ready.party)!).ok).toBe(false);
});

it('binds projected checkpoints to pins, contact, validated world, earned choices and initial combat', () => {
  const { dungeon, party } = secondContact();
  const text = encodeProductionWorld(dungeon, party)!;
  expect(decodeProductionWorld(text)?.state).toEqual(dungeon);
  expect(encodeProductionWorld({ ...dungeon, party: productionRoster(dungeon, party.map(h => ({ ...h, picks: [] })))! }, party)).toBeNull();
  const { digest, ...body } = JSON.parse(text);
  expect(decodeProductionWorld(canonical({ ...body, digest: digest + 'x' }))).toBeNull();
  for (const edit of [
    (d: typeof body) => d.format++,
    (d: typeof body) => d.pins.rulesVersion++,
    (d: typeof body) => d.boundary = 'active',
    (d: typeof body) => d.world.revision++,
    (d: typeof body) => d.world.encounterEntry.slot++,
    (d: typeof body) => d.world.activeBattle.rng.cursor++,
    (d: typeof body) => d.world.party[0].hp++,
    (d: typeof body) => d.world.party[0].learned = [],
    (d: typeof body) => d.party[0].xp++,
    (d: typeof body) => d.party[0].picks = [],
    (d: typeof body) => d.world.ownership.assignments[0].instanceId = 'missing',
    (d: typeof body) => d.world.floors[0].loot = [],
    (d: typeof body) => d.world.stats.boundary.battle++,
  ]) {
    const edited = structuredClone(body);
    edit(edited);
    expect(decodeProductionWorld(canonical({ ...edited, digest: hashJson(edited) }))).toBeNull();
  }
});

function interruptedElite() {
  const decisions = vault.inputs[5].decisions!;
  const cut = decisions.findIndex(d => d.abilityId === 'ability:second_wind') + 1;
  assert(cut > 0);
  const before = [...vault.inputs.slice(0, 2), secondWind, ...vault.inputs.slice(2, 5)];
  const consumed = [...decisions.slice(0, cut), { type: 'reload' }];
  const remaining = decisions.slice(cut);
  const prefix = [...before, { type: 'combat', decisions: consumed }];
  const suffix = [{ type: 'combat', decisions: remaining }];
  const full = [...before, { type: 'combat', decisions: [...consumed, ...remaining] }, ...vault.inputs.slice(6, 9)];
  return { prefix, suffix, full, consumed };
}

describe('persisted Second Wind checkpoint', () => {
  const { prefix, suffix, full, consumed } = interruptedElite();
  let active: string, ready: string, final: string;

  // Share only immutable bytes. Each append verifies the prefix from disk
  // in a fresh module graph, with no cursor or combat state passed separately.
  beforeAll(async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ranked-feat-'));
    const slot = join(directory, 'checkpoint.json');
    async function persistAndReopen(bytes: string | null) {
      assert(bytes);
      writeFileSync(slot, bytes);
      vi.resetModules();
      const engine = await import('../../src/domain/rankedProductionFeatReplay');
      return { engine, bytes: readFileSync(slot, 'utf8') };
    }
    try {
      const first = await persistAndReopen(advanceProductionCheckpoint(null, record(prefix), window, 2));
      active = first.bytes;
      const second = await persistAndReopen(first.engine.advanceProductionCheckpoint(active, record(suffix), window, 3));
      ready = second.bytes;
      const result = second.engine.advanceProductionCheckpoint(ready, record(vault.inputs.slice(6, 9)), window, 3);
      assert(result);
      final = result;
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 5000);

  it('retains the earned pick and exact cursor after healing', () => {
    const paused = openProductionCheckpoint(active, window, 3);
    assert(paused);
    expect(paused.replay.inputs).toEqual(prefix);
    expect(paused.progress).toMatchObject({ inputIndex: prefix.length - 1, decisionIndex: consumed.length,
      dungeon: { phase: 'battle' }, battles: [{ kind: 'vault' }] });
    expect(paused.progress.reloads).toHaveLength(2);
    expect(paused.party[0]).toMatchObject({ xp: 70, picks: [{ earnedTier: 2, candidateId: secondWind.candidateId }] });
  });

  it('settles the elite once and rejects a repeated combat suffix', () => {
    const settled = openProductionCheckpoint(ready, window, 3);
    assert(settled);
    expect(settled.progress).toMatchObject({ inputIndex: prefix.length, decisionIndex: 0,
      battles: [{ kind: 'vault' }, { kind: 'elite' }], dungeon: { phase: 'ready' } });
    expect(settled.party.map(h => h.xp)).toEqual([125, 125, 125]);
    expect(settled.progress.dungeon.floors[0].loot).toMatchObject([
      { itemId: 'item:warding_charm', remaining: 0 }, { itemId: 'item:revive_kit', remaining: 1 },
    ]);
    expect(advanceProductionCheckpoint(ready, record(suffix), window, 3)).toBeNull();
  });

  it('matches uninterrupted checkpoint bytes and complete replay after both reopens', () => {
    expect(final).toBe(advanceProductionCheckpoint(null, record(full), window, 3));
    const resumed = openProductionCheckpoint(final, window, 3)!;
    const direct = play(full)!;
    expect(resumed.replay.inputs).toEqual(full);
    expect(resumed.progress).toMatchObject({ dungeon: direct.dungeon, battles: direct.battles, reloads: direct.reloads });
    expect(resumed.party).toEqual(direct.party);
    expect(resumed.party.map(h => h.xp)).toEqual([155, 155, 125]);
  });

  it('rejects incomplete combat, expired reopens and invalid continuations', () => {
    const bytes = active;
    const data = JSON.parse(bytes);
    expect(openProductionCheckpoint(bytes, window, 4)).toBeNull();
    expect(openProductionCheckpoint(bytes, { ...window, seed: window.seed + 1 }, 3)).toBeNull();
    expect(openProductionCheckpoint(data.world, window, 3)).toBeNull();
    expect(decodeProductionWorld(bytes)).toBeNull();
    expect(play(prefix)).toBeNull();
    expect(advanceProductionCheckpoint(null, record([...prefix.slice(0, -1),
      { type: 'combat', decisions: consumed.slice(0, -1) }]), window, 3)).toBeNull();
    expect(advanceProductionCheckpoint(bytes, record([fighter]), window, 3)).toBeNull();
    expect(advanceProductionCheckpoint(bytes, record([{ type: 'combat', decisions: [{ type: 'reload' }] }]), window, 3)).toBeNull();
  });

  it.each(['commands', 'inputIndex', 'decisionIndex', 'battles', 'reloads', 'world', 'replay'] as const)(
    'rejects mismatched checkpoint field %s', field => {
      const data = JSON.parse(active);
      const replacement = {
        commands: 0, inputIndex: 0, decisionIndex: 0, battles: [], reloads: [],
        get world() { return JSON.parse(advanceProductionCheckpoint(null, record([]), window, 3)!).world; },
        replay: { ...data.replay, inputs: prefix.filter(group => group !== secondWind) },
      };
      expect(openProductionCheckpoint(canonical({ ...data, [field]: replacement[field] }), window, 3)).toBeNull();
    });
});

it('keeps a nonterminal enemy reload at its recorded command until more decisions arrive', () => {
  const [walk, combat] = vault.inputs;
  const decisions = combat.decisions!;
  const prefix = [...decisions.slice(0, 3), { type: 'reload', atCommand: 3 }];
  const group = (decisions: unknown[]) => ({ type: 'combat', decisions });
  const bytes = advanceProductionCheckpoint(null, record([walk, group(prefix)]), window, 3);
  assert(bytes);
  const paused = openProductionCheckpoint(bytes, window, 3)!;
  const battle = paused.progress.dungeon.activeBattle!;
  expect(battle.commandCount).toBe(3);
  expect(battle.units.find(unit => unit.id === battle.initiative[battle.activeIndex])?.side).toBe('enemy');
  const suffix = decisions.slice(3);
  const resumed = advanceProductionCheckpoint(bytes, record([group(suffix)]), window, 3);
  assert(resumed);
  expect(resumed).toBe(advanceProductionCheckpoint(null, record([walk, group([...prefix, ...suffix])]), window, 3));
});
